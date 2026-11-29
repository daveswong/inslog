"use client";

// 数据备份：点按钮给通知邮箱发一封带一次性下载链接的邮件。
// 只有配了通知邮箱才能用（mailReady 为 false 时按钮禁用）。
import { useState } from "react";
import { useT } from "@/components/i18n-provider";

export default function BackupPanel({ mailReady }: { mailReady: boolean }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  const request = async () => {
    setBusy(true);
    setStatus("");
    setError("");
    try {
      const res = await fetch("/api/backup/request", { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? t("申请失败"));
      setStatus(t("备份链接已发到通知邮箱：30 分钟内有效，只能用一次。请到邮箱打开链接下载。"));
    } catch (e) {
      setError(e instanceof Error ? e.message : t("申请失败"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="backup-panel">
      <p className="notice">
        {t("点按钮后，系统会往通知邮箱发一封邮件；从邮件里的链接打开，才能下载站点数据。")}
      </p>
      <button
        className="btn btn-outline-light btn-plain rounded-0"
        type="button"
        onClick={request}
        disabled={busy || !mailReady}
      >
        {busy ? t("正在发送…") : t("发送备份链接")}
      </button>
      {!mailReady && (
        <p className="notice">
          {t("需要先配置服务端发信，并在站点设置里填好通知邮箱。")}
        </p>
      )}
      {status && <p className="notice">{status}</p>}
      {error && <p className="form-error">{error}</p>}
    </div>
  );
}
