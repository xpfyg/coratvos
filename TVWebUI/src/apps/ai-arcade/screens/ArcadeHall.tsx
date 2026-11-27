import React, { useState } from "react";
import { FolderOpen, Gamepad2, Play, Plus, RefreshCw, Sparkles, Trash2, Users } from "lucide-react";
import { FocusGroup, Poster, Shelf, TVButton, type GameManifestItem } from "@cora/sdk";

interface Props {
  games: GameManifestItem[];
  onPlay: (game: GameManifestItem) => void;
  onRefresh: () => void;
  onOpenAdd: () => void;
  onOpenFolder: () => void;
  onDelete: (id: string) => void;
}

export const ArcadeHall: React.FC<Props> = ({
  games,
  onPlay,
  onRefresh,
  onOpenAdd,
  onOpenFolder,
  onDelete
}) => {
  const [spotlight, setSpotlight] = useState<GameManifestItem | null>(null);
  const hero = spotlight ?? games[0] ?? null;

  return (
    <div className="arcade-scroll">
      <header className="arcade-header">
        <div className="arcade-title-block">
          <h1 className="t-title2">AI 游戏工坊</h1>
          <div className="t-caption t-secondary">
            放入本地 JS / HTML5 作品到 Games 目录，或导入在线网页游戏，手机扫码直连 P1–P4 手柄
          </div>
        </div>
        <FocusGroup id="arcade-toolbar" className="arcade-actions">
          <TVButton icon={<Plus size={20} />} onSelect={onOpenAdd}>
            添加网页游戏
          </TVButton>
          <TVButton icon={<FolderOpen size={20} />} onSelect={onOpenFolder}>
            本地目录
          </TVButton>
          <TVButton icon={<RefreshCw size={20} />} onSelect={onRefresh}>
            刷新
          </TVButton>
        </FocusGroup>
      </header>

      {hero && (
        <section className="arcade-hero">
          <div className="arcade-hero-art">
            {hero.cover ? <img src={hero.cover} alt={hero.title} /> : null}
          </div>
          <div className="arcade-hero-info">
            <div className="arcade-meta-row">
              <span className="arcade-pill t-footnote">
                <Sparkles size={16} />
                <span>{hero.genre || "AI 创意游戏"}</span>
              </span>
              <span className="arcade-pill t-footnote">
                <Users size={16} />
                <span>{hero.players || "1P"}</span>
              </span>
              {hero.builtin && (
                <span className="arcade-pill t-footnote">
                  <Gamepad2 size={16} />
                  <span>内置即玩</span>
                </span>
              )}
            </div>
            <h2 className="t-title2">{hero.title}</h2>
            <p className="t-callout t-secondary t-clamp2">
              {hero.subtitle || hero.controlsHint || "支持键盘、蓝牙手柄以及手机扫码虚拟手柄同屏畅玩。"}
            </p>
            <FocusGroup id="arcade-hero-actions" className="arcade-hero-btns">
              <TVButton autoFocus size="lg" icon={<Play size={22} fill="currentColor" />} onSelect={() => onPlay(hero)}>
                立即启动
              </TVButton>
              {!hero.builtin && (
                <TVButton icon={<Trash2 size={20} />} onSelect={() => onDelete(hero.id)}>
                  移除
                </TVButton>
              )}
            </FocusGroup>
          </div>
        </section>
      )}

      <Shelf id="arcade-games-shelf" title={`全部游戏 (${games.length})`}>
        {games.map((g, idx) => (
          <Poster
            key={g.id}
            autoFocus={!hero && idx === 0}
            aspect="landscape"
            image={g.cover}
            title={g.title}
            subtitle={g.subtitle || g.genre}
            badge={g.players || "1P"}
            onFocus={() => setSpotlight(g)}
            onSelect={() => onPlay(g)}
          />
        ))}
      </Shelf>
    </div>
  );
};
