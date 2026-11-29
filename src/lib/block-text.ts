/**
 * 从 BlockNote 块里提取纯文本，供搜索 / 快照摘要 / 字数统计共用。
 * 递归遍历 children，把 content 里的 text 拼起来。
 */
export function blocksToPlainText(blocks: unknown[]): string {
  const parts: string[] = [];
  const walk = (items: unknown[]) => {
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const block = item as Record<string, unknown>;
      const content = block.content;
      if (typeof content === "string") {
        parts.push(content);
      } else if (Array.isArray(content)) {
        for (const c of content) {
          if (
            c &&
            typeof c === "object" &&
            typeof (c as Record<string, unknown>).text === "string"
          ) {
            parts.push((c as Record<string, unknown>).text as string);
          }
        }
      }
      if (Array.isArray(block.children)) walk(block.children);
    }
  };
  walk(blocks);
  return parts.join(" ");
}

/** 按行提取纯文本，供版本差异对比使用（每个顶层块一行） */
export function blocksToLines(blocks: unknown[]): string[] {
  return blocks.map((item) => {
    if (!item || typeof item !== "object") return "";
    const block = item as Record<string, unknown>;
    const content = block.content;
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      return content
        .map((c) =>
          c && typeof c === "object" && typeof (c as Record<string, unknown>).text === "string"
            ? (c as Record<string, unknown>).text
            : ""
        )
        .join("");
    }
    return "";
  });
}
