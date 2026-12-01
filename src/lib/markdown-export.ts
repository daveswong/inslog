import JSZip from "jszip";
import { getDb } from "./mongodb";
import { getSettings } from "./settings";
import { siteOrigin } from "./site-url";
import type { PostDoc } from "./types";

/**
 * 文章 Markdown 导出：把公开文章导成 md 压缩包，供 AI 知识库 / 文档系统导入。
 *
 * 跟数据备份（backup.ts）的区别：
 * - 只导 public 且未软删的文章——这些本来对外可见，所以不需要邮件确认，登录后直接下载。
 * - 输出的 md 是「给人读」的成品（含表格、链接、样式），不是备份里那个粗略版。
 * - 不落磁盘、不进 Blob，内存打包后直接回传浏览器。
 */

type Inline = Record<string, unknown>;

/** BlockNote 的行内样式在不同版本里有对象 / 数组两种形态，这里都兼容。 */
function styleFlags(styles: unknown): {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  code: boolean;
  highlight: boolean;
  link?: string;
} {
  const out = {
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    code: false,
    highlight: false,
    link: undefined as string | undefined,
  };
  if (!styles) return out;

  // 对象形态：{ bold: true, link: { url: "..." } }
  if (!Array.isArray(styles) && typeof styles === "object") {
    const s = styles as Record<string, unknown>;
    out.bold = !!s.bold;
    out.italic = !!s.italic;
    out.underline = !!s.underline;
    out.strike = !!s.strike || !!s.strikethrough;
    out.code = !!s.code;
    out.highlight = !!s.highlight;
    const link = s.link;
    if (link && typeof link === "object") {
      out.link = String((link as Record<string, unknown>).url ?? "") || undefined;
    } else if (typeof link === "string") {
      out.link = link || undefined;
    }
    return out;
  }

  // 数组形态：[{ type: "bold" }, { type: "link", attrs: { url: "..." } }]
  for (const item of styles as unknown[]) {
    if (!item || typeof item !== "object") continue;
    const s = item as Record<string, unknown>;
    const kind = String(s.type ?? "");
    if (kind === "link") {
      const attrs = s.attrs as Record<string, unknown> | undefined;
      out.link = String(attrs?.url ?? s.url ?? "") || undefined;
    } else if (kind in out) {
      (out as unknown as Record<string, boolean>)[kind] = true;
    }
  }
  return out;
}

/** 行内内容 → Markdown（样式标记 + 链接） */
function inlineToMarkdown(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((raw) => {
      if (!raw || typeof raw !== "object") return "";
      const part = raw as Inline;
      let text = String(part.text ?? "");
      if (!text) return "";
      const f = styleFlags(part.styles);
      // 链接包最外层，样式标记在内
      if (f.code) text = `\`${text}\``;
      if (f.highlight) text = `==${text}==`;
      if (f.strike) text = `~~${text}~~`;
      if (f.underline) text = `<u>${text}</u>`;
      if (f.italic) text = `*${text}*`;
      if (f.bold) text = `**${text}**`;
      if (f.link) text = `[${text}](${f.link})`;
      return text;
    })
    .join("");
}

/** Markdown 单元格内容不能带换行，压成一行 */
function cellText(cell: unknown): string {
  return inlineToMarkdown((cell as Inline)?.content).replace(/\r?\n/g, " ").trim();
}

/** 表格 → Markdown 表格；兼容 tableContent 新格式与 children 老格式 */
function tableToMarkdown(block: Inline): string[] {
  const c = block.content;
  let rows: unknown[][] = [];
  if (c && typeof c === "object" && !Array.isArray(c)) {
    const content = c as Inline;
    if (Array.isArray(content.rows)) rows = content.rows as unknown[][];
  }
  if (!rows.length && Array.isArray(block.children)) {
    rows = (block.children as unknown[])
      .filter((row) => Array.isArray((row as Inline)?.children))
      .map((row) => (row as Inline).children as unknown[]);
  }
  if (!rows.length) return [];

  const lines: string[] = [];
  rows.forEach((row, index) => {
    const cells = (row ?? []).map(cellText);
    lines.push(`| ${cells.join(" | ")} |`);
    if (index === 0) lines.push(`| ${cells.map(() => "---").join(" | ")} |`);
  });
  return lines;
}

/** BlockNote 块 → Markdown，递归处理 children */
function blocksToMarkdown(blocks: unknown, depth = 0): string {
  if (!Array.isArray(blocks)) return "";
  const lines: string[] = [];
  for (const raw of blocks) {
    if (!raw || typeof raw !== "object") continue;
    const block = raw as Inline;
    const type = String(block.type ?? "paragraph");
    const props = (block.props ?? {}) as Record<string, unknown>;
    const text = inlineToMarkdown(block.content);
    const indent = "  ".repeat(depth);

    if (type === "heading") {
      const level = Math.min(6, Math.max(1, Number(props.level ?? 1)));
      lines.push(`${"#".repeat(level)} ${text}`);
    } else if (type === "bulletListItem") {
      lines.push(`${indent}- ${text}`);
    } else if (type === "numberedListItem") {
      lines.push(`${indent}1. ${text}`);
    } else if (type === "checkListItem") {
      lines.push(`${indent}- [${props.checked ? "x" : " "}] ${text}`);
    } else if (type === "codeBlock") {
      const lang = String(props.language ?? "");
      lines.push(`\`\`\`${lang}`, text, "```");
    } else if (type === "quote") {
      lines.push(`${indent}> ${text}`);
    } else if (type === "divider") {
      lines.push("---");
    } else if (type === "image") {
      lines.push(`![${String(props.caption ?? "")}](${String(props.url ?? "")})`);
    } else if (type === "file") {
      lines.push(`[${String(props.name ?? "文件")}](${String(props.url ?? "")})`);
    } else if (type === "audio") {
      lines.push(`[🔊 ${String(props.name ?? "音频")}](${String(props.url ?? "")})`);
    } else if (type === "video") {
      lines.push(`[🎬 ${String(props.name ?? "视频")}](${String(props.url ?? "")})`);
    } else if (type === "table") {
      lines.push(...tableToMarkdown(block));
    } else {
      lines.push(text);
    }

    if (Array.isArray(block.children) && block.children.length) {
      lines.push(blocksToMarkdown(block.children, depth + 1));
    }
  }
  return lines.join("\n");
}

function dateOf(post: PostDoc): string {
  const value = post.publishedAt ?? post.createdAt;
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  return String(value ?? "");
}

/** 文件名：保留中文 slug，只去掉路径危险字符；序号保证导入时的先后顺序 */
function fileName(index: number, slug: string): string {
  const safe = slug.replace(/[\\/:*?"<>|\r\n]/g, "-").slice(0, 80) || "post";
  return `${String(index).padStart(3, "0")}-${safe}.md`;
}

function exportReadme(siteName: string): string {
  return `# ${siteName || "站点"} · 文章 Markdown 导出
============================

这个压缩包里是本站已公开发布的文章，每篇一个 .md 文件，按发布时间倒序编号。

- frontmatter 含标题、发布日期、标签和原文网址，导入 AI 知识库时可作为来源信息。
- 图片、文件、音视频保留正文里的外链，文件本体不在包里（它们存在对象存储）。
- 草稿、私有和已删除的文章不在导出范围内。

文件名前面的序号只用于保持顺序，不影响文章内容。
`;
}

/** 生成公开文章 Markdown 压缩包的字节 */
export async function buildMarkdownZip(): Promise<Uint8Array> {
  const db = await getDb();
  const [posts, settings] = await Promise.all([
    db
      .collection<PostDoc>("posts")
      .find({ visibility: "public", deleted: { $ne: true } })
      .toArray(),
    getSettings().catch(() => null),
  ]);

  // 按展示时间倒序：定稿时间优先，缺字段的老文章退回创建时间
  posts.sort((a, b) => {
    const ta = (a.publishedAt ?? a.createdAt) instanceof Date
      ? (a.publishedAt ?? a.createdAt).getTime()
      : 0;
    const tb = (b.publishedAt ?? b.createdAt) instanceof Date
      ? (b.publishedAt ?? b.createdAt).getTime()
      : 0;
    return tb - ta;
  });

  const origin = siteOrigin();
  const zip = new JSZip();
  zip.file("说明.txt", exportReadme(settings?.siteName ?? ""));

  posts.forEach((post, index) => {
    const url = `${origin}/posts/${encodeURIComponent(post.slug)}`;
    const front = [
      "---",
      `title: ${JSON.stringify(post.title)}`,
      `date: ${dateOf(post)}`,
      `slug: ${JSON.stringify(post.slug)}`,
      `tags: ${JSON.stringify(post.tags ?? [])}`,
      `source: ${JSON.stringify(url)}`,
      "---",
      "",
    ].join("\n");
    zip.file(fileName(index + 1, post.slug), front + blocksToMarkdown(post.blocks) + "\n");
  });

  return zip.generateAsync({ type: "uint8array" });
}

/** 导出文件名带日期，方便区分多次下载 */
export function markdownFileName(): string {
  const stamp = new Date().toISOString().slice(0, 10);
  return `inslog-markdown-${stamp}.zip`;
}
