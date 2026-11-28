import React, { useEffect, useState } from "react";
import { Search, X } from "lucide-react";
import { FocusGroup, Poster, PosterGrid, Sheet, TVButton, TVTextField } from "@cora/sdk";
import { searchDoubanSubjects } from "../services/doubanApi";
import { HOT_SEARCH_KEYWORDS, loadSearchHistory, recordSearchKeyword } from "../services/store";
import type { DoubanSubjectCard } from "../types";

interface Props {
  open: boolean;
  initialQuery?: string;
  onClose: () => void;
  onSelectSubject: (item: DoubanSubjectCard) => void;
}

export const SearchSheet: React.FC<Props> = ({ open, initialQuery = "", onClose, onSelectSubject }) => {
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<DoubanSubjectCard[]>([]);
  const [loading, setLoading] = useState(false);
  const [history, setHistory] = useState<string[]>(() => loadSearchHistory());

  useEffect(() => {
    if (open) {
      setHistory(loadSearchHistory());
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
      const list = await searchDoubanSubjects(clean);
      if (!alive) return;
      setResults(list);
      setLoading(false);
      setHistory(recordSearchKeyword(clean));
    }, 320);

    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [open, query]);

  return (
    <Sheet
      id="douban-search"
      open={open}
      size="tall"
      onClose={onClose}
      title="豆瓣搜片"
      subtitle="支持电影、剧集、导演或演员关键词搜索"
    >
      <div className="db-search-sheet">
        <FocusGroup id="db-search-bar" className="db-search-bar-row">
          <TVTextField
            value={query}
            onChange={setQuery}
            placeholder="输入电影、剧集名称或英文片名…"
            icon={<Search size="1.1em" />}
            autoFocus={!initialQuery}
            aiLabel="输入片名搜索豆瓣电影"
            className="db-search-input-flex"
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
                <FocusGroup id="db-search-history" className="db-chip-row">
                  {history.map((kw) => (
                    <TVButton key={`hist-${kw}`} aiLabel={`搜索 ${kw}`} onSelect={() => setQuery(kw)}>
                      {kw}
                    </TVButton>
                  ))}
                </FocusGroup>
              </div>
            )}

            <div style={{ display: "flex", flexDirection: "column", gap: "var(--s-2)" }}>
              <div className="t-caption t-secondary">热门搜索</div>
              <FocusGroup id="db-search-hot" className="db-chip-row">
                {HOT_SEARCH_KEYWORDS.map((kw) => (
                  <TVButton key={`hot-${kw}`} aiLabel={`搜索热门影片 ${kw}`} onSelect={() => setQuery(kw)}>
                    {kw}
                  </TVButton>
                ))}
              </FocusGroup>
            </div>
          </>
        )}

        {loading && (
          <div className="db-inline-state">
            <div className="db-spinner" />
            <div className="t-callout t-secondary">正在豆瓣片库搜索「{query.trim()}」…</div>
          </div>
        )}

        {!loading && query.trim() && results.length === 0 && (
          <div className="db-inline-state">
            <div className="t-title3">没有找到相关影片</div>
            <div className="t-callout t-secondary">换个片名或英文原名试试看</div>
          </div>
        )}

        {!loading && results.length > 0 && (
          <PosterGrid id="db-search-results" columns={6} className="db-search-grid-pad">
            {results.map((item, idx) => (
              <Poster
                key={`sr-${item.id}`}
                autoFocus={idx === 0 && !!initialQuery}
                aspect="poster"
                image={item.posterUrl}
                title={item.title}
                subtitle={[item.year, item.genres.slice(0, 2).join(" / ")].filter(Boolean).join(" · ") || item.subtitle}
                badge={item.rating > 0 ? `★ ${item.rating.toFixed(1)}` : undefined}
                onSelect={() => {
                  onClose();
                  onSelectSubject(item);
                }}
              />
            ))}
          </PosterGrid>
        )}
      </div>
    </Sheet>
  );
};
