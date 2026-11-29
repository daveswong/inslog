import { createHash } from "node:crypto";
import { ObjectId } from "mongodb";
import { getDb } from "./mongodb";
import { blocksToLines, blocksToPlainText } from "./block-text";
import type { RevisionDoc, RevisionReason, Visibility } from "./types";

/** 距上一条快照不足这个时长，就更新那条而不是新增（一次写作会话只留一条） */
const THROTTLE_MS = 5 * 60 * 1000;

/** 列表摘要：不含 blocks，点开 modal 才取全文 */
export type RevisionSummary = {
  id: string;
  snapshottedAt: string;
  reason: RevisionReason;
  title: string;
  excerpt: string;
  wordCount: number;
  tags: string[];
  visibility: Visibility;
};

/** modal 全文：含 blocks 与元信息，diff 在服务端算好一并下发 */
export type RevisionDetail = {
  id: string;
  snapshottedAt: string;
  reason: RevisionReason;
  title: string;
  tags: string[];
  visibility: Visibility;
  pinned: boolean;
  wordCount: number;
  lines: string[];
  /** 当前已保存版本的正文行，供前端对比（快照写到当前之间的变化） */
  currentLines: string[];
};

/** 内容指纹：只有这几个字段影响「版本是否不同」，slug/日期不算 */
function hashContent(input: {
  title: string;
  blocks: unknown[];
  tags: string[];
  visibility: string;
  pinned: boolean;
}): string {
  const raw = JSON.stringify({
    title: input.title,
    blocks: input.blocks,
    tags: input.tags,
    visibility: input.visibility,
    pinned: input.pinned,
  });
  return createHash("sha256").update(raw).digest("hex");
}

function excerptOf(plain: string, max = 60): string {
  const flat = plain.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/**
 * 保存前给「库里当前的旧版本」留一份快照。
 *
 * 节流：内容没变不存；距上一条 <5 分钟则更新那条；否则新增。
 * 保留数：超出上限删最老的（0 = 不限）。
 * 快照失败不能影响正常保存——整个函数吞掉异常，调用方无需 try/catch。
 *
 * postId 用文章 _id 的字符串形式，slug 会变、_id 不会。
 */
export async function recordRevision(
  post: {
    _id?: unknown;
    slug: string;
    title: string;
    blocks: unknown[];
    tags: string[];
    visibility: Visibility;
    pinned: boolean;
    publishedAt: Date | null;
  },
  reason: RevisionReason,
  retention: number
): Promise<void> {
  try {
    const db = await getDb();
    const col = db.collection<RevisionDoc>("revisions");
    const postId = String(post._id);
    const now = new Date();
    const hash = hashContent(post);
    const plain = blocksToPlainText(post.blocks);

    const latest = await col.findOne(
      { postId },
      { sort: { snapshottedAt: -1 } }
    );

    // 内容没变就不产生新版本。
    // 注意 beforeRestore：恢复前留底时，即使 hash 和最新快照相同，
    // 也说明「当前状态已经被记录过了」，不必重复存。
    if (latest && latest.hash === hash) return;

    const snapshot: Omit<RevisionDoc, "_id"> = {
      postId,
      title: post.title,
      blocks: post.blocks as RevisionDoc["blocks"],
      tags: post.tags,
      visibility: post.visibility,
      pinned: post.pinned,
      publishedAt: post.publishedAt,
      excerpt: excerptOf(plain),
      wordCount: plain.replace(/\s/g, "").length,
      hash,
      snapshottedAt: now,
      reason,
    };

    if (
      latest &&
      now.getTime() - new Date(latest.snapshottedAt).getTime() < THROTTLE_MS
    ) {
      // 短时间内连续保存：更新那条，而不是堆一堆快照
      await col.updateOne(
        { _id: latest._id as ObjectId },
        { $set: snapshot }
      );
      return;
    }

    await col.insertOne(snapshot as RevisionDoc & { _id: ObjectId });

    // 超限清理：只保留最新 N 条，0 表示不限
    if (retention > 0) {
      const all = await col
        .find({ postId }, { projection: { _id: 1 }, sort: { snapshottedAt: -1 } })
        .toArray();
      const stale = all.slice(retention);
      if (stale.length) {
        await col.deleteMany({ _id: { $in: stale.map((d) => d._id as ObjectId) } });
      }
    }
  } catch {
    // 快照是「尽力而为」的附加功能，失败绝不阻断保存/恢复主流程
  }
}

/** 列出某篇文章的历史版本摘要（不含正文块），按时间倒序 */
export async function listRevisionSummaries(
  postId: string
): Promise<RevisionSummary[]> {
  try {
    const db = await getDb();
    const docs = await db
      .collection<RevisionDoc>("revisions")
      .find(
        { postId },
        {
          projection: {
            postId: 0,
            blocks: 0,
            hash: 0,
            publishedAt: 0,
            pinned: 0,
          },
          sort: { snapshottedAt: -1 },
        }
      )
      .toArray();
    return docs.map((d) => ({
      id: String(d._id),
      snapshottedAt: new Date(d.snapshottedAt).toISOString(),
      reason: d.reason,
      title: d.title,
      excerpt: d.excerpt ?? "",
      wordCount: d.wordCount ?? 0,
      tags: d.tags ?? [],
      visibility: d.visibility,
    }));
  } catch {
    return [];
  }
}

/**
 * 取单条快照全文（点开 modal 才调用），并一并返回当前已保存版本的正文行，
 * 差异对比在服务端算好下发，前端只负责渲染。
 */
export async function getRevisionDetail(
  postId: string,
  revisionId: string
): Promise<RevisionDetail | null> {
  try {
    if (!ObjectId.isValid(revisionId)) return null;
    const db = await getDb();
    const revision = await db.collection<RevisionDoc>("revisions").findOne({
      _id: new ObjectId(revisionId),
      postId,
    });
    if (!revision) return null;

    const current = await db
      .collection("posts")
      .findOne({ _id: new ObjectId(postId) });
    const currentLines = blocksToLines((current?.blocks as unknown[]) ?? []);

    return {
      id: String(revision._id),
      snapshottedAt: new Date(revision.snapshottedAt).toISOString(),
      reason: revision.reason,
      title: revision.title,
      tags: revision.tags ?? [],
      visibility: revision.visibility,
      pinned: Boolean(revision.pinned),
      wordCount: revision.wordCount ?? 0,
      lines: blocksToLines(revision.blocks ?? []),
      currentLines,
    };
  } catch {
    return null;
  }
}

/** 恢复成功后回传给前端的完整文章数据，供客户端重设 state（router.refresh 不会重置 useState） */
export type RestoredPost = {
  slug: string;
  title: string;
  blocks: RevisionDoc["blocks"];
  tags: string[];
  visibility: Visibility;
  pinned: boolean;
};

/**
 * 把某条快照的正文写回当前文章。slug 沿用当前的，不改地址。
 * 恢复前会再留一份 beforeRestore 快照，保证「恢复」本身也可回退。
 * 返回恢复后的完整文章数据（前端据此刷新界面）；失败返回 null。
 */
export async function restoreRevision(
  postId: string,
  revisionId: string,
  retention: number
): Promise<RestoredPost | null> {
  const db = await getDb();
  const revisions = db.collection<RevisionDoc>("revisions");
  const posts = db.collection("posts");
  const oid = new ObjectId(postId);

  if (!ObjectId.isValid(revisionId)) return null;
  const revision = await revisions.findOne({
    _id: new ObjectId(revisionId),
    postId,
  });
  if (!revision) return null;

  const current = await posts.findOne({ _id: oid });
  if (!current) return null;

  // 恢复前留底：把「当前已保存版本」存成 beforeRestore 快照。
  // 这里单独构造，因为 current 的 _id 是 ObjectId，postId 要用字符串。
  await recordRevision(
    {
      _id: oid,
      slug: String(current.slug),
      title: String(current.title),
      blocks: (current.blocks as unknown[]) ?? [],
      tags: (current.tags as string[]) ?? [],
      visibility: current.visibility as Visibility,
      pinned: Boolean(current.pinned),
      publishedAt: (current.publishedAt as Date | null) ?? null,
    },
    "beforeRestore",
    retention
  );

  const blocks = (revision.blocks ?? []) as RevisionDoc["blocks"];
  const tags = (revision.tags ?? []) as string[];
  const title = String(revision.title);
  const visibility = revision.visibility;
  const pinned = Boolean(revision.pinned);
  const plain = blocksToPlainText(blocks);
  await posts.updateOne(
    { _id: oid },
    {
      $set: {
        title,
        blocks,
        plainText: plain,
        tags,
        visibility,
        pinned,
        updatedAt: new Date(),
      },
    }
  );

  return { slug: String(current.slug), title, blocks, tags, visibility, pinned };
}
