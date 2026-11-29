// 真正下载备份：从确认页的 POST 表单过来，令牌一次性、30 分钟有效。
// 令牌先原子消费再打包，避免同一个链接被并发用两次； purpose 必须是 backup，
// 杜绝拿换绑/解绑的确认链接来触发下载。
import { NextResponse } from "next/server";
import { consumePendingChange, readPendingChange } from "@/lib/pending";
import { buildBackupZip, backupFileName } from "@/lib/backup";
import { getT } from "@/lib/i18n";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const t = await getT();
  const form = await req.formData().catch(() => null);
  const token = String(form?.get("token") ?? "");

  // 先只读校验用途，确认是 backup 才消费。
  // 不能反过来「先 consume 再判 purpose」——那样拿一张换绑/解绑的确认令牌
  // 来点下载，虽然下载会被拒，但那张令牌已经被作废了（等于能恶意废掉别人的确认链接）。
  const probe = await readPendingChange(token);
  if (probe.state !== "ok" || probe.doc?.purpose !== "backup") {
    return NextResponse.json(
      { error: t("链接已失效或已用过，请回设置页重新申请") },
      { status: 400 }
    );
  }

  // 原子消费：失效、用过、过期的令牌都拿不到文档（防并发重复下载）
  const doc = await consumePendingChange(token);
  if (!doc || doc.purpose !== "backup") {
    return NextResponse.json(
      { error: t("链接已失效或已用过，请回设置页重新申请") },
      { status: 400 }
    );
  }

  try {
    const bytes = await buildBackupZip();
    return new NextResponse(Buffer.from(bytes), {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${backupFileName()}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return NextResponse.json(
      { error: t("打包备份失败，请稍后再试") },
      { status: 500 }
    );
  }
}
