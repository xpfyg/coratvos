import React, { useRef, useState } from "react";
import { FileCode2, Plus, X } from "lucide-react";
import { FocusGroup, Sheet, TVButton, TVTextField, useI18n } from "@cora/sdk";

interface Props {
  open: boolean;
  onClose: () => void;
  onSubmit: (spec: {
    title?: string;
    url?: string;
    htmlContent?: string;
    fileName?: string;
    subtitle?: string;
    players: string;
  }) => Promise<void>;
}

export const AddGameSheet: React.FC<Props> = ({ open, onClose, onSubmit }) => {
  const { t } = useI18n();
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [subtitle, setSubtitle] = useState("");
  const [players, setPlayers] = useState("1-2P");
  const [localFile, setLocalFile] = useState<{ name: string; content: string; sizeBytes: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const content = await file.text();
    setLocalFile({ name: file.name, content, sizeBytes: file.size });
  };

  const handleSave = async () => {
    if (saving) return;
    const hasLocal = Boolean(localFile?.content.trim());
    const trimmedUrl = url.trim();
    if (!hasLocal && !trimmedUrl) return;

    setSaving(true);
    try {
      await onSubmit({
        title: title.trim() || undefined,
        url: hasLocal ? undefined : trimmedUrl,
        htmlContent: hasLocal ? localFile?.content : undefined,
        fileName: hasLocal ? localFile?.name : undefined,
        subtitle: subtitle.trim() || undefined,
        players: players.trim() || "1-2P"
      });
      setTitle("");
      setUrl("");
      setSubtitle("");
      setLocalFile(null);
      onClose();
    } catch {
      /* 错误提示已由外层 toast 展示，保留弹窗以便修正 */
    } finally {
      setSaving(false);
    }
  };

  const sizeLabel = localFile
    ? localFile.sizeBytes >= 1024 * 1024
      ? `${(localFile.sizeBytes / 1024 / 1024).toFixed(2)} MB`
      : `${Math.max(1, Math.round(localFile.sizeBytes / 1024))} KB`
    : "";

  return (
    <Sheet
      id="add-game"
      open={open}
      onClose={onClose}
      title={t("arcade.addTitle")}
      subtitle={t("arcade.addSub")}
    >
      <div className="arcade-form">
        <input
          ref={fileInputRef}
          type="file"
          accept=".html,.htm,text/html"
          style={{ display: "none" }}
          onChange={(e) => void handleFileChange(e)}
        />
        <FocusGroup id="add-game-fields" className="arcade-form">
          <TVTextField
            label={t("arcade.addNameLabel")}
            value={title}
            onChange={setTitle}
            placeholder={t("arcade.addNameLabel")}
            autoFocus
          />
          <TVTextField
            label={t("arcade.addUrlLabel")}
            value={url}
            onChange={(val) => {
              setUrl(val);
              if (val.trim() && localFile) setLocalFile(null);
            }}
            placeholder="https://raw.githubusercontent.com/.../index.html"
          />
          <TVTextField
            label={t("arcade.addGenreLabel")}
            value={subtitle}
            onChange={setSubtitle}
            placeholder={t("arcade.addGenreLabel")}
            onSubmit={() => void handleSave()}
          />
        </FocusGroup>
        <FocusGroup id="add-game-file-row" className="arcade-hero-btns">
          <TVButton
            icon={<FileCode2 size="1em" />}
            aiLabel="HTML File"
            onSelect={() => fileInputRef.current?.click()}
          >
            {localFile ? `${localFile.name} (${sizeLabel})` : "HTML (.html)"}
          </TVButton>
          {localFile && (
            <TVButton
              icon={<X size="1em" />}
              aiLabel={t("common.remove")}
              onSelect={() => setLocalFile(null)}
            >
              {t("common.remove")}
            </TVButton>
          )}
        </FocusGroup>
        <FocusGroup id="add-game-actions" className="arcade-hero-btns">
          <TVButton active={players === "1P"} aiLabel="1P" onSelect={() => setPlayers("1P")}>
            1P
          </TVButton>
          <TVButton active={players === "1-2P"} aiLabel="1-2P" onSelect={() => setPlayers("1-2P")}>
            1-2P
          </TVButton>
          <TVButton active={players === "1-4P"} aiLabel="1-4P" onSelect={() => setPlayers("1-4P")}>
            1-4P
          </TVButton>
          <TVButton icon={<Plus size="1em" />} aiLabel={t("arcade.addSubmit")} onSelect={() => void handleSave()}>
            {saving ? t("arcade.addImporting") : t("arcade.addSubmit")}
          </TVButton>
        </FocusGroup>
      </div>
    </Sheet>
  );
};
