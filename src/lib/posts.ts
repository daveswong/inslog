import { ObjectId } from "mongodb";
import { getDb } from "./mongodb";
import { makeSlug } from "./slug";
import { blocksToPlainText } from "./block-text";
import type { PostDoc, Visibility } from "./types";

/**
 * 软删除：已删文章标记 deleted=true，但文档仍留在库里。
 * 所有读取/冲突检查都要带上这个条件；用 $ne 是为了兼容没有该字段的老文档。
 */
const NOT_DELETED = { deleted: { $ne: true } };

/**
 * 定稿时间：public 和 private 都算定稿，draft 为 null。
 *
 * 改成草稿时不能把原来的定稿时间抹掉：文章临时改草稿再改回来时，
 * 原始发布时间应该还在，不然 RSS 和 sitemap 的时间会变成「改回来的那一刻」。
 */
function publishedAtFor(v: Visibility, existing: Date | null, now: Date): Date | null {
  // draft 也保留已有时间：只是不再对外展示，不销毁记录
  if (v === "draft") return existing;
  return existing ?? now;
}

/** 自定义地址撞车时抛出，让上层提示用户换一个，而不是报「数据库连接异常」 */
export class SlugConflictError extends Error {
  constructor() {
    super("SLUG_CONFLICT");
    this.name = "SlugConflictError";
  }
}

export async function createPost(input: {
  title: string;
  blocks: unknown[];
  tags: string[];
  visibility: Visibility;
  pinned?: boolean;
  /** 用户手填的地址；留空则自动生成 */
  customSlug?: string;
}): Promise<PostDoc> {
  const db = await getDb();
  const posts = db.collection<PostDoc>("posts");
  const now = new Date();

  // 已删文章的 slug 已释放，可以复用——冲突检查只看未删文档
  let slug: string;
  if (input.customSlug) {
    // 用户指定的地址不带随机后缀，撞车必须报错，不能悄悄换一个
    if (await posts.findOne({ slug: input.customSlug, ...NOT_DELETED })) {
      throw new SlugConflictError();
    }
    slug = input.customSlug;
  } else {
    // 自动生成：随机后缀碰撞概率极低，但重名标题仍然检查一遍，绝不让两篇文章共用一个地址。
    // 每生成一个 slug 都要检查一次，「先判断再生成」会漏掉最后一次生成的那个。
    slug = makeSlug(input.title);
    for (let attempt = 0; attempt < 6; attempt++) {
      const clash = await posts.findOne({ slug, ...NOT_DELETED });
      if (!clash) break;
      slug = makeSlug(input.title);
    }
  }

  const doc: PostDoc = {
    slug,
    title: input.title,
    blocks: input.blocks as PostDoc["blocks"],
    plainText: blocksToPlainText(input.blocks),
    tags: input.tags,
    visibility: input.visibility,
    pinned: input.pinned ?? false,
    deleted: false,
    publishedAt: publishedAtFor(input.visibility, null, now),
    createdAt: now,
    updatedAt: now,
  };
  await posts.insertOne(doc as PostDoc & { _id: ObjectId });
  await syncTags(db, input.tags);
  return doc;
}

export async function updatePost(
  slug: string,
  input: {
    title: string;
    blocks: unknown[];
    tags: string[];
    visibility: Visibility;
    pinned?: boolean;
    /** 用户改过地址时传入的新 slug；留空或不变则保持原地址 */
    newSlug?: string;
  }
): Promise<PostDoc | null> {
  const db = await getDb();
  const posts = db.collection<PostDoc>("posts");
  const existing = await posts.findOne({ slug, ...NOT_DELETED });
  if (!existing) return null;

  // 地址改了才做重名检查和写入；不变时连查都不用查
  const finalSlug = input.newSlug && input.newSlug !== slug ? input.newSlug : slug;
  if (
    finalSlug !== slug &&
    (await posts.findOne({ slug: finalSlug, ...NOT_DELETED }))
  ) {
    throw new SlugConflictError();
  }

  const now = new Date();
  const publishedAt = publishedAtFor(
    input.visibility,
    existing.publishedAt ?? null,
    now
  );

  await posts.updateOne(
    { slug },
    {
      $set: {
        slug: finalSlug,
        title: input.title,
        blocks: input.blocks as PostDoc["blocks"],
        plainText: blocksToPlainText(input.blocks),
        tags: input.tags,
        visibility: input.visibility,
        pinned: input.pinned ?? false,
        publishedAt,
        updatedAt: now,
      },
    }
  );
  await syncTags(db, input.tags);
  return {
    ...existing,
    ...input,
    // 返回的 slug 必须是库里实际写入的那个，前端跳转要用
    slug: finalSlug,
    // plainText 是从 blocks 算出来的，input 里没有这个字段；
    // 不补上的话，返回的是旧值，跟库里实际写入的对不上
    plainText: blocksToPlainText(input.blocks),
    publishedAt,
    updatedAt: now,
  } as PostDoc;
}

/**
 * 按 slug 读取。
 * includeHidden=false（默认）：只允许 public，私有/草稿返回 null（当作不存在）。
 * includeHidden=true：登录后用，可读任意状态。
 */
export async function getPostBySlug(
  slug: string,
  includeHidden = false
): Promise<PostDoc | null> {
  const db = await getDb();
  // 已删文章无论是否登录都当作不存在（includeHidden 只放宽可见性，不放宽删除）
  const filter: Record<string, unknown> = { slug, ...NOT_DELETED };
  if (!includeHidden) filter.visibility = "public";
  const doc = await db.collection<PostDoc>("posts").findOne(filter);
  return doc;
}

export async function listPosts(opts: {
  visibility?: Visibility;
  includeHidden?: boolean;
  tag?: string;
  page?: number;
  limit?: number;
  query?: string;
} = {}): Promise<{ items: PostDoc[]; total: number }> {
  const db = await getDb();
  const filter: Record<string, unknown> = { ...NOT_DELETED };

  // 访客默认只看 public；登录后 includeHidden 则不加可见性限制
  if (opts.visibility) {
    filter.visibility = opts.visibility;
  } else if (!opts.includeHidden) {
    filter.visibility = "public";
  }

  if (opts.tag) filter.tags = opts.tag;

  if (opts.query) {
    const q = opts.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(q, "i");
    filter.$or = [{ title: re }, { plainText: re }, { tags: re }];
  }

  const page = Math.max(1, opts.page ?? 1);
  const limit = Math.max(1, opts.limit ?? 10);
  const collection = db.collection<PostDoc>("posts");
  const total = await collection.countDocuments(filter);
  // 只按一条时间线排序：定稿文章用 publishedAt，草稿用 createdAt（草稿没有定稿时间）
  // 否则草稿的 publishedAt 为 null，会被排到列表最底部，位置和显示日期对不上
  const items = await collection
    .aggregate<PostDoc>([
      { $match: filter },
      // 置顶的排在最前面，其余按显示日期倒序。
      // 用 $ifNull 把老文章缺字段的情况补成 false——否则 MongoDB 会把缺字段排成 null，
      // 布尔值和 null 混排会让顺序错乱。
      {
        $addFields: {
          // 草稿按创建时间排，其余按定稿时间排。
          // 草稿的 publishedAt 现在是保留着的（临时改草稿再改回来，时间不丢），
          // 所以这里要按 visibility 分开取，不能直接用 $ifNull。
          sortDate: {
            $cond: [
              { $eq: ["$visibility", "draft"] },
              "$createdAt",
              { $ifNull: ["$publishedAt", "$createdAt"] },
            ],
          },
          isPinned: { $ifNull: ["$pinned", false] },
        },
      },
      { $sort: { isPinned: -1, sortDate: -1, _id: -1 } },
      { $skip: (page - 1) * limit },
      { $limit: limit },
      { $unset: ["sortDate", "isPinned"] },
    ])
    .toArray();
  return { items, total };
}

export async function deletePost(slug: string): Promise<boolean> {
  const db = await getDb();
  // 软删除：标记后前台一律当不存在，但文档留在库里。slug 随之释放，可被新文章复用。
  const result = await db.collection<PostDoc>("posts").updateOne(
    { slug, ...NOT_DELETED },
    { $set: { deleted: true, updatedAt: new Date() } }
  );
  if (result.modifiedCount > 0) await syncTags(db, []);
  return result.modifiedCount > 0;
}

/** 保存文章后同步标签表：用到的补进表里，没人再引用的删掉 */
async function syncTags(
  db: Awaited<ReturnType<typeof getDb>>,
  usedTags: string[]
) {
  for (const name of usedTags) {
    await db.collection("tags").updateOne(
      { name },
      { $setOnInsert: { name, createdAt: new Date() } },
      { upsert: true }
    );
  }
  const all = await db.collection("tags").find({}).toArray();
  for (const doc of all) {
    const name = doc.name as string;
    if (usedTags.includes(name)) continue;
    const used = await db
      .collection<PostDoc>("posts")
      .countDocuments({ tags: name, ...NOT_DELETED });
    if (used === 0) await db.collection("tags").deleteOne({ name });
  }
}

/**
 * 标签重命名 / 合并：把 fromNames 里的每个旧名在所有文章中换成 toName，旧名去重。
 * 同时记下旧名→新名的映射，访问 /?tag=旧名 时跳到新标签，别让老链接失效。
 * 若旧名后来被重新用作新标签（tags 表里又有了），映射自动失效，链接按原样工作。
 */
export async function renameTags(
  fromNames: string[],
  toName: string
): Promise<void> {
  const db = await getDb();
  const posts = db.collection<PostDoc>("posts");
  const fromSet = new Set(
    fromNames.map((n) => n.trim()).filter((n) => n && n !== toName)
  );
  if (fromSet.size === 0) return;

  // 单用户博客文章量很小，逐条改比聚合管道更新更好兼容老版本 MongoDB。
  // 含软删文章一起改，保持 tags 数组一致（软删文章不对外，但数据别留旧名）。
  const cursor = posts.find({ tags: { $in: [...fromSet] } });
  while (await cursor.hasNext()) {
    const doc = await cursor.next();
    if (!doc) break;
    const nextTags = [
      ...new Set(doc.tags.map((t) => (fromSet.has(t) ? toName : t))),
    ];
    if (nextTags.join("\n") !== doc.tags.join("\n")) {
      await posts.updateOne(
        { _id: doc._id },
        { $set: { tags: nextTags, updatedAt: new Date() } }
      );
    }
  }

  // 用全量在用的标签重建 tags 表：新名补进去，没人用的旧名删掉
  const used = (await posts.distinct("tags", NOT_DELETED)) as string[];
  await syncTags(db, used);

  // 旧名→新名映射，供旧链接跳转
  for (const from of fromSet) {
    await db.collection("tagAliases").updateOne(
      { from },
      { $set: { from, to: toName, updatedAt: new Date() } },
      { upsert: true }
    );
  }
}

/** 查标签旧名对应的新名；旧名现在又成了真实标签时不跳转，避免链接被错误改写。 */
export async function tagAliasFor(name: string): Promise<string | null> {
  const db = await getDb();
  const alias = await db.collection("tagAliases").findOne({ from: name });
  if (!alias) return null;
  const to = alias.to as string;
  if (!to || to === name) return null;
  // 旧名被重新启用了就让链接按原样工作，也避免 A→B→A 这种环
  if (await db.collection("tags").findOne({ name })) return null;
  return to;
}

/**
 * tag 目录。公开页面只列被 public 文章用过的标签，避免从目录推断出草稿内容。
 * 写作页传 includeHidden，才能把自己草稿/私有文章上的标签也选到。
 */
export async function listTags(opts: { includeHidden?: boolean } = {}): Promise<string[]> {
  const db = await getDb();
  const docs = await db.collection("tags").find({}).sort({ name: 1 }).toArray();
  const names = docs.map((d) => d.name as string);
  if (opts.includeHidden) return names;
  const used = (await db
    .collection<PostDoc>("posts")
    .distinct("tags", { visibility: "public", ...NOT_DELETED })) as string[];
  return names.filter((name) => used.includes(name));
}
