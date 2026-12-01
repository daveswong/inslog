"use client";

// 文章 Markdown 导出：登录后点按钮直接下载公开文章的 md 压缩包。
import { useState } from "react";
import { useT } from "@/components/i18n-provider";

export default function ExportPanel() {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const download = async () => {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/export/markdown", { method: "POST" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? t("导出失败，请稍后再试"));
      }
      const blob = await res.blob();
      const disposition = res.headers.get("content-disposition") ?? "";
      const match = disposition.match(/filename="([^"]+)"/);
      const name = match?.[1] ?? "inslog-markdown.zip";
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("导出失败，请稍后再试"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="export-panel">
      <button
        className="btn btn-outline-light btn-plain rounded-0"
        type="button"
        onClick={download}
        disabled={busy}
      >
        {busy ? t("正在导出…") : t("下载 Markdown")}
      </button>
      {error && <p className="form-error">{error}</p>}
    </div>
  );
}
