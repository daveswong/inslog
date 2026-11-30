import { getDb } from "./mongodb";
import {
  DEFAULT_SETTINGS,
  type FooterLinks,
  type SearchVerification,
  type SettingsDoc,
  type SocialLinks,
} from "./types";

/** 自动暂存间隔上限：一天，防止误填超大数字让定时器溢出 */
const AUTOSAVE_MAX_MINUTES = 1440;

/** 每篇最多保留的版本数上限：防止误填超大数字拖慢列表查询 */
const VERSION_MAX_RETENTION = 200;

/** 正文字号范围（px）：全站 rem 都相对 html，填太大会把排版撑坏 */
const FONT_SIZE_MIN = 12;
const FONT_SIZE_MAX = 20;

/**
 * 正文字号的统一校验：空值/非数字回退默认 16，超出 12–20 夹到边界。
 * 保存表单和读配置文件都走这里，两条路径规则一致。
 */
export function normalizeFontSize(raw: unknown): number {
  if (raw === null || raw === undefined || String(raw).trim() === "") {
    return DEFAULT_SETTINGS.fontSize;
  }
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_SETTINGS.fontSize;
  return Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, Math.round(n)));
}

/**
 * 自动暂存间隔的统一校验：非数字、负数回退默认值，0 表示关闭，上限截断。
 * 保存表单和读取配置文件都走这里，避免两条路径规则不一致。
 */
export function normalizeAutosaveMinutes(raw: unknown): number {
  // 空值走默认值：0 是明确的「关闭」，不能把没填当成关闭
  if (raw === null || raw === undefined || String(raw).trim() === "") {
    return DEFAULT_SETTINGS.autosaveMinutes;
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_SETTINGS.autosaveMinutes;
  return Math.min(AUTOSAVE_MAX_MINUTES, Math.floor(n));
}

/**
 * 历史版本保留数的统一校验：空值/负数/非数字回退默认值，0 表示不限，设上限截断。
 * 和自动暂存一样，保存表单与读配置文件都走这里，两条路径规则一致。
 */
export function normalizeVersionRetention(raw: unknown): number {
  if (raw === null || raw === undefined || String(raw).trim() === "") {
    return DEFAULT_SETTINGS.versionRetention;
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_SETTINGS.versionRetention;
  return Math.min(VERSION_MAX_RETENTION, Math.floor(n));
}

/** 验证 token 长度上限：正常 token 远短于此，防止误填整段内容 */
const VERIFY_TOKEN_MAX = 500;

/**
 * 搜索引擎验证 token 的统一清洗：去空白和换行，剥掉尖括号与引号，限长。
 * Next 输出到 meta 时会转义，这里再收一道，避免误填的标签混进 <head>。
 */
export function normalizeVerificationToken(raw: unknown): string {
  return String(raw ?? "")
    .replace(/[\r\n<>"']/g, "")
    .trim()
    .slice(0, VERIFY_TOKEN_MAX);
}

/**
 * 验证列表统一清洗：标题纯文本、token 去危险字符，空项丢掉。
 * 条数不设上限——写多少条都是站长自己决定，程序只保证存进去的是干净值。
 */
export function normalizeSearchVerifications(raw: unknown): SearchVerification[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> =>
      Boolean(item && typeof item === "object")
    )
    .map((item) => ({
      title: String(item.title ?? "")
        .replace(/[\r\n<>]/g, "")
        .trim()
        .slice(0, 80),
      token: normalizeVerificationToken(item.token),
    }))
    .filter((item) => item.title && item.token);
}
import { getEnvValue } from "./env-config";
import { readSettingsFile, writeSettingsFile, type SettingsFileShape } from "./settings-file";

type SettingsCollection = Omit<SettingsDoc, "_id"> & { _id: string };

/**
 * 站点设置存在哪儿。
 *
 * - mongodb（默认）：存进数据库的 settings 集合。跟着数据库一起备份。
 * - file：存进项目根目录的 config/settings.json。改完立刻生效，不用连库；
 *   数据库只放文章。适合想让站点信息独立于数据库、或者想直接手改这个文件的用法。
 *
 * 由 .env 里的 SETTINGS_STORE 决定，部署时定好，程序不猜。
 */
export type SettingsStore = "mongodb" | "file";

export function settingsStore(): SettingsStore {
  const raw = (getEnvValue("SETTINGS_STORE") ?? "").trim().toLowerCase();
  return raw === "file" ? "file" : "mongodb";
}

/** 上一次读设置时，配置文件有没有出问题（页面用它来提示站长） */
let settingsFileProblem: string | null = null;

/**
 * 链接地址白名单：只放行 http / https / mailto。
 *
 * 用户填什么都可能——填一段 <script> 或 "javascript:..." 进来，
 * 如果原样塞进 <a href>，点一下就执行代码了。这里在写入前就把不认识的
 * 协议整个丢掉（返回空串，随后被 .filter(url => url) 过滤掉），
 * 所以页面上任何链接的 href 都只可能是安全协议。标题那边是 React 的 {}
 * 插值，天然转义，填 HTML/JS 也只会原样显示成文本。
 */
export function safeLinkUrl(raw: unknown): string {
  const url = String(raw ?? "").trim();
  if (!url) return "";
  try {
    const protocol = new URL(url).protocol;
    return protocol === "http:" || protocol === "https:" || protocol === "mailto:"
      ? url
      : "";
  } catch {
    // 不是绝对路径（比如用户只填了 "example.com"）也当成无效丢掉，
    // 免得相对路径在 href 里指向站点内的意外位置。
    return "";
  }
}

/**
 * 链接数组统一清洗：标题去空白当纯文本，网址过白名单，空项丢掉。
 * 社交链接和页脚链接都走这里，两条路径规则一致。
 */
function normalizeLinks(raw: unknown): SocialLinks {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> =>
      Boolean(item && typeof item === "object")
    )
    .map((item) => ({
      title: String(item.title ?? "").trim(),
      url: safeLinkUrl(item.url),
    }))
    .filter((item) => item.title && item.url);
}

/**
 * 老版本的社交链接是固定三个字段 { github, x, email }。
 * 新版本改成用户自己填的 { title, url } 数组，读的时候把老数据转过来，不丢链接。
 * 只在读取时转换，不回写——用户下次保存社交链接时自然落成新格式。
 */
function normalizeSocial(raw: unknown): SocialLinks {
  if (Array.isArray(raw)) return normalizeLinks(raw);
  if (raw && typeof raw === "object") {
    const old = raw as Record<string, unknown>;
    const links: SocialLinks = [];
    const github = safeLinkUrl(old.github);
    const x = safeLinkUrl(old.x);
    if (github) links.push({ title: "GitHub", url: github });
    if (x) links.push({ title: "X", url: x });
    if (old.email) links.push({ title: "Email", url: `mailto:${String(old.email)}` });
    return links;
  }
  return [];
}

/** 页脚链接读取清洗：没有旧格式，只用新数组格式 */
function normalizeFooterLinks(raw: unknown): FooterLinks {
  return normalizeLinks(raw);
}

/** 文件里读出来的是 JSON，日期得转回 Date */
function toDate(value: unknown): Date {
  if (value instanceof Date) return value;
  const parsed = new Date(String(value ?? ""));
  return Number.isNaN(parsed.getTime()) ? new Date(0) : parsed;
}

/**
 * 把文件里的值收敛成合法的设置。
 *
 * 这个后端主打「想直接手改这个文件」，所以文件是人写的：
 * postsPerPage 写成 "abc"、social 写成对象而不是数组都很常见。
 * 不校验的话，NaN 会一路传到 MongoDB 的 $limit 里，首页直接 500。
 */
function sanitizeSettings(raw: SettingsFileShape): SettingsDoc {
  const { _id: _ignored, updatedAt: rawUpdatedAt, ...rest } = raw;

  const postsPerPage = Number(rest.postsPerPage);
  const notifyEmail = String(rest.notifyEmail ?? "");
  const uiLanguage = String(rest.uiLanguage ?? "");
  const fontSize = normalizeFontSize(rest.fontSize);
  const autosaveMinutes = normalizeAutosaveMinutes(rest.autosaveMinutes);
  const versionRetention = normalizeVersionRetention(rest.versionRetention);

  const text = (value: unknown): string =>
    typeof value === "string" ? value : value == null ? "" : String(value);

  return {
    ...DEFAULT_SETTINGS,
    siteName: text(rest.siteName) || DEFAULT_SETTINGS.siteName,
    description: text(rest.description),
    author: text(rest.author),
    seoTitle: text(rest.seoTitle),
    seoDescription: text(rest.seoDescription),
    seoKeywords: text(rest.seoKeywords),
    searchVerifications: normalizeSearchVerifications(rest.searchVerifications),
    social: normalizeSocial(rest.social),
    footerLinks: normalizeFooterLinks(rest.footerLinks),
    favicon: text(rest.favicon),
    ogImage: text(rest.ogImage),
    footerText: text(rest.footerText),
    postsPerPage:
      Number.isFinite(postsPerPage) && postsPerPage > 0
        ? Math.min(50, Math.round(postsPerPage))
        : DEFAULT_SETTINGS.postsPerPage,
    notifyEmail,
    setupCompleted: rest.setupCompleted === true,
    uiLanguage,
    fontSize,
    autosaveMinutes,
    versionRetention,
    _id: "site",
    updatedAt: toDate(rawUpdatedAt),
  } as SettingsDoc;
}

export async function getSettings(): Promise<SettingsDoc> {
  if (settingsStore() === "file") {
    const read = readSettingsFile();
    if (read.state === "missing") {
      return { ...DEFAULT_SETTINGS, updatedAt: new Date(0) };
    }
    if (read.state === "broken") {
      // 配置文件坏了不能悄悄回退到默认值：那会让站点名、通知邮箱全丢，
      // 而用户只看到站点「变了个样」，根本不知道是文件出了问题。
      // 这里返回默认值让页面还能打开，但记下问题，由页面明确提示。
      settingsFileProblem = `配置文件 config/settings.json 读取失败：${read.error}`;
      return { ...DEFAULT_SETTINGS, updatedAt: new Date(0) };
    }
    settingsFileProblem = null;
    return sanitizeSettings(read.values);
  }

  settingsFileProblem = null;
  try {
    const db = await getDb();
    const doc = await db
      .collection<SettingsCollection>("settings")
      .findOne({ _id: "site" });
    // 合并默认值：老文档缺新增字段（如 notifyEmail）时不至于读成 undefined
    if (doc) {
      return {
        ...DEFAULT_SETTINGS,
        ...doc,
        social: normalizeSocial(doc.social),
        footerLinks: normalizeFooterLinks(doc.footerLinks),
        fontSize: normalizeFontSize(doc.fontSize),
        autosaveMinutes: normalizeAutosaveMinutes(doc.autosaveMinutes),
        versionRetention: normalizeVersionRetention(doc.versionRetention),
        searchVerifications: normalizeSearchVerifications(doc.searchVerifications),
        updatedAt: doc.updatedAt ?? new Date(0),
      } as SettingsDoc;
    }
  } catch {
    // 数据库还没配好或连不上时，站点仍要能打开（尤其是安装向导）
    return { ...DEFAULT_SETTINGS, updatedAt: new Date(0) };
  }
  // 未初始化时返回默认值（不写入，保持只读）
  return { ...DEFAULT_SETTINGS, updatedAt: new Date(0) };
}

/**
 * 配置文件后端当前有没有问题（读不出来）。
 *
 * getSettings() 不会因为文件坏掉就抛错——那样整页会 500，用户什么都做不了。
 * 改为返回默认值 + 记下这个问题，由页面把话说清楚。
 */
export function settingsFileIssue(): string | null {
  return settingsFileProblem;
}

export async function saveSettings(
  values: Partial<Omit<SettingsDoc, "_id" | "updatedAt">>
): Promise<SettingsDoc> {
  const current = await getSettings();
  const merged: SettingsDoc = {
    ...current,
    ...values,
    _id: "site",
    updatedAt: new Date(),
  };

  if (settingsStore() === "file") {
    const { _id: _ignored, ...rest } = merged;
    // 保存是「读出来 → 合并 → 写回」，两次并发保存会互相覆盖：
    // 后写的那个拿着旧快照，把先写的改动抹掉了。
    // 这里用一条链把写操作串起来，同一时刻只有一个在写。
    const result = await enqueueFileWrite(() =>
      writeSettingsFile(rest as unknown as Record<string, unknown>)
    );
    if (!result.ok) throw new Error(result.error);
    return merged;
  }

  const db = await getDb();
  await db.collection<SettingsCollection>("settings").updateOne(
    { _id: "site" },
    { $set: merged },
    { upsert: true }
  );
  return merged;
}

/** 文件写入的串行队列：后到的排在前一个后面 */
let fileWriteChain: Promise<void> = Promise.resolve();

function enqueueFileWrite<T>(
  task: () => T | Promise<T>
): Promise<T> {
  const run = (): Promise<T> => Promise.resolve().then(task);
  const next = fileWriteChain.then(run, run);
  // 链本身吞掉异常，避免一次失败让后面全部卡住
  fileWriteChain = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}
