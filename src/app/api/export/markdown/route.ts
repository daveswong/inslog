// 文章 Markdown 导出：登录后直接下载公开文章的 md 压缩包。
// 只含 public 文章（本就对外可见），所以不走邮件确认，跟数据库备份区别对待。
import { NextResponse } from "next/server";
import { isLoggedIn } from "@/lib/auth";
import { buildMarkdownZip, markdownFileName } from "@/lib/markdown-export";
import { getT } from "@/lib/i18n";

export const dynamic = "force-dynamic";

export async function POST() {
  const t = await getT();
  if (!(await isLoggedIn())) {
    return NextResponse.json({ error: t("请先登录") }, { status: 401 });
  }

  try {
    const bytes = await buildMarkdownZip();
    return new NextResponse(Buffer.from(bytes), {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${markdownFileName()}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return NextResponse.json(
      { error: t("导出失败，请稍后再试") },
      { status: 500 }
    );
  }
}
