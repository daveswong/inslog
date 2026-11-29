import JSZip from "jszip";
import { EJSON } from "bson";
import { getDb } from "./mongodb";
import { getSettings } from "./settings";

/**
 * 站点数据备份：只导出 posts / tags / settings 三个集合。
 *
 * 刻意不碰 auth / passkeys / pending_changes / meta / revisions——那些是凭据
 * 和内部状态，不该出现在交给用户的备份文件里。已软删的文章仍包含在 posts
 * 中（带 deleted 标记），跟 scripts/export-backup.mjs 口径一致。
 *
 * 在内存里打包后直接回传浏览器，不写服务器磁盘、不进 Blob。
 */

/** BlockNote 块 → 粗略 Markdown。目标是能读，不是 1:1 还原富文本。 */
function blockText(block: Record<string, unknown>): string {
  if (typeof block.content === "string") return block.content;
  if (!Array.isArray(block.content)) return "";
  return block.content
    .map((c: unknown) => {
      if (!c || typeof c !== "object") return "";
      const part = c as Record<string, unknown>;
      let text = String(part.text ?? "");
      const styles = part.styles as Record<string, unknown> | undefined;
      if (styles) {
        if (styles.bold) text = `**${text}**`;
        if (styles.italic) text = `*${text}*`;
        if (styles.code) text = `\`${text}\``;
      }
      return text;
    })
    .join("");
}

function blocksToMarkdown(blocks: unknown, depth = 0): string {
  if (!Array.isArray(blocks)) return "";
  const lines: string[] = [];
  for (const raw of blocks) {
    if (!raw || typeof raw !== "object") continue;
    const block = raw as Record<string, unknown>;
    const text = blockText(block);
    const type = String(block.type ?? "paragraph");
    const props = (block.props ?? {}) as Record<string, unknown>;
    if (type === "heading") {
      const level = Math.min(6, Math.max(1, Number(props.level ?? 1)));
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
      lines.push(`![${String(props.caption ?? "")}](${String(props.url ?? "")})`);
    } else if (type === "file") {
      lines.push(`[📎 ${String(props.name ?? "文件")}](${String(props.url ?? "")})`);
    } else if (type === "audio") {
      lines.push(`[🔊 ${String(props.name ?? "音频")}](${String(props.url ?? "")})`);
    } else if (type === "video") {
      lines.push(`[🎬 ${String(props.name ?? "视频")}](${String(props.url ?? "")})`);
    } else {
      lines.push(text);
    }
    if (Array.isArray(block.children) && block.children.length) {
      lines.push(...blocksToMarkdown(block.children, depth + 1));
    }
  }
  return lines.join("\n");
}

function toISO(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" || typeof value === "number") {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return String(value ?? "");
}

/** 生成备份 zip 的字节；posts/tags/settings 三个 JSON + 每篇文章的 Markdown */
export async function buildBackupZip(): Promise<Uint8Array> {
  const db = await getDb();
  // settings 用 getSettings() 而不是直读集合：文件后端（SETTINGS_STORE=file）
  // 的设置在 config/settings.json 里，直读集合会导出空。
  const [posts, tags, settings] = await Promise.all([
    db.collection("posts").find({}).sort({ createdAt: 1 }).toArray(),
    db.collection("tags").find({}).sort({ name: 1 }).toArray(),
    getSettings().catch(() => null),
  ]);

  const zip = new JSZip();
  // 用 MongoDB Extended JSON 导出：ObjectId 落成 {"$oid":...}、Date 落成
  // {"$date":...}。这样在 Atlas / Compass / mongoimport 导入时类型能原样还原，
  // 站点代码里的 getTime() / toISOString() / new ObjectId(id) 才不会崩。
  // 普通 JSON.stringify 会把它们压成字符串，导回去就成了「残的」数据。
  zip.file("posts.json", EJSON.stringify(posts, null, 2));
  zip.file("tags.json", EJSON.stringify(tags, null, 2));
  // settings 是单个文档（_id:"site"），包成数组，跟 posts/tags 的导入方式一致
  zip.file("settings.json", EJSON.stringify([settings ?? {}], null, 2));
  zip.file("恢复说明.txt", RESTORE_README);

  const postsDir = zip.folder("posts")!;
  for (const post of posts) {
    const front = [
      "---",
      `title: ${JSON.stringify(post.title)}`,
      `slug: ${post.slug}`,
      `visibility: ${post.visibility}`,
      `tags: ${JSON.stringify(post.tags ?? [])}`,
      `date: ${toISO(post.publishedAt ?? post.createdAt)}`,
      "---",
      "",
    ].join("\n");
    // 已删文章同样导出；文件名加 -deleted，避免和复用同一 slug 的新文章互相覆盖
    const rawName = `${post.slug}${post.deleted ? "-deleted" : ""}.md`;
    const name = rawName.replace(/[^a-zA-Z0-9._-]/g, "-");
    postsDir.file(name, front + blocksToMarkdown(post.blocks) + "\n");
  }

  return zip.generateAsync({ type: "uint8array" });
}

/**
 * 恢复说明（随备份一起下载）。改这里记得同步 scripts/export-backup.mjs 的同名常量。
 * 说明为什么存在：备份是 Extended JSON，得用 MongoDB 的导入工具才能把
 * ObjectId/Date 类型还原；直接用普通编辑器另存会破坏类型。
 */
export const RESTORE_README = `inslog 数据备份 · 恢复说明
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

/** 备份文件名带上时间戳，方便区分多次下载 */
export function backupFileName(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 16);
  return `inslog-backup-${stamp}.zip`;
}
