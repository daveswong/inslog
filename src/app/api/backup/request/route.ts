// 请求数据备份：发一封带一次性下载链接的邮件给通知邮箱。
// 这一步只发信，不产出任何数据；真正下载发生在 /backup/[token] 页面点「下载」之后。
import { NextResponse } from "next/server";
import { isLoggedIn } from "@/lib/auth";
import { clientKey } from "@/lib/rate-limit";
import { mailReady, requestBackup } from "@/lib/change-request";
import { getEnvValue } from "@/lib/env-config";
import { getT } from "@/lib/i18n";

export async function POST(req: Request) {
  const t = await getT();
  if (!(await isLoggedIn())) {
    return NextResponse.json({ error: t("请先登录") }, { status: 401 });
  }

  // 没配发信或没填通知邮箱：按钮在界面上就是禁用的，这里再挡一道
  if (!(await mailReady())) {
    return NextResponse.json(
      { error: t("请先配置发信服务并填写通知邮箱") },
      { status: 503 }
    );
  }

  const result = await requestBackup({
    linkOrigin: getEnvValue("ORIGIN") || new URL(req.url).origin,
    ip: clientKey(req),
    ua: req.headers.get("user-agent") ?? "",
  });
  if ("error" in result) {
    return NextResponse.json({ error: result.error }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}
