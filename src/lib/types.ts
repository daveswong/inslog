import type { Block } from "@blocknote/core";

export type Visibility = "draft" | "private" | "public";

export interface PostDoc {
  _id?: unknown;
  slug: string;
  title: string;
  blocks: Block[];
  plainText: string;
  tags: string[];
  visibility: Visibility;
  /** 置顶：排在这条时间线的最前面，方便别人找到 */
  pinned: boolean;
  /** 软删除标记：true 表示已删除，前台一律当作不存在；老文档缺字段按 false 处理 */
  deleted?: boolean;
  publishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** 快照来源：正常保存前留底 / 恢复前留底 */
export type RevisionReason = "save" | "beforeRestore";

/**
 * 文章历史版本快照（独立 revisions 集合，不内嵌进 PostDoc）。
 * 用文章的 _id 关联，不用可变的 slug。
 * 不存 plainText——恢复时从 blocks 重算即可，省一份重复数据。
 * excerpt/wordCount 是给列表用的小摘要，避免列表查询去读整篇 blocks。
 */
export interface RevisionDoc {
  _id?: unknown;
  postId: string;
  title: string;
  blocks: Block[];
  tags: string[];
  visibility: Visibility;
  pinned: boolean;
  publishedAt: Date | null;
  /** 正文开头摘要（列表用，非完整 plainText） */
  excerpt: string;
  /** 字数（列表与 modal 的可识别信息） */
  wordCount: number;
  /** 内容指纹，用于「内容没变就不存」的节流判断 */
  hash: string;
  snapshottedAt: Date;
  reason: RevisionReason;
}

export interface TagDoc {
  _id?: unknown;
  name: string;
  createdAt: Date;
}

/** 一条链接：标题和网址都由站长自己填。社交链接、页脚链接共用这个结构 */
export interface SocialLink {
  title: string;
  url: string;
}

export type SocialLinks = SocialLink[];

/** 页脚链接：跟社交链接结构一样，只是显示在页脚另起的一行（如 ICP 备案号） */
export type FooterLink = SocialLink;
export type FooterLinks = FooterLink[];

/** 一条搜索引擎验证：标题由站长自己标记是哪个引擎，token 输出到 meta 标签 */
export interface SearchVerification {
  title: string;
  token: string;
}

export interface SettingsDoc {
  _id: "site";
  siteName: string;
  description: string;
  author: string;
  seoTitle: string;
  seoDescription: string;
  seoKeywords: string;
  /** 搜索引擎站点验证：标题自己标记，token 输出 meta；数量不限 */
  searchVerifications: SearchVerification[];
  social: SocialLinks;
  /** 页脚另起一行的链接（标题 + 网址），如 ICP 备案号 */
  footerLinks: FooterLinks;
  favicon: string;
  ogImage: string;
  footerText: string;
  postsPerPage: number;
  /** 接收「更换 / 解绑验证器」确认邮件的地址；为空则这类操作整体禁用 */
  notifyEmail: string;
  /** 首次安装向导是否走完。老文档缺字段时按 false 处理 */
  setupCompleted: boolean;
  /** 界面语言：zh-CN / en；空字符串表示用默认（环境变量或本地配置） */
  uiLanguage: string;
  /** 正文字号（px），全站以此为基准等比缩放；范围 12–20，默认 16 */
  fontSize: number;
  /** 自动暂存间隔，单位分钟；0 表示关闭 */
  autosaveMinutes: number;
  /** 每篇文章最多保留的历史版本数；0 表示不限制 */
  versionRetention: number;
  updatedAt: Date;
}

export const DEFAULT_SETTINGS: Omit<SettingsDoc, "updatedAt"> = {
  _id: "site",
  siteName: "inslog",
  description: "",
  author: "",
  seoTitle: "",
  seoDescription: "",
  seoKeywords: "",
  searchVerifications: [],
  social: [],
  footerLinks: [],
  favicon: "",
  ogImage: "",
  footerText: "",
  postsPerPage: 20,
  notifyEmail: "",
  setupCompleted: false,
  uiLanguage: "",
  fontSize: 16,
  autosaveMinutes: 5,
  versionRetention: 10,
};
