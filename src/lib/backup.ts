import JSZip from "jszip";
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
  // _id 是 Mongo 的 ObjectId，转成字符串免得 JSON 里变成怪对象
  const plain = (doc: Record<string, unknown>) =>
    JSON.parse(
      JSON.stringify(doc, (_key, value) =>
        value && typeof value === "object" && "_bsontype" in value
          ? String(value)
          : value
      )
    );

  zip.file("posts.json", JSON.stringify(posts.map(plain), null, 2));
  zip.file("tags.json", JSON.stringify(tags.map(plain), null, 2));
  zip.file("settings.json", JSON.stringify(settings ?? {}, null, 2));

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

/** 备份文件名带上时间戳，方便区分多次下载 */
export function backupFileName(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 16);
  return `inslog-backup-${stamp}.zip`;
}
