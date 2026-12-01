"use client";

// 站点设置：四组平铺，一个保存按钮，只提交改过的字段
import { useActionState, useEffect, useState, type ReactNode } from "react";
import type { SearchVerification, SettingsDoc, SocialLink } from "@/lib/types";
import { saveSiteSettings, type SettingsState } from "./actions";
import ImageField from "./image-field";
import type { ClientStorageProvider } from "@/lib/upload-client";
import { useT } from "@/components/i18n-provider";

const initialState: SettingsState = { status: "idle", message: "" };

/**
 * 社交链接在表单里的样子。
 *
 * 多一个 id 只为渲染用，不进数据库——存的是 title / url 两个字段。
 * 用它做 React 的 key，删掉中间一条时节点不会错位、焦点不会跳到别的链接上。
 */
type SocialRow = SocialLink & { id: string };
type VerificationRow = SearchVerification & { id: string };

type Values = {
  siteName: string;
  description: string;
  author: string;
  seoTitle: string;
  seoDescription: string;
  seoKeywords: string;
  searchVerifications: VerificationRow[];
  postsPerPage: number;
  fontSize: number;
  autosaveMinutes: number;
  versionRetention: number;
  footerText: string;
  notifyEmail: string;
  favicon: string;
  ogImage: string;
  social: SocialRow[];
  footerLinks: SocialRow[];
};

let socialSeq = 0;
const nextSocialId = () => `social-${++socialSeq}`;
let footerSeq = 0;
const nextFooterId = () => `footer-${++footerSeq}`;
let verifySeq = 0;
const nextVerifyId = () => `verify-${++verifySeq}`;

/**
 * 把设置转成表单的值。
 *
 * prev 用来沿用已有的 id：位置和内容都对得上就复用，
 * 否则每次渲染都换新 key，输入框会失焦。
 */
function toValues(settings: SettingsDoc, prev?: Values): Values {
  const social: SocialRow[] = settings.social.map((link, index) => {
    const old = prev?.social[index];
    if (old && old.title === link.title && old.url === link.url) return old;
    return { ...link, id: nextSocialId() };
  });
  const footerLinks: SocialRow[] = settings.footerLinks.map((link, index) => {
    const old = prev?.footerLinks[index];
    if (old && old.title === link.title && old.url === link.url) return old;
    return { ...link, id: nextFooterId() };
  });
  const searchVerifications: VerificationRow[] = (settings.searchVerifications ?? []).map((item, index) => {
    const old = prev?.searchVerifications[index];
    if (old && old.title === item.title && old.token === item.token) return old;
    return { ...item, id: nextVerifyId() };
  });
  return {
    siteName: settings.siteName,
    description: settings.description,
    author: settings.author,
    seoTitle: settings.seoTitle,
    seoDescription: settings.seoDescription,
    seoKeywords: settings.seoKeywords,
    searchVerifications,
    postsPerPage: settings.postsPerPage,
    fontSize: settings.fontSize,
    autosaveMinutes: settings.autosaveMinutes,
    versionRetention: settings.versionRetention,
    footerText: settings.footerText,
    notifyEmail: settings.notifyEmail ?? "",
    favicon: settings.favicon,
    ogImage: settings.ogImage,
    social,
    footerLinks,
  };
}

type Props = {
  settings: SettingsDoc;
  /** 外观组里的主题 / 界面语言控件（独立保存，不进表单） */
  appearanceExtras?: ReactNode;
  /** 安全组里的 Passkey / 验证器管理（各自的操作，不进表单） */
  securityExtras?: ReactNode;
  /** 阅读与写作组里的独立操作（如 Markdown 导出，不进表单） */
  writingExtras?: ReactNode;
  /** 当前图片存储方案，决定上传走哪条路 */
  storageProvider: ClientStorageProvider;
};

export default function SettingsForm({
  settings,
  appearanceExtras,
  securityExtras,
  writingExtras,
  storageProvider,
}: Props) {
  const t = useT();
  const [state, action, pending] = useActionState(saveSiteSettings, initialState);
  const initial = toValues(settings);
  const [values, setValues] = useState<Values>(initial);

  // 保存成功后服务端会把新的 settings 传回来（router.refresh）。
  // 不同步的话 values 还是旧值，表单会一直显示「有未保存的改动」，
  // 保存按钮也一直亮着，用户能反复点。
  useEffect(() => {
    setValues((prev) => toValues(settings, prev));
  }, [settings]);

  const listKey = (
    key: "social" | "footerLinks" | "searchVerifications",
    source: Values
  ) =>
    key === "searchVerifications"
      ? JSON.stringify(
          source.searchVerifications.map(({ title, token }) => ({ title, token }))
        )
      : JSON.stringify(source[key].map(({ title, url }) => ({ title, url })));
  const changed = (key: keyof Values) =>
    key === "social" || key === "footerLinks" || key === "searchVerifications"
      ? listKey(key, values) !== listKey(key, initial)
      : values[key] !== initial[key];
  const dirtyKeys = (Object.keys(initial) as (keyof Values)[]).filter(changed);
  const dirty = dirtyKeys.length > 0;

  const set = <K extends keyof Values>(key: K, value: Values[K]) =>
    setValues((prev) => ({ ...prev, [key]: value }));

  const updateLink = (
    group: "social" | "footerLinks",
    index: number,
    key: keyof SocialLink,
    value: string
  ) =>
    set(
      group,
      values[group].map((link, i) => (i === index ? { ...link, [key]: value } : link))
    );
  const addLink = (group: "social" | "footerLinks") =>
    set(group, [
      ...values[group],
      {
        id: group === "social" ? nextSocialId() : nextFooterId(),
        title: "",
        url: "",
      },
    ]);
  const removeLink = (group: "social" | "footerLinks", index: number) =>
    set(group, values[group].filter((_, i) => i !== index));
  // 相邻两条交换位置；首尾越界直接忽略。数组顺序就是页面上的显示顺序。
  const moveLink = (
    group: "social" | "footerLinks",
    index: number,
    dir: -1 | 1
  ) => {
    const target = index + dir;
    if (target < 0 || target >= values[group].length) return;
    const list = [...values[group]];
    [list[index], list[target]] = [list[target], list[index]];
    set(group, list);
  };
  const updateVerification = (
    index: number,
    key: keyof SearchVerification,
    value: string
  ) =>
    set(
      "searchVerifications",
      values.searchVerifications.map((item, i) =>
        i === index ? { ...item, [key]: value } : item
      )
    );
  const addVerification = () =>
    set("searchVerifications", [
      ...values.searchVerifications,
      { id: nextVerifyId(), title: "", token: "" },
    ]);
  const removeVerification = (index: number) =>
    set(
      "searchVerifications",
      values.searchVerifications.filter((_, i) => i !== index)
    );

  // 可见控件用 _ 前缀命名，避免和下面提交的隐藏字段同名
  return (
    <form action={action}>
      {dirtyKeys.map((key) => (
        <input
          key={key}
          type="hidden"
          name={key}
          value={
            key === "searchVerifications"
              ? JSON.stringify(
                  values.searchVerifications.map(({ title, token }) => ({ title, token }))
                )
              : key === "social" || key === "footerLinks"
                ? JSON.stringify(
                    values[key].map(({ title, url }) => ({ title, url }))
                  )
                : String(values[key])
          }
        />
      ))}

      <section className="section">
        <h2 className="section-title">{t("站点信息")}</h2>
        <div>
          <div className="mb-3">
            <label className="form-label" htmlFor="siteName">{t("站点名")}</label>
            <input
              className="form-control rounded-0"
              id="siteName"
              name="_siteName"
              value={values.siteName}
              onChange={(e) => set("siteName", e.target.value)}
              required
            />
          </div>
          <div className="mb-3">
            <label className="form-label" htmlFor="description">{t("简介")}</label>
            <textarea
              className="form-control rounded-0"
              id="description"
              name="_description"
              value={values.description}
              onChange={(e) => set("description", e.target.value)}
              rows={2}
            />
          </div>
          <div className="mb-3">
            <label className="form-label" htmlFor="author">{t("作者")}</label>
            <input
              className="form-control rounded-0"
              id="author"
              name="_author"
              value={values.author}
              onChange={(e) => set("author", e.target.value)}
            />
          </div>
          <div className="mb-3">
            <label className="form-label" htmlFor="seoTitle">{t("标题")}</label>
            <input
              className="form-control rounded-0"
              id="seoTitle"
              name="_seoTitle"
              value={values.seoTitle}
              onChange={(e) => set("seoTitle", e.target.value)}
              placeholder={t("留空用站点名")}
            />
          </div>
          <div className="mb-3">
            <label className="form-label" htmlFor="seoDescription">{t("描述")}</label>
            <textarea
              className="form-control rounded-0"
              id="seoDescription"
              name="_seoDescription"
              value={values.seoDescription}
              onChange={(e) => set("seoDescription", e.target.value)}
              rows={2}
              placeholder={t("留空用简介")}
            />
          </div>
          <div className="mb-3">
            <label className="form-label" htmlFor="seoKeywords">{t("关键词")}</label>
            <input
              className="form-control rounded-0"
              id="seoKeywords"
              name="_seoKeywords"
              value={values.seoKeywords}
              onChange={(e) => set("seoKeywords", e.target.value)}
              placeholder={t("用逗号分隔")}
            />
          </div>
          <div className="form-label">{t("搜索引擎验证")}</div>
          {values.searchVerifications.map((item, index) => (
            <div className="social-row d-flex flex-wrap" key={item.id}>
              <input
                className="search-input"
                value={item.title}
                onChange={(e) => updateVerification(index, "title", e.target.value)}
                placeholder={t("标题，如 Google、百度")}
                aria-label={t("第 {n} 条验证的标题", { n: index + 1 })}
              />
              <input
                className="search-input"
                value={item.token}
                onChange={(e) => updateVerification(index, "token", e.target.value)}
                placeholder={t("验证 token")}
                aria-label={t("第 {n} 条验证的 token", { n: index + 1 })}
              />
              <button
                className="btn btn-outline-light btn-plain rounded-0"
                type="button"
                onClick={() => removeVerification(index)}
              >
                {t("删除")}
              </button>
            </div>
          ))}
          <button className="btn btn-outline-light btn-plain rounded-0" type="button" onClick={addVerification}>
            {t("添加")}
          </button>
        </div>
      </section>

      <section className="section">
        <h2 className="section-title">{t("外观")}</h2>
        {/* 主题和界面语言是独立控件（不进这个表单），放在外观组最前面 */}
        {appearanceExtras && <div className="settings-extras mb-4">{appearanceExtras}</div>}
        <div>
          <div className="mb-3">
            <label className="form-label" htmlFor="fontSize">{t("正文字号（像素）")}</label>
            <input
              className="form-control rounded-0"
              id="fontSize"
              name="_fontSize"
              type="number"
              min={12}
              max={20}
              step={1}
              value={values.fontSize}
              onChange={(e) => set("fontSize", Number(e.target.value))}
            />
          </div>
          <ImageField
            name="_favicon"
            label={t("网站图标")}
            value={values.favicon}
            provider={storageProvider}
            ratio="square"
            onChange={(v) => set("favicon", v)}
            placeholder={t("图片地址，留空用默认")}
          />
          <ImageField
            name="_ogImage"
            label={t("分享图")}
            value={values.ogImage}
            provider={storageProvider}
            ratio="wide"
            onChange={(v) => set("ogImage", v)}
            placeholder={t("图片地址，留空用默认渐变图标")}
          />
          <div className="mb-3">
            <label className="form-label" htmlFor="footerText">{t("页脚文字")}</label>
            <input
              className="form-control rounded-0"
              id="footerText"
              name="_footerText"
              value={values.footerText}
              onChange={(e) => set("footerText", e.target.value)}
              placeholder={t("留空则显示 © 2026。填了就整段替换它。")}
            />
          </div>
        </div>
      </section>

      <section className="section">
        <h2 className="section-title">{t("阅读与写作")}</h2>
        <div>
          <div className="mb-3">
            <label className="form-label" htmlFor="postsPerPage">{t("每页文章数")}</label>
            <input
              className="form-control rounded-0"
              id="postsPerPage"
              name="_postsPerPage"
              type="number"
              min={1}
              max={50}
              value={values.postsPerPage}
              onChange={(e) => set("postsPerPage", Number(e.target.value))}
            />
          </div>
          <div className="mb-3">
            <label className="form-label" htmlFor="autosave-minutes">{t("自动暂存间隔（分钟）")}</label>
            <input
              className="form-control rounded-0"
              id="autosave-minutes"
              name="_autosaveMinutes"
              type="number"
              min={0}
              max={1440}
              step={1}
              value={values.autosaveMinutes}
              onChange={(e) => set("autosaveMinutes", Number(e.target.value))}
            />
            <div className="form-text">
              {t("填 0 关闭；草稿只存在写作这台设备的浏览器里")}
            </div>
          </div>
          <div className="mb-3">
            <label className="form-label" htmlFor="versionRetention">{t("每篇保留的历史版本数")}</label>
            <input
              className="form-control rounded-0"
              id="versionRetention"
              name="_versionRetention"
              type="number"
              min={0}
              max={200}
              step={1}
              value={values.versionRetention}
              onChange={(e) => set("versionRetention", Number(e.target.value))}
            />
            <div className="form-text">
              {t("保存前的旧版本会留下；填 0 表示不限，超出数量自动清理最旧的")}
            </div>
          </div>
        </div>
        {writingExtras && <div className="settings-extras">{writingExtras}</div>}
      </section>

      <section className="section">
        <h2 className="section-title">{t("链接")}</h2>
        <div>
          <div className="form-label">{t("社交链接")}</div>
          {values.social.map((link, index) => (
            // key 用稳定的 id，不用下标：
            // 下标作 key 时，删掉中间一条，React 会复用错误的 DOM 节点，
            // 焦点会跳到不相干的那一条链接上。
            <div className="social-row d-flex flex-wrap" key={link.id}>
              <input
                className="search-input"
                value={link.title}
                onChange={(e) => updateLink("social", index, "title", e.target.value)}
                placeholder={t("标题")}
                aria-label={t("第 {n} 条社交链接的标题", { n: index + 1 })}
              />
              <input
                className="search-input"
                value={link.url}
                onChange={(e) => updateLink("social", index, "url", e.target.value)}
                placeholder="https://..."
                aria-label={t("第 {n} 条社交链接的地址", { n: index + 1 })}
              />
              <button
                className="btn btn-outline-light btn-plain rounded-0"
                type="button"
                aria-label={t("上移")}
                disabled={index === 0}
                onClick={() => moveLink("social", index, -1)}
              >
                ↑
              </button>
              <button
                className="btn btn-outline-light btn-plain rounded-0"
                type="button"
                aria-label={t("下移")}
                disabled={index === values.social.length - 1}
                onClick={() => moveLink("social", index, 1)}
              >
                ↓
              </button>
              <button
                className="btn btn-outline-light btn-plain rounded-0"
                type="button"
                onClick={() => removeLink("social", index)}
              >
                {t("删除")}
              </button>
            </div>
          ))}
          <button className="btn btn-outline-light btn-plain rounded-0" type="button" onClick={() => addLink("social")}>
            {t("添加")}
          </button>
          <div className="form-label mt-4">{t("页脚链接")}</div>
          <div className="form-text mb-3">
            {t("页脚链接单独显示在页脚下方，可放 ICP 备案号等。标题和网址都只当文字显示，填代码不会执行。")}
          </div>
          {values.footerLinks.map((link, index) => (
            <div className="social-row d-flex flex-wrap" key={link.id}>
              <input
                className="search-input"
                value={link.title}
                onChange={(e) => updateLink("footerLinks", index, "title", e.target.value)}
                placeholder={t("标题，如 ICP 备案号")}
                aria-label={t("第 {n} 条页脚链接的标题", { n: index + 1 })}
              />
              <input
                className="search-input"
                value={link.url}
                onChange={(e) => updateLink("footerLinks", index, "url", e.target.value)}
                placeholder="https://..."
                aria-label={t("第 {n} 条页脚链接的地址", { n: index + 1 })}
              />
              <button
                className="btn btn-outline-light btn-plain rounded-0"
                type="button"
                aria-label={t("上移")}
                disabled={index === 0}
                onClick={() => moveLink("footerLinks", index, -1)}
              >
                ↑
              </button>
              <button
                className="btn btn-outline-light btn-plain rounded-0"
                type="button"
                aria-label={t("下移")}
                disabled={index === values.footerLinks.length - 1}
                onClick={() => moveLink("footerLinks", index, 1)}
              >
                ↓
              </button>
              <button
                className="btn btn-outline-light btn-plain rounded-0"
                type="button"
                onClick={() => removeLink("footerLinks", index)}
              >
                {t("删除")}
              </button>
            </div>
          ))}
          <button className="btn btn-outline-light btn-plain rounded-0" type="button" onClick={() => addLink("footerLinks")}>
            {t("添加")}
          </button>
        </div>
      </section>

      <section className="section">
        <h2 className="section-title">{t("安全")}</h2>
        <div>
          <div className="mb-3">
            <label className="form-label" htmlFor="notifyEmail">{t("通知邮箱")}</label>
            <input
              className="form-control rounded-0"
              id="notifyEmail"
              name="_notifyEmail"
              type="email"
              value={values.notifyEmail}
              onChange={(e) => set("notifyEmail", e.target.value)}
            />
          </div>
        </div>
        {securityExtras && <div className="settings-extras">{securityExtras}</div>}
      </section>

      <div className="form-actions d-flex align-items-center">
        <button
          className="btn btn-outline-light btn-plain rounded-0"
          type="submit"
          disabled={pending || !dirty}
        >
          {pending ? t("保存中…") : t("保存")}
        </button>
        {state.message && (
          <span
            className={state.status === "error" ? "form-error form-msg" : "form-msg"}
            role={state.status === "error" ? "alert" : "status"}
          >
            {state.message}
          </span>
        )}
      </div>
    </form>
  );
}
