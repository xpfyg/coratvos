import React, { useState } from "react";
import { Plus } from "lucide-react";
import { FocusGroup, Sheet, TVButton } from "@cora/sdk";

interface Props {
  open: boolean;
  onClose: () => void;
  onSubmit: (spec: { title: string; url: string; subtitle: string; players: string }) => Promise<void>;
}

export const AddGameSheet: React.FC<Props> = ({ open, onClose, onSubmit }) => {
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [subtitle, setSubtitle] = useState("");
  const [players, setPlayers] = useState("1-2P");
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    if (!title.trim() || !url.trim() || saving) return;
    setSaving(true);
    try {
      await onSubmit({
        title: title.trim(),
        url: url.trim(),
        subtitle: subtitle.trim() || "自定义网页 JS 游戏",
        players: players.trim() || "1P"
      });
      setTitle("");
      setUrl("");
      setSubtitle("");
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet id="add-game" open={open} onClose={onClose} title="导入 AI 网页游戏" subtitle="支持任意本地服务或在线 HTML5 游戏地址">
      <div className="arcade-form">
        <label className="arcade-input-label">
          <span className="t-caption t-secondary">游戏名称</span>
          <input
            className="arcade-input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="例如：像素赛博跑酷"
          />
        </label>
        <label className="arcade-input-label">
          <span className="t-caption t-secondary">游戏 URL 地址</span>
          <input
            className="arcade-input"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://... 或 http://127.0.0.1:..."
          />
        </label>
        <label className="arcade-input-label">
          <span className="t-caption t-secondary">简介与人数</span>
          <input
            className="arcade-input"
            value={subtitle}
            onChange={(e) => setSubtitle(e.target.value)}
            placeholder="一句话描述玩法（可选）"
          />
        </label>
        <FocusGroup id="add-game-actions" className="arcade-hero-btns">
          <TVButton autoFocus active={players === "1P"} onSelect={() => setPlayers("1P")}>
            单人 1P
          </TVButton>
          <TVButton active={players === "1-2P"} onSelect={() => setPlayers("1-2P")}>
            双人 1-2P
          </TVButton>
          <TVButton active={players === "1-4P"} onSelect={() => setPlayers("1-4P")}>
            派对 1-4P
          </TVButton>
          <TVButton icon={<Plus size={20} />} onSelect={() => void handleSave()}>
            {saving ? "保存中…" : "确认添加"}
          </TVButton>
        </FocusGroup>
      </div>
    </Sheet>
  );
};
