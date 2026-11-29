// 整站备份：导出文章 JSON + 每篇 Markdown + 站点设置 / 标签。
// 刻意不导出 auth / passkeys / pending_changes —— 那是凭据，不该出现在备份文件里。
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MongoClient } from "mongodb";
import { EJSON } from "bson";
import { resolveDb } from "./_db.mjs";

// 恢复说明：改这里记得同步 src/lib/backup.ts 的同名常量（网页下载那份）
const RESTORE_README = `inslog 数据备份 · 恢复说明
================================

这个压缩包里有三个 JSON 文件，对应数据库的三个集合：
  posts.json     -> posts 集合（文章，含正文 blocks 和已删除的文章）
  tags.json      -> tags 集合（标签）
  settings.json  -> settings 集合（站点设置，只有一个文档 _id = "site"）
posts/ 目录下的 .md 是给人看的纯文本版本，导入数据库用不到，可以不管。

这些 JSON 是 MongoDB Extended JSON（_id 写成 {"$oid":...}，日期写成
{"$date":...}），必须用 MongoDB 的导入工具还原类型。不要用普通编辑器
打开另存为 JSON，否则 ObjectId 和日期会变成字符串，站点会出错。

【恢复到一个全新的空库】推荐
把 <连接串> 换成你的 MongoDB 连接串，<库名> 换成原来的数据库名
（就是 .env 里的 MONGODB_DB_NAME，这个名字必须和原来一致），依次执行：

  mongoimport --uri "<连接串>" --db <库名> --collection posts --file posts.json --jsonArray
  mongoimport --uri "<连接串>" --db <库名> --collection tags --file tags.json --jsonArray
  mongoimport --uri "<连接串>" --db <库名> --collection settings --file settings.json --jsonArray

如果目标集合里已经有数据、且 _id 可能重复，加 --drop 先清空再导入：
（--drop 会删掉该集合现有全部数据，确认不要了再加）

【用 MongoDB Compass / Atlas 网页导入】
  Compass：连上数据库 -> 选库 -> Import Data -> 选 posts.json ->
           目标集合填 posts，格式选 JSON/Extended JSON -> Import。
           tags.json 导到 tags，settings.json 导到 settings。
  Atlas：Database -> 选库 -> Import Data -> 上传对应 JSON -> 填集合名。

【恢复后要注意】
1. 备份只含 posts / tags / settings，不含登录凭据（Passkey、验证器、
   待确认记录）。恢复后需要用 RECOVERY_TOKEN（应急恢复密钥）登录，
   再到设置页重新绑定 Passkey / 验证器。
2. 图片和附件本身存在对象存储（Vercel Blob / S3 / 本地），
   备份里只有它们的网址，不含文件本体。恢复数据库后，
   确保对象存储服务还在、文件还在，图片才显示得出来。
3. 导入完成后打开站点首页确认文章和设置都正常，再重新绑定登录方式。
`;

const { uri, dbName } = resolveDb();

const client = new MongoClient(uri);
await client.connect();
const db = client.db(dbName);

const [posts, tags, settings] = await Promise.all([
  db.collection("posts").find({}).sort({ createdAt: 1 }).toArray(),
  db.collection("tags").find({}).sort({ name: 1 }).toArray(),
  db.collection("settings").findOne({ _id: "site" }),
]);

const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 16);
const outDir = join("backups", stamp);
mkdirSync(join(outDir, "posts"), { recursive: true });

// 用 MongoDB Extended JSON：ObjectId/Date 落成 {"$oid"}/{"$date"}，
// 在 Atlas / Compass / mongoimport 导入时类型能原样还原。
writeFileSync(join(outDir, "posts.json"), EJSON.stringify(posts, null, 2));
writeFileSync(join(outDir, "tags.json"), EJSON.stringify(tags, null, 2));
// settings 包成数组，跟 posts/tags 导入方式一致
writeFileSync(join(outDir, "settings.json"), EJSON.stringify([settings ?? {}], null, 2));
writeFileSync(join(outDir, "恢复说明.txt"), RESTORE_README);

/** BlockNote 块 → 粗略 Markdown。目标是能读，不是 1:1 还原富文本。 */
function blockText(block) {
  if (typeof block.content === "string") return block.content;
  if (!Array.isArray(block.content)) return "";
  return block.content
    .map((c) => {
      if (!c || typeof c !== "object") return "";
      let text = String(c.text ?? "");
      if (c.styles) {
        if (c.styles.bold) text = `**${text}**`;
        if (c.styles.italic) text = `*${text}*`;
        if (c.styles.code) text = `\`${text}\``;
      }
      return text;
    })
    .join("");
}

function blocksToMarkdown(blocks, depth = 0) {
  const lines = [];
  for (const block of blocks ?? []) {
    const text = blockText(block);
    const type = block.type ?? "paragraph";
    if (type === "heading") {
      const level = Math.min(6, Math.max(1, Number(block.props?.level ?? 1)));
      lines.push(`${"#".repeat(level)} ${text}`);
    } else if (type === "bulletListItem") {
      lines.push(`${"  ".repeat(depth)}- ${text}`);
    } else if (type === "numberedListItem") {
      lines.push(`${"  ".repeat(depth)}1. ${text}`);
    } else if (type === "codeBlock") {
      lines.push("```", text, "```");
    } else if (type === "quote") {
      lines.push(`> ${text}`);
    } else if (type === "divider") {
      lines.push("---");
    } else if (type === "image") {
      lines.push(`![${block.props?.caption ?? ""}](${block.props?.url ?? ""})`);
    } else if (type === "file") {
      lines.push(`[📎 ${block.props?.name ?? "文件"}](${block.props?.url ?? ""})`);
    } else if (type === "audio") {
      lines.push(`[🔊 ${block.props?.name ?? "音频"}](${block.props?.url ?? ""})`);
    } else if (type === "video") {
      lines.push(`[🎬 ${block.props?.name ?? "视频"}](${block.props?.url ?? ""})`);
    } else {
      lines.push(text);
    }
    if (Array.isArray(block.children) && block.children.length) {
      lines.push(...blocksToMarkdown(block.children, depth + 1));
    }
  }
  return lines.join("\n");
}

for (const post of posts) {
  const front = [
    "---",
    `title: ${JSON.stringify(post.title)}`,
    `slug: ${post.slug}`,
    `visibility: ${post.visibility}`,
    `tags: ${JSON.stringify(post.tags ?? [])}`,
    `date: ${(post.publishedAt ?? post.createdAt).toISOString()}`,
    "---",
    "",
  ].join("\n");

  // 已删文章同样导出（数据不真删）；文件名加 -deleted 后缀，
  // 避免和复用同一 slug 的新文章互相覆盖
  const file = `${post.slug}${post.deleted ? "-deleted" : ""}.md`.replace(/[^a-zA-Z0-9._-]/g, "-");
  // 文件/音视频都在正文块里，blocksToMarkdown 会一并转出来
  writeFileSync(
    join(outDir, "posts", file),
    front + blocksToMarkdown(post.blocks) + "\n"
  );
}

await client.close();
console.log(`已备份 ${posts.length} 篇文章到 ${outDir}`);
console.log("凭据集合（auth / passkeys / pending_changes）未导出。");
