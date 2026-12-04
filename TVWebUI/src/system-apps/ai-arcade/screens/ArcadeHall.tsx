import React, { useState } from "react";
import { FolderOpen, Gamepad2, Play, Plus, RefreshCw, Sparkles, Trash2, Users } from "lucide-react";
import { FocusGroup, Poster, Shelf, TVButton, TVScrollView, useI18n, type GameManifestItem } from "@cora/sdk";

interface Props {
  games: GameManifestItem[];
  canOpenFolder?: boolean;
  onPlay: (game: GameManifestItem) => void;
  onRefresh: () => void;
  onOpenAdd: () => void;
  onOpenFolder: () => void;
  onDelete: (id: string) => void;
}

export const ArcadeHall: React.FC<Props> = ({
  games,
  canOpenFolder = true,
  onPlay,
  onRefresh,
  onOpenAdd,
  onOpenFolder,
  onDelete
}) => {
  const { t } = useI18n();
  const [spotlight, setSpotlight] = useState<GameManifestItem | null>(null);
  const hero = spotlight ?? games[0] ?? null;

  return (
    <TVScrollView className="arcade-scroll">
      <header className="arcade-header">
        <div className="arcade-title-block">
          <h1 className="t-title2">{t("arcade.title")}</h1>
          <div className="t-caption t-secondary">
            {t("arcade.sub")}
          </div>
        </div>
        <FocusGroup id="arcade-toolbar" className="arcade-actions">
          <TVButton icon={<Plus size="1em" />} aiLabel={t("arcade.btnAddWeb")} onSelect={onOpenAdd}>
            {t("arcade.btnAddWeb")}
          </TVButton>
          {canOpenFolder && (
            <TVButton icon={<FolderOpen size="1em" />} aiLabel={t("arcade.btnLocalDir")} onSelect={onOpenFolder}>
              {t("arcade.btnLocalDir")}
            </TVButton>
          )}
          <TVButton icon={<RefreshCw size="1em" />} aiLabel={t("common.refresh")} onSelect={onRefresh}>
            {t("common.refresh")}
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
                <Sparkles size="0.9em" />
                <span>{hero.genre || t("arcade.title")}</span>
              </span>
              <span className="arcade-pill t-footnote">
                <Users size="0.9em" />
                <span>{hero.players || "1P"}</span>
              </span>
              {hero.builtin && (
                <span className="arcade-pill t-footnote">
                  <Gamepad2 size="0.9em" />
                  <span>{t("arcade.builtinTag")}</span>
                </span>
              )}
              {!hero.builtin && hero.localized && (
                <span className="arcade-pill t-footnote">
                  <Gamepad2 size="0.9em" />
                  <span>{t("arcade.sandboxTag")}</span>
                </span>
              )}
            </div>
            <h2 className="t-title2">{hero.title}</h2>
            <p className="t-callout t-secondary t-clamp2">
              {hero.subtitle || hero.controlsHint || t("arcade.defaultDesc")}
            </p>
            <FocusGroup id="arcade-hero-actions" className="arcade-hero-btns">
              <TVButton
                autoFocus
                size="lg"
                icon={<Play size="1em" fill="currentColor" />}
                aiLabel={`${t("arcade.btnPlay")} ${hero.title}`}
                onSelect={() => onPlay(hero)}
              >
                {t("arcade.btnPlay")}
              </TVButton>
              {!hero.builtin && (
                <TVButton icon={<Trash2 size="1em" />} aiLabel={`${t("common.remove")} ${hero.title}`} onSelect={() => onDelete(hero.id)}>
                  {t("common.remove")}
                </TVButton>
              )}
            </FocusGroup>
          </div>
        </section>
      )}

      <Shelf id="arcade-games-shelf" title={t("arcade.allGames", { count: games.length })}>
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
    </TVScrollView>
  );
};
