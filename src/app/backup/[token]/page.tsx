// 备份确认页。GET 只展示、不消费令牌——邮件客户端和杀毒软件会预取链接，
// 如果 GET 就下载，令牌会被扫描器一次性用掉。真正下载是页面上的 POST 表单。
import SiteFooter from "@/components/SiteFooter";
import { readPendingChange } from "@/lib/pending";
import { formatDateTime } from "@/lib/time";
import { getT } from "@/lib/i18n";

export const dynamic = "force-dynamic";

export default async function BackupPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ failed?: string }>;
}) {
  const t = await getT();
  const { token } = await params;
  const { failed } = await searchParams;
  const { state, doc } = await readPendingChange(token);

  // 只认备份用途的令牌，其它确认链接指到这里一律当无效
  const valid = (state === "ok" || state === "used") && doc?.purpose === "backup";
  const usable = state === "ok" && doc?.purpose === "backup";

  return (
    <main className="container mx-auto py-5 col-xl-9 col-xxl-6">
      <header className="site-head">
        <h1 className="site-title">{t("下载数据备份")}</h1>
      </header>

      <section className="section">
        {usable && (
          <>
            <p className="notice">
              {t("点下面的按钮，把站点数据下载到这台设备。备份包含文章、标签和站点设置，不含任何登录凭据。")}
            </p>
            <dl className="confirm-meta row gx-4 gy-1 my-4">
              <dt className="col-12 col-sm-3">{t("申请时间")}</dt>
              <dd className="col-12 col-sm-9">{formatDateTime(doc!.createdAt)}</dd>
              <dt className="col-12 col-sm-3">{t("来源 IP")}</dt>
              <dd className="col-12 col-sm-9">{doc!.ip}</dd>
              <dt className="col-12 col-sm-3">{t("设备")}</dt>
              <dd className="col-12 col-sm-9">{doc!.ua.slice(0, 120) || t("未知")}</dd>
            </dl>
            <form action="/api/backup/download" method="post" className="form-actions d-flex align-items-center">
              <input type="hidden" name="token" value={token} />
              <button className="btn btn-outline-light btn-plain rounded-0" type="submit">
                {t("下载备份")}
              </button>
              <a href="/settings">{t("取消")}</a>
            </form>
            <p className="form-text mt-3">
              {t("这个链接只能下载一次，有效期 30 分钟。")}
            </p>
          </>
        )}

        {state === "used" && valid && (
          <p className="notice">{t("这个备份链接已经用过了。需要再备份一次，请回设置页重新申请。")}</p>
        )}

        {state === "expired" && (
          <p className="notice">{t("这个备份链接超过 30 分钟，已失效。请回设置页重新申请。")}</p>
        )}

        {(!valid || failed) && (
          <p className="notice">{t("链接不对，或者这条记录已被清理。请回设置页重新申请备份。")}</p>
        )}

        <p>
          <a href="/settings">{t("返回设置页")}</a>
        </p>
      </section>

      <SiteFooter />
    </main>
  );
}
