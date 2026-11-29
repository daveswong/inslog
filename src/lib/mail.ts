import nodemailer from "nodemailer";
import { getT } from "@/lib/i18n";
import { getServiceValue } from "./service-config";

/**
 * 发信：两种通道，按 MAIL_PROVIDER 选。
 *
 * - resend：走 Resend 的 HTTP 接口，一个 fetch 就够
 * - smtp：任何 SMTP 服务器（QQ / Gmail / 阿里云邮件推送 / 自建 Postfix）
 *
 * 没配置时 mailConfig() 返回 null，上层据此禁用「更换 / 解绑验证器」——
 * 那两个操作需要邮件确认来兜底，没有发信能力就不能开。
 */

const RESEND_ENDPOINT = "https://api.resend.com/emails";

export type MailProvider = "resend" | "smtp";

export type MailConfig =
  | { provider: "resend"; apiKey: string; from: string }
  | {
      provider: "smtp";
      host: string;
      port: number;
      user?: string;
      password?: string;
      from: string;
      secure: boolean;
    };

export async function getMailProvider(): Promise<MailProvider> {
  const raw = (await getServiceValue("MAIL_PROVIDER"))?.trim().toLowerCase();
  return raw === "smtp" ? "smtp" : "resend";
}

export async function mailConfig(): Promise<MailConfig | null> {
  const provider = await getMailProvider();

  if (provider === "smtp") {
    const [host, port, user, password, from, secure] = await Promise.all([
      getServiceValue("SMTP_HOST"),
      getServiceValue("SMTP_PORT"),
      getServiceValue("SMTP_USER"),
      getServiceValue("SMTP_PASSWORD"),
      getServiceValue("SMTP_FROM"),
      getServiceValue("SMTP_SECURE"),
    ]);
    if (!host || !from) return null;
    const portNum = Number(port);
    return {
      provider: "smtp",
      host: host.trim(),
      port: Number.isFinite(portNum) && portNum > 0 ? portNum : 587,
      user: user?.trim() || undefined,
      password: password || undefined,
      from: from.trim(),
      // 填 1 表示端口 465 那种直连加密；587 一般走 STARTTLS
      secure:
        secure?.trim() === "1" || secure?.trim().toLowerCase() === "true",
    };
  }

  const [apiKey, from] = await Promise.all([
    getServiceValue("RESEND_API_KEY"),
    getServiceValue("RESEND_FROM"),
  ]);
  if (!apiKey || !from) return null;
  return { provider: "resend", apiKey, from };
}

export async function isMailConfigured(): Promise<boolean> {
  return (await mailConfig()) !== null;
}

/**
 * 把发件人显示名换成站点名，邮箱地址原样保留。
 *
 * RESEND_FROM / SMTP_FROM 里填的显示名可能是旧站名或测试名（比如 inslug），
 * 收件人看不出是哪封信。这里不改环境变量（程序绝不写服务器配置），只在
 * 真正发信的那一刻用设置里的站点名覆盖显示名，邮箱地址不动，免得收件方
 * 因为发件地址变了把它判成垃圾邮件。
 *
 * 支持 "名字 <a@b.com>" 和 "a@b.com" 两种写法；站点名为空则原样返回。
 */
export function withSiteFrom(from: string, siteName: string): string {
  const raw = from.trim();
  const name = siteName.trim();
  if (!name) return raw;
  const match = raw.match(/^(.*?)<\s*([^<>]+)\s*>$/);
  if (!match) return raw.includes("@") ? `${name} <${raw}>` : raw;
  return `${name} <${match[2].trim()}>`;
}

export async function sendMail(input: {
  to: string;
  subject: string;
  text: string;
  html: string;
}): Promise<void> {
  const t = await getT();
  const cfg = await mailConfig();
  if (!cfg) throw new Error(t("还没配发信服务"));

  // 发件人显示名统一用站点名，收件人一眼能看出是哪个站发的。
  // 读设置失败（数据库还没配好）时保持 from 原样，不影响发信。
  let from = cfg.from;
  try {
    const { getSettings } = await import("./settings");
    const siteName = (await getSettings()).siteName;
    from = withSiteFrom(cfg.from, siteName);
  } catch {
    // 用原 from
  }

  if (cfg.provider === "smtp") {
    const transport = nodemailer.createTransport({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure,
      auth: cfg.user ? { user: cfg.user, pass: cfg.password ?? "" } : undefined,
    });
    await transport.sendMail({
      from,
      to: input.to,
      subject: input.subject,
      text: input.text,
      html: input.html,
    });
    return;
  }

  const res = await fetch(RESEND_ENDPOINT, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [input.to],
      subject: input.subject,
      text: input.text,
      html: input.html,
    }),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`Resend 返回 ${res.status}：${detail.slice(0, 200)}`);
  }
}
