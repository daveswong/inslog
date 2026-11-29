import { createPendingChange, deletePendingChange, type ChangePurpose } from "./pending";
import { sendMail, isMailConfigured } from "./mail";
import { getT } from "./i18n";
import { getSettings } from "./settings";
import { formatDateTime } from "./time";

/**
 * 凭据变更的确认信：只写待确认记录 + 发信，这一刻凭据一个字都没改。
 * 真正写库发生在确认页的 POST（见 /confirm/[token]）。
 */

/** 邮件确认可用的前提：服务端配了发信能力，且设置里填了收件邮箱 */
export async function mailReady(): Promise<boolean> {
  if (!(await isMailConfigured())) return false;
  const settings = await getSettings();
  return settings.notifyEmail.trim().length > 0;
}

/**
 * HTML 转义。
 *
 * 邮件里有几处内容来自请求头（来源 IP、User-Agent）和站点配置，
 * 直接拼进 HTML 就等于允许注入链接、标签和追踪图片——
 * 而这封信是发到站长邮箱的，攻击者能在里面放一个仿冒的「确认」链接。
 */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function sendConfirmMail(input: {
  purpose: ChangePurpose;
  payload: Record<string, unknown>;
  actionText: string;
  consequence: string;
  linkOrigin: string;
  ip: string;
  ua: string;
  /**
   * 收件人。不给就用设置里已存的通知邮箱。
   * 安装向导第一次填邮箱时，设置里还空着，得显式指定。
   */
  to?: string;
  /** 链接有效期文案；只有备份这种放宽到 30 分钟的用途才覆盖 */
  validityText?: string;
  /** 自定义令牌有效期（毫秒） */
  ttlMs?: number;
  /** 确认链接的路径前缀，默认 /confirm；备份走独立的 /backup */
  linkPath?: string;
}): Promise<{ ok: true } | { error: string }> {
  const t = await getT();
  const settings = await getSettings();
  const to = (input.to ?? settings.notifyEmail).trim();
  if (!to) return { error: t("设置页还没填通知邮箱") };

  const created = await createPendingChange({
    purpose: input.purpose,
    payload: input.payload,
    ip: input.ip,
    ua: input.ua,
    ttlMs: input.ttlMs,
  });
  if ("error" in created) return created;

  const origin = input.linkOrigin.replace(/\/+$/, "");
  const linkPath = input.linkPath ?? "/confirm";
  const url = `${origin}${linkPath}/${created.token}`;
  const validity = input.validityText ?? t("10 分钟内有效，只能用一次");
  const when = formatDateTime(new Date());
  const device = input.ua.slice(0, 120) || t("未知");
  // 邮件里标明是哪个站点发的：站点名来自设置，不再写死程序名。
  const siteLabel = settings.siteName.trim() || "inslog";

  const text = [
    t("有人在 {site} 请求{action}。", { site: siteLabel, action: input.actionText }),
    "",
    t("确认地址（{validity}）：", { validity }),
    url,
    "",
    `申请时间：${when}`,
    `来源 IP：${input.ip}`,
    `设备：${device}`,
    "",
    input.consequence,
    t("如果不是你本人操作，忽略这封邮件即可，凭据不会改变。"),
  ].join("\n");

  const html = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;font-size:15px;line-height:1.7;color:#111">
  <p>${escapeHtml(t("有人在 {site} 请求{action}。", { site: siteLabel, action: input.actionText }))}</p>
  <p><a href="${escapeHtml(url)}" style="color:#1a4fa0">确认${escapeHtml(input.actionText)}</a></p>
  <p style="color:#888;font-size:13px">${escapeHtml(validity)}。</p>
  <p style="color:#888;font-size:13px">${escapeHtml(input.consequence)}</p>
  <p style="color:#888;font-size:13px;border-top:1px solid #e6e6e6;padding-top:12px;margin-top:20px">
    申请时间：${escapeHtml(when)}<br>
    来源 IP：${escapeHtml(input.ip)}<br>
    设备：${escapeHtml(device)}
  </p>
  <p style="color:#888;font-size:13px">如果不是你本人操作，忽略这封邮件即可，凭据不会改变。</p>
</div>`;

  try {
    await sendMail({
      to,
      subject: t("{site}：确认{action}", { site: siteLabel, action: input.actionText }),
      text,
      html,
    });
  } catch (error) {
    // 邮件没发出去就把那条待确认记录删掉：
    // 留着的话它白占「10 分钟 3 封」的配额，用户重试会立刻被限流，
    // 而那条记录对应的链接根本没送到任何人手里。
    await deletePendingChange(created.token).catch(() => undefined);
    return {
      error: error instanceof Error ? error.message : t("确认邮件发送失败"),
    };
  }
  return { ok: true };
}

export async function requestTotpChange(input: {
  action: "set" | "disable";
  sealedSecret?: string;
  linkOrigin: string;
  ip: string;
  ua: string;
}): Promise<{ ok: true } | { error: string }> {
  const t = await getT();
  const replacing = input.action === "set";
  return sendConfirmMail({
    purpose: replacing ? "totp-set" : "totp-disable",
    payload: replacing ? { sealedSecret: input.sealedSecret } : {},
    actionText: replacing ? t("更换登录验证器") : t("解绑登录验证器"),
    consequence: replacing
      ? t("确认后旧验证器立刻失效，所有设备都需要重新登录。")
      : t("确认后账号会少一把钥匙，所有设备都需要重新登录。"),
    linkOrigin: input.linkOrigin,
    ip: input.ip,
    ua: input.ua,
  });
}

/**
 * 安装时确认通知邮箱。
 *
 * 装站点第一步只填邮箱，填完发这封信；点信里的链接才把邮箱写进设置，
 * 然后接着往下装。这样做有两个好处：
 * - 顺带验证了发信通道确实是通的（后面绑定验证器、换绑都靠它）
 * - 邮箱是站长自己点链接确认过的，不存在填错收不到的情况
 */
export async function requestSetupEmail(input: {
  email: string;
  linkOrigin: string;
  ip: string;
  ua: string;
}): Promise<{ ok: true } | { error: string }> {
  const t = await getT();
  const email = input.email.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { error: t("邮箱格式不对") };
  }
  return sendConfirmMail({
    purpose: "setup-email",
    payload: { email },
    // 不带「确认」二字：邮件里链接文字是「确认{actionText}」，
    // 写成「确认安装邮箱」会拼出「确认确认安装邮箱」
    actionText: t("安装邮箱"),
    consequence: t("确认后这个邮箱会存进站点设置，用来接收验证器变更等确认信。"),
    linkOrigin: input.linkOrigin,
    ip: input.ip,
    ua: input.ua,
    to: email,
  });
}

/**
 * 数据备份：发一封带一次性下载链接的邮件。
 * 不改任何凭据，所以链接给 30 分钟；从邮箱点开后还得在页面上再点一下「下载」，
 * 令牌此时才被消费，避免邮件客户端预取就把下载机会用掉。
 */
export async function requestBackup(input: {
  linkOrigin: string;
  ip: string;
  ua: string;
}): Promise<{ ok: true } | { error: string }> {
  const t = await getT();
  return sendConfirmMail({
    purpose: "backup",
    payload: {},
    actionText: t("下载站点数据备份"),
    consequence: t("打开邮件里的链接，在页面上点「下载备份」即可。备份只包含文章、标签和站点设置，不含任何登录凭据。"),
    linkOrigin: input.linkOrigin,
    linkPath: "/backup",
    validityText: t("30 分钟内有效，只能用一次"),
    ttlMs: 30 * 60 * 1000,
    ip: input.ip,
    ua: input.ua,
  });
}

export async function requestPasskeyChange(input: {
  action: "add" | "remove";
  credentialId?: string;
  linkOrigin: string;
  ip: string;
  ua: string;
}): Promise<{ ok: true } | { error: string }> {
  const t = await getT();
  const adding = input.action === "add";
  return sendConfirmMail({
    purpose: adding ? "passkey-add" : "passkey-remove",
    payload: adding ? {} : { credentialId: input.credentialId },
    actionText: adding ? t("绑定一把新的 Passkey") : t("删除一把 Passkey"),
    consequence: adding
      ? t("确认后 10 分钟内可以回设置页完成设备绑定，过期需要重新申请。")
      : t("确认后这把 Passkey 立刻失效，所有设备都需要重新登录。"),
    linkOrigin: input.linkOrigin,
    ip: input.ip,
    ua: input.ua,
  });
}

