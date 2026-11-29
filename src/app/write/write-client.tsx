"use client";

import type { ClientStorageProvider } from "@/lib/upload-client";

import { useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import type { Block } from "@blocknote/core";
import type { Visibility } from "@/lib/types";
import { deletePostAction, renameTagsAction, savePost } from "./actions";
import {
  getRevisionAction,
  listRevisionsAction,
  restoreRevisionAction,
} from "./revision-actions";
import type { RevisionDetail, RevisionSummary } from "@/lib/revisions";
import { useT } from "@/components/i18n-provider";

type Props = {
  slug: string | null;
  postId: string | null;
  initialTitle: string;
  initialTags: string[];
  initialBlocks: Block[];
  initialVisibility: Visibility;
  initialPinned: boolean;
  availableTags: string[];
  storageProvider: ClientStorageProvider;
  siteOrigin: string;
  /** 自动暂存间隔（分钟），由站点设置统一配置；0 表示关闭 */
  autosaveMinutes: number;
};

type Draft = {
  title: string;
  blocks: Block[];
  tags: string[];
  visibility: Visibility;
  pinned: boolean;
  slugInput: string;
  savedAt: number;
};

const draftKeyFor = (slug: string | null) => `inslog:autosave:${slug ?? "new"}`;

type DiffLine = { type: "same" | "add" | "remove"; text: string };

/**
 * 轻量行级差异：比较「当前版本」和「历史版本」，展示恢复到历史版本的增减。
 * 用 LCS 求最长公共子序列，几十行实现，不引入依赖。
 * oldLines=当前已保存版，newLines=快照版；add 表示快照里多出来的行。
 */
function diffLines(oldLines: string[], newLines: string[]): DiffLine[] {
  const n = oldLines.length;
  const m = newLines.length;
  // dp[i][j] = old 前 i 行与 new 前 j 行的 LCS 长度
  const dp: number[][] = Array.from({ length: n + 1 }, () =>
    new Array<number>(m + 1).fill(0)
  );
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      dp[i][j] =
        oldLines[i - 1] === newLines[j - 1]
          ? dp[i - 1][j - 1] + 1
          : Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = n;
  let j = m;
  while (i > 0 && j > 0) {
    if (oldLines[i - 1] === newLines[j - 1]) {
      out.push({ type: "same", text: oldLines[i - 1] });
      i--;
      j--;
    } else if (dp[i - 1][j] >= dp[i][j - 1]) {
      out.push({ type: "remove", text: oldLines[i - 1] });
      i--;
    } else {
      out.push({ type: "add", text: newLines[j - 1] });
      j--;
    }
  }
  while (i > 0) out.push({ type: "remove", text: oldLines[--i] });
  while (j > 0) out.push({ type: "add", text: newLines[--j] });
  return out.reverse();
}

export default function WriteClient({
  slug,
  postId,
  initialTitle,
  initialTags,
  initialBlocks,
  initialVisibility,
  initialPinned,
  availableTags,
  storageProvider,
  siteOrigin,
  autosaveMinutes,
}: Props) {
  const t = useT();
  // BlockNote 依赖浏览器 API，关闭 SSR。
  // 关键：dynamic 要缓存，不能在每次渲染时重新构造，否则下面任何 input 的
  // setState 重渲染都会让编辑器被当成新组件卸载重挂载，表现为「每敲一个字闪一下」。
  const BlockEditor = useMemo(
    () =>
      dynamic(() => import("@/components/BlockEditor"), {
        ssr: false,
        loading: () => <div className="notice">{t("编辑器加载中…")}</div>,
      }),
    [t]
  );
  const VISIBILITY_OPTIONS: { value: Visibility; label: string }[] = [
    { value: "public", label: t("公开") },
    { value: "private", label: t("私有") },
    { value: "draft", label: t("草稿") },
  ];
  const router = useRouter();
  const [title, setTitle] = useState(initialTitle);
  const [tags, setTags] = useState(initialTags);
  const [tagOptions, setTagOptions] = useState(availableTags);
  const [newTag, setNewTag] = useState("");
  const [visibility, setVisibility] = useState<Visibility>(initialVisibility);
  const [pinned, setPinned] = useState(initialPinned);
  // 编辑时预填当前地址，留空表示让系统自动生成（新建）或保持原样（编辑）
  const [slugInput, setSlugInput] = useState(slug ?? "");
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [hint, setHint] = useState("");
  // 最近一次保存状态：local=暂存到本机浏览器，server=已写进数据库
  const [saveStatus, setSaveStatus] = useState<{
    kind: "local" | "server";
    at: number;
  } | null>(null);
  // 从非公开改成 public 时的二次确认
  const [confirmPublicOpen, setConfirmPublicOpen] = useState(false);

  // 标签管理：勾选多个旧名并到新名，单个勾选即重命名
  const [tagManagerOpen, setTagManagerOpen] = useState(false);
  const [tagSelected, setTagSelected] = useState<string[]>([]);
  const [tagTarget, setTagTarget] = useState("");
  const [tagBusy, setTagBusy] = useState(false);

  // 版本历史：列表在打开时按需拉取，点某条才取全文（含差异）
  const [historyOpen, setHistoryOpen] = useState(false);
  const [revisions, setRevisions] = useState<RevisionSummary[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [detail, setDetail] = useState<RevisionDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [restoring, setRestoring] = useState(false);

  // 自动暂存：间隔由站点设置统一下发；草稿只存在本机浏览器，不进数据库、不回显给服务器
  const autosaveMin = Math.max(0, Math.floor(autosaveMinutes || 0));
  const [restoredDraft, setRestoredDraft] = useState<Draft | null>(null);
  const [editorKey, setEditorKey] = useState(0);

  const [editorInitialBlocks, setEditorInitialBlocks] = useState(initialBlocks);

  // 正文块只在保存时取一次，避免每次输入都触发父组件重渲染
  const blocksRef = useRef<Block[]>(initialBlocks);
  const draftKey = draftKeyFor(slug);

  // 草稿里要存的最新值：正文放 ref，其它字段每次渲染同步进去
  const draftValues = useRef({ title, tags, visibility, pinned, slugInput });
  draftValues.current = { title, tags, visibility, pinned, slugInput };

  useEffect(() => {
    // 只在挂载时看一次草稿；有草稿就提示，绝不自动覆盖当前内容
    try {
      const raw = localStorage.getItem(draftKey);
      if (raw) {
        const parsed = JSON.parse(raw) as Draft;
        if (parsed && (parsed.title?.trim() || parsed.blocks?.length)) {
          setRestoredDraft(parsed);
        }
      }
    } catch {
      // 坏数据直接忽略，不打断写作
    }
  }, [draftKey]);

  // 定时写草稿：填 0 表示关闭；有草稿待处理时暂停，免得覆盖掉它
  useEffect(() => {
    if (autosaveMin <= 0 || restoredDraft) return;
    const id = window.setInterval(() => {
      const v = draftValues.current;
      const draft: Draft = {
        title: v.title,
        blocks: blocksRef.current,
        tags: v.tags,
        visibility: v.visibility,
        pinned: v.pinned,
        slugInput: v.slugInput,
        savedAt: Date.now(),
      };
      try {
        localStorage.setItem(draftKey, JSON.stringify(draft));
        setSaveStatus({ kind: "local", at: draft.savedAt });
      } catch {
        // 存不进去就静默跳过，不打扰写作
      }
    }, autosaveMin * 60 * 1000);
    return () => window.clearInterval(id);
  }, [autosaveMin, draftKey, restoredDraft]);

  const clearDraft = () => {
    try {
      localStorage.removeItem(draftKey);
    } catch {
      // 忽略
    }
  };

  const restoreDraft = () => {
    if (!restoredDraft) return;
    setTitle(restoredDraft.title ?? "");
    setTags(Array.isArray(restoredDraft.tags) ? restoredDraft.tags : []);
    setVisibility(restoredDraft.visibility ?? "draft");
    setPinned(Boolean(restoredDraft.pinned));
    setSlugInput(restoredDraft.slugInput ?? "");
    blocksRef.current = restoredDraft.blocks ?? [];
    // BlockEditor 只在挂载时读 initialContent，换 key 强制重建才能灌入草稿正文
    setEditorInitialBlocks(restoredDraft.blocks ?? []);
    setEditorKey((k) => k + 1);
    setSaveStatus({ kind: "local", at: restoredDraft.savedAt });
    setRestoredDraft(null);
  };

  const discardDraft = () => {
    clearDraft();
    setSaveStatus(null);
    setRestoredDraft(null);
  };

  const toggleTag = (tag: string) => {
    setTags(tags.includes(tag) ? tags.filter((t) => t !== tag) : [...tags, tag]);
  };

  const addTag = () => {
    const name = newTag.trim();
    if (!name) return;
    if (!tagOptions.includes(name)) setTagOptions([...tagOptions, name]);
    if (!tags.includes(name)) setTags([...tags, name]);
    setNewTag("");
  };

  const openTagManager = () => {
    setTagSelected([]);
    setTagTarget("");
    setTagManagerOpen(true);
  };

  const toggleTagSelected = (tag: string) => {
    setTagSelected((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
    );
  };

  const handleRenameTags = async () => {
    if (tagBusy) return;
    setTagBusy(true);
    const result = await renameTagsAction({ from: tagSelected, to: tagTarget });
    setTagBusy(false);
    if (!result.ok) {
      setHint(result.error);
      return;
    }
    // 合并后本地标签列表和文章上的选中状态一起更新，不用刷新整页
    const from = new Set(tagSelected);
    const target = tagTarget.trim();
    setTagOptions((prev) =>
      [...new Set(prev.map((t) => (from.has(t) ? target : t)))].sort((a, b) =>
        a.localeCompare(b)
      )
    );
    setTags((prev) => [...new Set(prev.map((t) => (from.has(t) ? target : t)))]);
    setTagManagerOpen(false);
    setHint(t("标签已更新"));
    router.refresh();
  };

  // 按钮文案跟着可见性走，一眼能看出这次保存会得到什么状态
  const saveLabel =
    visibility === "draft" ? t("保存草稿") : visibility === "private" ? t("保存为私有") : t("发布");

  const doSave = async () => {
    if (saving) return;
    setSaving(true);
    setHint(t("保存中…"));
    const result = await savePost({
      slug,
      customSlug: slugInput,
      title,
      blocks: blocksRef.current,
      tags,
      visibility,
      pinned,
    });
    if (!result.ok) {
      setSaving(false);
      setHint(result.error);
      return;
    }
    // 保存成功就清掉本机草稿，免得下次进来又提示恢复旧内容
    clearDraft();
    setSaveStatus({ kind: "server", at: Date.now() });
    // 保存成功就离开编辑页，直接看文章的实际效果
    // 这里故意不解除 saving，避免跳转前重复提交
    router.push(`/posts/${result.slug}`);
  };

  const handleSave = () => {
    if (saving) return;
    // 从草稿/私有改成公开时先问一句，防止误点把内容放出去
    if (visibility === "public" && initialVisibility !== "public") {
      setConfirmPublicOpen(true);
      return;
    }
    void doSave();
  };

  // Ctrl/Cmd+S 保存：用 ref 拿到最新的 handleSave，避免把整串 state 塞进依赖
  const saveRef = useRef(handleSave);
  saveRef.current = handleSave;
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        saveRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleDelete = async () => {
    if (!slug || deleting) return;
    // 删除不可撤销，必须先明确确认
    if (!window.confirm(t("确定删除这篇文章？删除后前台将不再显示。"))) return;
    setDeleting(true);
    setHint(t("删除中…"));
    const result = await deletePostAction(slug);
    if (!result.ok) {
      setDeleting(false);
      setHint(result.error);
      return;
    }
    clearDraft();
    router.push("/");
    router.refresh();
  };

  const openHistory = async () => {
    if (!slug || historyLoading) return;
    setHistoryOpen(true);
    setDetail(null);
    setHistoryLoading(true);
    const result = await listRevisionsAction(slug);
    setHistoryLoading(false);
    if (result.ok) setRevisions(result.data);
    else setHint(result.error);
  };

  const openDetail = async (revisionId: string) => {
    if (!slug || detailLoading) return;
    setDetailLoading(true);
    const result = await getRevisionAction(slug, revisionId);
    setDetailLoading(false);
    if (result.ok) setDetail(result.data);
    else setHint(result.error);
  };

  const handleRestore = async () => {
    if (!slug || !detail || restoring) return;
    if (
      !window.confirm(
        t("恢复到此刻会覆盖当前已保存的内容（当前内容会先存成一个版本）。确定继续？")
      )
    ) {
      return;
    }
    setRestoring(true);
    const result = await restoreRevisionAction(slug, detail.id);
    setRestoring(false);
    if (!result.ok) {
      setHint(result.error);
      return;
    }
    // router.refresh() 只更新 props，不会重设已挂载组件的 useState，界面会停在旧内容。
    // 用 action 回传的恢复后数据主动重设所有 state，并换 key 让编辑器读到写回的正文。
    const restored = result.data;
    setTitle(restored.title);
    setTags(restored.tags);
    setVisibility(restored.visibility);
    setPinned(restored.pinned);
    setSlugInput(restored.slug);
    blocksRef.current = restored.blocks;
    setEditorInitialBlocks(restored.blocks);
    setEditorKey((k) => k + 1);
    clearDraft();
    setDetail(null);
    setHistoryOpen(false);
    setHint(t("已恢复到该版本"));
  };

  const reasonLabel = (reason: RevisionDetail["reason"]) =>
    reason === "beforeRestore" ? t("恢复前留底") : t("保存前");

  const saveStatusText = saveStatus
    ? saveStatus.kind === "server"
      ? t("已保存到服务器 {time}", {
          time: new Date(saveStatus.at).toLocaleTimeString(),
        })
      : t("已暂存到本机 {time}", {
          time: new Date(saveStatus.at).toLocaleTimeString(),
        })
    : "";

  const diff = detail
    ? diffLines(detail.currentLines, detail.lines)
    : [];

  return (
    <>
      <div className="write-bar d-flex align-items-baseline">
        <a href={slug ? `/posts/${slug}` : "/"}>{t("← 返回")}</a>
        <span className="notice">{slug ? t("编辑文章") : t("新建文章")}</span>
        {saveStatusText && (
          <span className="small text-secondary ms-auto">{saveStatusText}</span>
        )}
      </div>

      {restoredDraft && (
        <div className="write-meta d-flex flex-wrap align-items-baseline">
          <span className="write-meta-label">
            {t("发现 {time} 的暂存草稿", {
              time: new Date(restoredDraft.savedAt).toLocaleString(),
            })}
          </span>
          <button type="button" className="visibility-option selected" onClick={restoreDraft}>
            {t("恢复")}
          </button>
          <button type="button" className="visibility-option" onClick={discardDraft}>
            {t("丢弃")}
          </button>
        </div>
      )}

      <input
        className="write-title"
        type="text"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder={t("文章标题")}
        aria-label={t("文章标题")}
      />

      <div className="write-tags">
        <div className="tag-list d-flex flex-wrap">
          {tagOptions.map((tag) => (
            <button
              type="button"
              key={tag}
              className={`tag-chip ${tags.includes(tag) ? "selected" : ""}`}
              aria-pressed={tags.includes(tag)}
              onClick={() => toggleTag(tag)}
            >
              {tag}
            </button>
          ))}
        </div>
        <div className="write-tag-add d-flex align-items-baseline">
          <input
            className="write-tag-input"
            type="text"
            value={newTag}
            onChange={(e) => setNewTag(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addTag();
              }
            }}
            placeholder={t("新建标签后回车")}
            aria-label={t("新建标签")}
          />
          <button className="write-tag-add-btn" type="button" onClick={addTag}>
            {t("添加")}
          </button>
          <button
            className="btn btn-link btn-sm link-secondary p-0"
            type="button"
            onClick={openTagManager}
          >
            {t("管理标签")}
          </button>
        </div>
      </div>

      <div className="write-editor">
        <BlockEditor
          key={editorKey}
          storageProvider={storageProvider}
          initialBlocks={editorInitialBlocks}
          onChange={(blocks) => {
            blocksRef.current = blocks;
          }}
        />
      </div>

      {/* 先选可见性，按钮在它下面（都靠左），按钮文案跟着可见性变 */}
      <div className="write-actions d-flex flex-column align-items-start">
        <div className="write-meta d-flex flex-wrap align-items-baseline">
          <span className="write-meta-label">{t("可见性")}</span>
          {VISIBILITY_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              className={`visibility-option ${
                visibility === option.value ? "selected" : ""
              }`}
              aria-pressed={visibility === option.value}
              onClick={() => setVisibility(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
        <div className="write-meta d-flex flex-wrap align-items-baseline">
          <label className="pin-toggle d-inline-flex align-items-center">
            <input
              type="checkbox"
              checked={pinned}
              onChange={(e) => setPinned(e.target.checked)}
            />
            <span>{t("置顶")}</span>
          </label>
          <span className="write-meta-hint">{t("置顶的文章排在列表最前面")}</span>
        </div>
        <div className="write-meta d-flex flex-wrap align-items-baseline">
          <span className="write-meta-label">{t("文章地址")}</span>
          <span className="write-slug-field d-inline-flex align-items-baseline">
            <span className="write-slug-prefix">{siteOrigin}/posts/</span>
            <input
              id="post-slug"
              className="write-slug-input"
              type="text"
              value={slugInput}
              onChange={(e) => setSlugInput(e.target.value)}
              placeholder={t("留空自动生成")}
              aria-label={t("文章地址")}
            />
          </span>
          <span className="write-meta-hint">{t("只能用小写字母、数字和连字符，中文会自动转拼音")}</span>
        </div>
        <div className="write-action-row d-flex flex-wrap align-items-center">
          <button
            className="btn btn-outline-light btn-plain rounded-0"
            type="button"
            disabled={saving}
            onClick={handleSave}
          >
            {saveLabel}
          </button>
          {slug && !saving && (
            <button
              className="write-delete-link"
              type="button"
              disabled={deleting}
              onClick={openHistory}
            >
              {t("版本历史")}
            </button>
          )}
          {slug && (
            <button
              className="write-delete-link"
              type="button"
              disabled={saving || deleting}
              onClick={handleDelete}
            >
              {t("删除这篇文章")}
            </button>
          )}
        </div>
        {hint && <div className="write-save-hint">{hint}</div>}
      </div>

      {historyOpen && (
        <>
          <div
            className="modal-backdrop fade show"
            onClick={() => setHistoryOpen(false)}
          />
          <div
            className="modal fade show d-block"
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label={t("版本历史")}
          >
            <div className="modal-dialog modal-dialog-scrollable modal-lg">
              <div className="modal-content rounded-0">
                <div className="modal-header">
                  <h5 className="modal-title">
                    {detail ? t("版本详情") : t("版本历史")}
                  </h5>
                  <button
                    type="button"
                    className="btn-close rounded-0"
                    aria-label={t("关闭")}
                    onClick={() => setHistoryOpen(false)}
                  />
                </div>
                <div className="modal-body">
                  {historyLoading && <div className="notice">{t("加载中…")}</div>}

                  {!historyLoading && revisions.length === 0 && (
                    <div className="notice">{t("还没有历史版本")}</div>
                  )}

                  {!historyLoading && revisions.length > 0 && (
                    <div className="list-group mb-3">
                      {revisions.map((rev) => (
                        <button
                          key={rev.id}
                          type="button"
                          className={`list-group-item list-group-item-action rounded-0 ${
                            detail?.id === rev.id ? "active" : ""
                          }`}
                          onClick={() => openDetail(rev.id)}
                        >
                          <div className="d-flex justify-content-between flex-wrap gap-2">
                            <span>
                              {new Date(rev.snapshottedAt).toLocaleString()}
                            </span>
                            <span>
                              {reasonLabel(rev.reason)} · {rev.wordCount} {t("字")}
                            </span>
                          </div>
                          <div className="text-truncate">{rev.title || t("无标题")}</div>
                          {rev.excerpt && (
                            <div className="small text-truncate opacity-75">
                              {rev.excerpt}
                            </div>
                          )}
                        </button>
                      ))}
                    </div>
                  )}

                  {detailLoading && <div className="notice">{t("加载中…")}</div>}

                  {!detailLoading && detail && (
                    <div className="border-top pt-3">
                      <div className="mb-2">
                        {new Date(detail.snapshottedAt).toLocaleString()} ·{" "}
                        {reasonLabel(detail.reason)} · {detail.wordCount} {t("字")}
                      </div>
                      <div className="small opacity-75 mb-3">
                        {t("可见性")}：{detail.visibility} · {t("标签")}：
                        {detail.tags.length ? detail.tags.join("、") : t("无")}
                      </div>
                      <div className="fw-semibold mb-2">
                        {t("正文差异（当前 → 该版本）")}
                      </div>
                      {diff.length === 0 ? (
                        <div className="small opacity-75">{t("正文没有变化")}</div>
                      ) : (
                        <div className="diff-view">
                          {diff.map((line, idx) => (
                            <div
                              key={idx}
                              className={
                                line.type === "add"
                                  ? "diff-add"
                                  : line.type === "remove"
                                    ? "diff-remove"
                                    : "diff-same"
                              }
                            >
                              <span className="diff-sign">
                                {line.type === "add"
                                  ? "+"
                                  : line.type === "remove"
                                    ? "−"
                                    : " "}
                              </span>
                              <span>{line.text || "\u00a0"}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
                <div className="modal-footer">
                  <button
                    type="button"
                    className="btn btn-outline-light btn-plain rounded-0"
                    onClick={() => setHistoryOpen(false)}
                  >
                    {t("取消")}
                  </button>
                  <button
                    type="button"
                    className="btn btn-outline-light btn-plain rounded-0"
                    disabled={!detail || restoring}
                    onClick={handleRestore}
                  >
                    {restoring ? t("恢复中…") : t("恢复到此刻")}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </>
      )}

      {confirmPublicOpen && (
        <>
          <div
            className="modal-backdrop fade show"
            onClick={() => setConfirmPublicOpen(false)}
          />
          <div
            className="modal fade show d-block"
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label={t("确认公开")}
          >
            <div className="modal-dialog">
              <div className="modal-content rounded-0">
                <div className="modal-header">
                  <h5 className="modal-title">{t("确认公开")}</h5>
                  <button
                    type="button"
                    className="btn-close rounded-0"
                    aria-label={t("关闭")}
                    onClick={() => setConfirmPublicOpen(false)}
                  />
                </div>
                <div className="modal-body">
                  {t("设为公开后，任何人都能看到这篇文章。确定公开吗？")}
                </div>
                <div className="modal-footer">
                  <button
                    type="button"
                    className="btn btn-outline-light btn-plain rounded-0"
                    onClick={() => setConfirmPublicOpen(false)}
                  >
                    {t("取消")}
                  </button>
                  <button
                    type="button"
                    className="btn btn-outline-light btn-plain rounded-0"
                    onClick={() => {
                      setConfirmPublicOpen(false);
                      void doSave();
                    }}
                  >
                    {t("确认公开")}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </>
      )}

      {tagManagerOpen && (
        <>
          <div
            className="modal-backdrop fade show"
            onClick={() => setTagManagerOpen(false)}
          />
          <div
            className="modal fade show d-block"
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label={t("管理标签")}
          >
            <div className="modal-dialog modal-dialog-scrollable">
              <div className="modal-content rounded-0">
                <div className="modal-header">
                  <h5 className="modal-title">{t("管理标签")}</h5>
                  <button
                    type="button"
                    className="btn-close rounded-0"
                    aria-label={t("关闭")}
                    onClick={() => setTagManagerOpen(false)}
                  />
                </div>
                <div className="modal-body">
                  <p className="form-text mb-3">
                    {t("勾选要改的标签，填一个新名字即可重命名；勾选多个会合并成一个。")}
                  </p>
                  {tagOptions.length === 0 ? (
                    <div className="notice">{t("还没有标签")}</div>
                  ) : (
                    <div className="d-flex flex-column gap-1">
                      {tagOptions.map((tag) => (
                        <div className="form-check" key={tag}>
                          <input
                            className="form-check-input"
                            type="checkbox"
                            id={`tag-manage-${tag}`}
                            checked={tagSelected.includes(tag)}
                            onChange={() => toggleTagSelected(tag)}
                          />
                          <label
                            className="form-check-label"
                            htmlFor={`tag-manage-${tag}`}
                          >
                            {tag}
                          </label>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="mt-3">
                    <label className="form-label" htmlFor="tag-target">
                      {t("新标签名")}
                    </label>
                    <input
                      className="form-control rounded-0"
                      id="tag-target"
                      type="text"
                      value={tagTarget}
                      onChange={(e) => setTagTarget(e.target.value)}
                      placeholder={t("填新名字")}
                    />
                  </div>
                </div>
                <div className="modal-footer">
                  <button
                    type="button"
                    className="btn btn-outline-light btn-plain rounded-0"
                    onClick={() => setTagManagerOpen(false)}
                  >
                    {t("取消")}
                  </button>
                  <button
                    type="button"
                    className="btn btn-outline-light btn-plain rounded-0"
                    disabled={tagBusy || tagSelected.length === 0 || !tagTarget.trim()}
                    onClick={handleRenameTags}
                  >
                    {tagBusy ? t("处理中…") : t("保存修改")}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </>
      )}
    </>
  );
}
