import React, { useEffect, useState } from "react";
import { Search, X } from "lucide-react";
import { FocusGroup, Poster, PosterGrid, Sheet, TVButton, TVTextField } from "@cora/sdk";
import { QQ_HOT_SEARCHES, searchQQVideos } from "../services/qqvideoApi";
import { getSearchHistory, recordSearchKeyword } from "../services/store";
import type { QQMediaCard } from "../types";

interface Props {
  open: boolean;
  initialQuery?: string;
  onClose: () => void;
  onSelectCard: (item: QQMediaCard) => void;
}

export const SearchSheet: React.FC<Props> = ({ open, initialQuery = "", onClose, onSelectCard }) => {
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<QQMediaCard[]>([]);
  const [loading, setLoading] = useState(false);
  const [history, setHistory] = useState<string[]>(() => getSearchHistory());

  useEffect(() => {
    if (open) {
      setHistory(getSearchHistory());
      if (initialQuery) {
        setQuery(initialQuery);
      }
    }
  }, [open, initialQuery]);

  useEffect(() => {
    if (!open) return;
    const clean = query.trim();
    if (!clean) {
      setResults([]);
      setLoading(false);
      return;
    }

    let alive = true;
    setLoading(true);
    const timer = window.setTimeout(async () => {
      const list = await searchQQVideos(clean, 0);
      if (!alive) return;
      setResults(list);
      setLoading(false);
      setHistory(recordSearchKeyword(clean));
    }, 300);

    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [open, query]);

  return (
    <Sheet
      id="qqvideo-search"
      open={open}
      size="tall"
      onClose={onClose}
      title="腾讯视频全库搜索"
      subtitle="支持剧集、电影、综艺、动漫及演员关键词检索"
    >
      <div className="qv-search-sheet">
        <FocusGroup id="qv-search-bar" className="qv-search-bar-row">
          <TVTextField
            value={query}
            onChange={setQuery}
            placeholder="输入片名、剧名或演员…"
            icon={<Search size="1.1em" />}
            autoFocus={!initialQuery}
            aiLabel="输入关键词搜索腾讯视频"
            className="qv-search-input-flex"
          />
          {query && (
            <TVButton
              icon={<X size="1em" />}
              aiLabel="清空搜索词"
              onSelect={() => {
                setQuery("");
                setResults([]);
              }}
            >
              清空
            </TVButton>
          )}
        </FocusGroup>

        {!query.trim() && (
          <>
            {history.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: "var(--s-2)" }}>
                <div className="t-caption t-secondary">最近搜索</div>
                <FocusGroup id="qv-search-history" className="qv-chip-row">
                  {history.map((kw) => (
                    <TVButton key={`hist-${kw}`} aiLabel={`搜索 ${kw}`} onSelect={() => setQuery(kw)}>
                      {kw}
                    </TVButton>
                  ))}
                </FocusGroup>
              </div>
            )}

            <div style={{ display: "flex", flexDirection: "column", gap: "var(--s-2)" }}>
              <div className="t-caption t-secondary">全网热搜</div>
              <FocusGroup id="qv-search-hot" className="qv-chip-row">
                {QQ_HOT_SEARCHES.map((kw) => (
                  <TVButton key={kw} aiLabel={`搜索 ${kw}`} onSelect={() => setQuery(kw)}>
                    {kw}
                  </TVButton>
                ))}
              </FocusGroup>
            </div>
          </>
        )}

        {loading && (
          <div className="qv-inline-state">
            <div className="qv-spinner" />
            <div className="t-callout t-secondary">正在腾讯视频片库搜索「{query.trim()}」…</div>
          </div>
        )}

        {!loading && query.trim() && results.length === 0 && (
          <div className="qv-inline-state">
            <div className="t-title3">未找到「{query.trim()}」相关片源</div>
            <div className="t-callout t-secondary">请尝试简短片名或更换关键词</div>
          </div>
        )}

        {!loading && results.length > 0 && (
          <PosterGrid id="qv-search-results" columns={6} className="qv-search-grid-pad">
            {results.map((item, idx) => (
              <Poster
                key={item.cid}
                autoFocus={Boolean(initialQuery) && idx === 0}
                image={item.posterUrl || item.backdropUrl}
                title={item.title}
                subtitle={[item.typeName, item.episodeText || item.year].filter(Boolean).join(" · ")}
                badge={item.badge}
                aspect="poster"
                onSelect={() => {
                  onClose();
                  onSelectCard(item);
                }}
              />
            ))}
          </PosterGrid>
        )}
      </div>
    </Sheet>
  );
};
