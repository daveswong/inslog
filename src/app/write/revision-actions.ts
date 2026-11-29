"use server";

import { revalidatePath } from "next/cache";
import { isLoggedIn } from "@/lib/auth";
import { getPostBySlug } from "@/lib/posts";
import { getSettings } from "@/lib/settings";
import {
  getRevisionDetail,
  listRevisionSummaries,
  restoreRevision,
  type RestoredPost,
  type RevisionDetail,
  type RevisionSummary,
} from "@/lib/revisions";
import { getT } from "@/lib/i18n";

type ActionResult<T> = { ok: true; data: T } | { ok: false; error: string };

/** 列出某篇文章的历史版本摘要。slug 是文章的稳定入口，由它换出 _id。 */
export async function listRevisionsAction(
  slug: string
): Promise<ActionResult<RevisionSummary[]>> {
  const t = await getT();
  if (!(await isLoggedIn())) return { ok: false, error: t("登录已过期，请重新登录") };
  const post = await getPostBySlug(slug, true);
  if (!post) return { ok: false, error: t("文章不存在，可能已被删除") };
  return { ok: true, data: await listRevisionSummaries(String(post._id)) };
}

/** 点开某条版本时取全文 + 差异数据（正文行），供 modal 渲染 */
export async function getRevisionAction(
  slug: string,
  revisionId: string
): Promise<ActionResult<RevisionDetail>> {
  const t = await getT();
  if (!(await isLoggedIn())) return { ok: false, error: t("登录已过期，请重新登录") };
  const post = await getPostBySlug(slug, true);
  if (!post) return { ok: false, error: t("文章不存在，可能已被删除") };
  const detail = await getRevisionDetail(String(post._id), revisionId);
  if (!detail) return { ok: false, error: t("该版本不存在或已被清理") };
  return { ok: true, data: detail };
}

/** 恢复到此刻：先给当前版本留底，再把选中版本写回当前文章（slug 不变） */
export async function restoreRevisionAction(
  slug: string,
  revisionId: string
): Promise<{ ok: true; data: RestoredPost } | { ok: false; error: string }> {
  const t = await getT();
  if (!(await isLoggedIn())) return { ok: false, error: t("登录已过期，请重新登录") };
  const post = await getPostBySlug(slug, true);
  if (!post) return { ok: false, error: t("文章不存在，可能已被删除") };
  const settings = await getSettings();

  const restored = await restoreRevision(
    String(post._id),
    revisionId,
    settings.versionRetention
  );
  if (!restored) return { ok: false, error: t("恢复失败，该版本可能已被清理") };

  revalidatePath("/");
  revalidatePath(`/posts/${restored.slug}`);
  return { ok: true, data: restored };
}
