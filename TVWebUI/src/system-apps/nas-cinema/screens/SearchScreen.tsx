import React, { useEffect, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";
import { FocusGroup, PosterGrid, TVButton, TVScrollView, TVTextField } from "@cora/sdk";
import { NasPoster } from "../components/NasPoster";
import { useNasI18n } from "../i18n";
import { progressOf } from "../store";
import type { NASMediaItem, WebDAVServerConfig } from "../types";

interface SearchScreenProps {
  items: NASMediaItem[];
  servers: WebDAVServerConfig[];
  scrollTopSignal: number;
  onScrollTopChange: (scrollTop: number) => void;
  onOpenDetail: (item: NASMediaItem) => void;
}

type KindFilter = "all" | "movie" | "tvSeries" | "other";

export const SearchScreen: React.FC<SearchScreenProps> = ({
  items,
  servers,
  scrollTopSignal,
  onScrollTopChange,
  onOpenDetail
}) => {
  const { ta } = useNasI18n();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<KindFilter>("all");

  useEffect(() => {
    if (scrollTopSignal > 0 && scrollRef.current) {
      scrollRef.current.scrollTo({ top: 0, behavior: "smooth" });
    }
  }, [scrollTopSignal]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((it) => {
      if (kindFilter !== "all" && it.kind !== kindFilter) return false;
      if (!q) return true;
      return (
        it.title.toLowerCase().includes(q) ||
        it.originalTitle.toLowerCase().includes(q) ||
        it.year.includes(q) ||
        it.genres.some((g) => g.toLowerCase().includes(q)) ||
        (it.cast || []).some((c) => c.name.toLowerCase().includes(q)) ||
        it.files.some((f) => f.fileName.toLowerCase().includes(q))
      );
    });
  }, [items, query, kindFilter]);

  return (
    <div className="nas-library">
      <TVScrollView
        ref={scrollRef}
        maskTop
        className="nas-page-scroll"
        onScroll={(e) => onScrollTopChange(e.currentTarget.scrollTop)}
      >
        <div className="nas-search-head">
          <FocusGroup id="nas-search-input-group" className="nas-search-input-wrap">
            <TVTextField
              icon={<Search size="1em" />}
              value={query}
              onChange={setQuery}
              placeholder={ta("search.placeholder", "搜索片名、原名、年份、类型或演员…")}
              wide
              autoFocus
            />
          </FocusGroup>

          <div className="nas-search-filters-row">
            <FocusGroup id="nas-search-filters" className="nas-folder-chips">
              {(
                [
                  ["all", ta("search.all", "全部")],
                  ["movie", ta("search.movies", "电影")],
                  ["tvSeries", ta("search.series", "剧集")],
                  ["other", ta("search.other", "其他")]
                ] as const
              ).map(([k, label]) => (
                <TVButton
                  key={k}
                  active={kindFilter === k}
                  onSelect={() => setKindFilter(k)}
                >
                  {label}
                </TVButton>
              ))}
            </FocusGroup>
            <span className="t-footnote t-secondary">
              {ta("search.count", "共 {count} 条结果", { count: filtered.length })}
            </span>
          </div>
        </div>

        {filtered.length === 0 ? (
          <div className="nas-empty-sub">
            <div className="t-headline">{ta("search.empty", "没有找到匹配的影片")}</div>
          </div>
        ) : (
          <PosterGrid id="nas-search-grid" columns={6} className="nas-grid-pad">
            {filtered.map((it) => (
              <NasPoster
                key={it.id}
                aspect="poster"
                image={it.posterURL}
                fallbackImage={it.fallbackPosterURL}
                servers={servers}
                serverId={it.files[0]?.serverID}
                title={it.title}
                subtitle={[it.year, it.resolutionBadge].filter(Boolean).join(" · ")}
                badge={it.rating > 0 ? `★ ${it.rating.toFixed(1)}` : undefined}
                progress={progressOf(it)}
                onSelect={() => onOpenDetail(it)}
              />
            ))}
          </PosterGrid>
        )}

        <div className="nas-rows-tail" />
      </TVScrollView>
    </div>
  );
};
