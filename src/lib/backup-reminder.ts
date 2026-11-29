import { getDb } from "./mongodb";
import { getSettings } from "./settings";
import { sendMail } from "./mail";
import { getT } from "./i18n";
import { siteOrigin } from "./site-url";

/**
 * 每月一次的数据备份提醒。
 *
 * 没有常驻进程或平台 cron：访客打开首页时通过 next 的 after() 异步检查一次，
 * 距上次提醒满 30 天就给站长发一封提醒信，只说「登录站点去备份」，
 * 不发任何操作链接（备份链接必须本人从设置页申请、走邮箱确认）。
 *
 * 时间戳记在 meta 集合里，属于内部状态，不进备份（备份只有 posts/tags/settings）。
 */

const REMIND_INTERVAL_MS = 30 * 24 * 60 * 60 * 1000;
const META_ID = "backupReminderAt";

type ReminderMeta = { _id: string; value: Date; updatedAt: Date };

/**
 * 首页访问时调用。所有失败都吞掉——提醒是锦上添花，绝不能因为发信失败
 * 或数据库抖动让首页打不开。
 */
export async function maybeSendBackupReminder(): Promise<void> {
  try {
    const t = await getT();
    const settings = await getSettings();
    // 没填通知邮箱就不提醒（也说明没配好发信链路）
    const to = settings.notifyEmail.trim();
    if (!to) return;

    const db = await getDb();
    const meta = db.collection<ReminderMeta>("meta");
    const now = new Date();
    const cutoff = new Date(now.getTime() - REMIND_INTERVAL_MS);

    // 首次访问只记一个基准时间，不发信——刚装好就催备份没有意义。
    // 用 $setOnInsert 保证并发下只有一条记录。
    const seeded = await meta.findOneAndUpdate(
      { _id: META_ID },
      { $setOnInsert: { _id: META_ID, value: now, updatedAt: now } },
      { upsert: true, returnDocument: "before" }
    );
    if (!seeded) return; // 之前没有记录，这次只是建立基准

    // 还没到一个月，不看后续
    if (new Date(seeded.value).getTime() > cutoff.getTime()) return;

    // 原子抢占：把时间戳推到现在的那次调用才发信。
    // 没带 upsert，条件只匹配「仍过期」的记录，并发下只有一个请求能抢到。
    const claimed = await meta.findOneAndUpdate(
      { _id: META_ID, value: { $lte: cutoff } },
      { $set: { value: now, updatedAt: now } },
      { returnDocument: "before" }
    );
    if (!claimed) return; // 别的请求已经占了这次提醒

    const site = settings.siteName.trim() || "inslog";
    const origin = siteOrigin();
    const line1 = t("你好，距离上次备份 {site} 的数据已经过去一个月了。", { site });
    const line2 = t("建议登录站点，到「站点设置 → 安全 → 数据备份」下载一份最新备份，以防数据库出问题时可以恢复。");
    const line3 = t("站点地址：");
    const line4 = t("这是一封定期提醒邮件，不需要回复，也没有需要确认的操作。");

    const text = [
      line1,
      "",
      line2,
      "",
      `${line3}${origin}`,
      "",
      line4,
    ].join("\n");

    const html = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;font-size:15px;line-height:1.7;color:#111">
  <p>${escapeHtml(line1)}</p>
  <p>${escapeHtml(line2)}</p>
  <p style="color:#888;font-size:13px">${escapeHtml(line3)}<a href="${escapeHtml(origin)}">${escapeHtml(origin)}</a></p>
  <p style="color:#888;font-size:13px;border-top:1px solid #e6e6e6;padding-top:12px;margin-top:20px">${escapeHtml(line4)}</p>
</div>`;

    try {
      await sendMail({
        to,
        subject: t("{site}：该备份数据了", { site }),
        text,
        html,
      });
    } catch {
      // 发信失败就把时间戳退回旧值，下一个访客访问时还能重试，
      // 不会因为一次网络抖动把整月的提醒漏掉。
      await meta
        .updateOne(
          { _id: META_ID, value: now },
          { $set: { value: claimed.value, updatedAt: claimed.updatedAt } }
        )
        .catch(() => undefined);
    }
  } catch {
    // 其它环节（读库、读设置）失败不影响站点，静默跳过。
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
