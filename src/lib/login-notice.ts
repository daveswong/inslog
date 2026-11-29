import { getSettings } from "./settings";
import { sendMail } from "./mail";
import { getT } from "./i18n";
import { siteOrigin } from "./site-url";
import { formatDateTime } from "./time";

/**
 * 登录成功后的告知信：只报时间/来源/IP/设备，附一句「不是你就改密码」。
 *
 * 这是安全提示，不是验证环节——不发链接、不需要确认、失败也不影响登录。
 * 由各登录路由用 next 的 after() 在响应发出后异步调用，绝不阻塞登录。
 */
export async function sendLoginNotice(input: {
  ip: string;
  ua: string;
}): Promise<void> {
  try {
    const t = await getT();
    const settings = await getSettings();
    const to = settings.notifyEmail.trim();
    if (!to) return;
    const site = settings.siteName.trim() || "inslog";

    const when = formatDateTime(new Date());
    const device = input.ua.slice(0, 120) || t("未知");
    const line1 = t("{site} 刚刚有一次登录。", { site });
    const line2 = t("如果这是你本人操作，无需做任何事。");
    const line3 = t("如果不是你，请立刻登录后修改登录凭据，并检查是否有多余的 Passkey。");
    const warning = t("站点地址：");

    const text = [
      line1,
      "",
      `${t("时间")}：${when}`,
      `${t("来源 IP")}：${input.ip}`,
      `${t("设备")}：${device}`,
      "",
      line2,
      line3,
      `${warning}${siteOrigin()}`,
    ].join("\n");

    const html = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;font-size:15px;line-height:1.7;color:#111">
  <p>${escapeHtml(line1)}</p>
  <p style="color:#888;font-size:13px">${escapeHtml(t("时间"))}：${escapeHtml(when)}<br>
  ${escapeHtml(t("来源 IP"))}：${escapeHtml(input.ip)}<br>
  ${escapeHtml(t("设备"))}：${escapeHtml(device)}</p>
  <p>${escapeHtml(line2)}</p>
  <p>${escapeHtml(line3)}</p>
  <p style="color:#888;font-size:13px;border-top:1px solid #e6e6e6;padding-top:12px;margin-top:20px">${escapeHtml(warning)}<a href="${escapeHtml(siteOrigin())}">${escapeHtml(siteOrigin())}</a></p>
</div>`;

    await sendMail({
      to,
      subject: t("{site}：登录提醒", { site }),
      text,
      html,
    });
  } catch {
    // 告知信纯属安全提醒，发不出去也不能影响登录
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
