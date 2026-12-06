import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, Search } from "lucide-react";
import {
  FocusGroup,
  NativeBridge,
  TVButton,
  TVListRow,
  TVPlayerViewController,
  TVTextField,
  isNativeHost,
  useSystem,
  type TVPlayerEpisodeItem,
  type TVPlayerSubtitleOption
} from "@cora/sdk";
import { useNasI18n } from "../i18n";
import {
  downloadOpenSubtitle,
  searchOpenSubtitles,
  type OpenSubtitleSearchItem
} from "../services/openSubtitlesClient";
import {
  fetchAndParseSubtitles,
  findSubtitleAtTime,
  parseSubtitleText,
  type SubtitleCue
} from "../services/subtitleParser";
import { extractMediaBadges } from "../services/tmdbScraper";
import { buildAuthHeader } from "../services/webdavClient";
import {
  buildEpisodeKey,
  computeResumeSeconds,
  episodeLabel,
  resolveArtworkURL
} from "../store";
import type {
  NASMediaItem,
  NASSettings,
  NASVideoFile,
  WatchHistory,
  WebDAVServerConfig
} from "../types";

interface NasPlayerScreenProps {
  media: NASMediaItem;
  file: NASVideoFile;
  servers: WebDAVServerConfig[];
  history: WatchHistory;
  settings: NASSettings;
  startSeconds: number;
  onProgress: (fileId: string, currentTime: number, duration: number, ended?: boolean) => void;
  onPlayFile: (file: NASVideoFile, startSec?: number) => void;
  onExit: () => void;
}

interface MountedOpenSubtitle {
  id: string;
  label: string;
  lang?: string;
  localPath: string;
  content?: string;
}

function fileNameFromURL(url: string): string {
  try {
    const clean = url.split("?")[0];
    const seg = clean.split("/").pop() || url;
    return decodeURIComponent(seg);
  } catch {
    return url;
  }
}

export const NasPlayerScreen: React.FC<NasPlayerScreenProps> = ({
  media,
  file,
  servers,
  history,
  settings,
  startSeconds,
  onProgress,
  onPlayFile,
  onExit
}) => {
  const { toast } = useSystem();
  const { ta } = useNasI18n();
  const nativeHost = isNativeHost();

  const server = useMemo(
    () => servers.find((s) => s.id === file.serverID),
    [servers, file.serverID]
  );
  const authHeader = useMemo(
    () => (server ? buildAuthHeader(server) : undefined),
    [server]
  );

  const [selectedSubId, setSelectedSubId] = useState<string | null>(() =>
    settings.preferExternalSubtitles && file.subtitleURLs.length > 0 ? "ext-0" : null
  );
  const [mountedSubs, setMountedSubs] = useState<MountedOpenSubtitle[]>([]);
  const [fallbackCues, setFallbackCues] = useState<SubtitleCue[]>([]);
  const [currentTimeSec, setCurrentTimeSec] = useState(startSeconds);

  const [subQuery, setSubQuery] = useState(media.originalTitle || media.title);
  const [searchingSubs, setSearchingSubs] = useState(false);
  const [subResults, setSubResults] = useState<OpenSubtitleSearchItem[]>([]);
  const [subStatusMsg, setSubStatusMsg] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<number | null>(null);
  const [subExtraEl, setSubExtraEl] = useState<HTMLDivElement | null>(null);

  const fileIdRef = useRef(file.id);
  const subReqSeqRef = useRef(0);
  const mountedRef = useRef(true);
  if (fileIdRef.current !== file.id) {
    fileIdRef.current = file.id;
    subReqSeqRef.current += 1;
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      subReqSeqRef.current += 1;
    };
  }, []);

  const mountExternalUrl = useCallback(
    (subUrl: string, label: string, targetFileId = fileIdRef.current) => {
      if (nativeHost) {
        NativeBridge.player.addSubtitle({
          url: subUrl,
          title: label,
          headers: authHeader ? { Authorization: authHeader } : undefined
        });
      } else {
        void fetchAndParseSubtitles(subUrl, authHeader).then((c) => {
          if (!mountedRef.current || fileIdRef.current !== targetFileId) return;
          setFallbackCues(c);
        });
      }
    },
    [nativeHost, authHeader]
  );

  // 切集 / 切换影片时重置在线字幕检索与临时挂载状态
  useEffect(() => {
    subReqSeqRef.current += 1;
    setMountedSubs([]);
    setSubResults([]);
    setSubStatusMsg(null);
    setDownloadingId(null);
    setSearchingSubs(false);
  }, [file.id, media.id]);

  useEffect(() => {
    setSubQuery(media.originalTitle || media.title);
  }, [file.id, media.id, media.originalTitle, media.title]);

  useEffect(() => {
    setCurrentTimeSec(startSeconds);
  }, [file.id, startSeconds]);

  // HTML5 回退模式下同步“关闭字幕”选择（兼容真实浏览器 MutationObserver 与 FakeDom click）
  useEffect(() => {
    if (nativeHost || !selectedSubId || !subExtraEl) return;
    const stackEl = subExtraEl.parentElement;
    if (!stackEl || typeof stackEl.querySelectorAll !== "function") return;

    const syncIfOffSelected = () => {
      const rows = stackEl.querySelectorAll(".tv-section .tv-row");
      const offRow = rows[0];
      if (!offRow) return;
      const offChecked = offRow.querySelectorAll(".tv-row-check").length > 0;
      const anyOtherChecked = Array.from(rows)
        .slice(1)
        .some((r) => r.querySelectorAll(".tv-row-check").length > 0);
      if (offChecked && !anyOtherChecked) {
        setSelectedSubId(null);
      }
    };

    const onClick = (ev: Event) => {
      const rows = stackEl.querySelectorAll(".tv-section .tv-row");
      const offRow = rows[0];
      if (!offRow) return;
      let cur = ev.target as HTMLElement | null;
      while (cur && cur !== stackEl) {
        if (cur === offRow) {
          setSelectedSubId(null);
          return;
        }
        cur = cur.parentElement;
      }
    };

    stackEl.addEventListener("click", onClick);
    let timer: number | null = null;
    let observer: MutationObserver | null = null;
    if (typeof MutationObserver !== "undefined") {
      observer = new MutationObserver(() => {
        if (timer !== null) window.clearTimeout(timer);
        timer = window.setTimeout(syncIfOffSelected, 0);
      });
      observer.observe(stackEl, { childList: true, subtree: true });
    }
    return () => {
      stackEl.removeEventListener("click", onClick);
      observer?.disconnect();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [nativeHost, selectedSubId, subExtraEl]);

  // 开播自动挂载同目录外挂字幕
  useEffect(() => {
    setFallbackCues([]);
    const hasExt = settings.preferExternalSubtitles && file.subtitleURLs.length > 0;
    setSelectedSubId(hasExt ? "ext-0" : null);

    if (hasExt) {
      const firstUrl = file.subtitleURLs[0];
      const targetFileId = file.id;
      const timer = window.setTimeout(() => {
        mountExternalUrl(firstUrl, fileNameFromURL(firstUrl), targetFileId);
      }, 250);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [file.id, file.subtitleURLs, settings.preferExternalSubtitles, mountExternalUrl]);

  const runSubtitleSearch = useCallback(
    async (customQuery?: string) => {
      const activeFileId = fileIdRef.current;
      const seq = ++subReqSeqRef.current;
      const rawQ = (customQuery ?? subQuery).trim();
      const hasMediaId = Boolean(media.imdbID?.trim() || (media.tmdbID && media.tmdbID > 0));
      const defaultTitles = new Set(
        [media.originalTitle, media.title].map((s) => (s || "").trim()).filter(Boolean)
      );
      const isUntouchedNonAsciiTitle =
        hasMediaId && defaultTitles.has(rawQ) && /[^\x00-\x7f]/.test(rawQ);
      const effectiveQuery =
        rawQ.length < 3 || isUntouchedNonAsciiTitle ? undefined : rawQ;

      if (!effectiveQuery && !hasMediaId) {
        setSubResults([]);
        setSubStatusMsg(ta("player.openSubQueryTooShort", "请输入至少 3 个字符的片名或关键词"));
        return;
      }

      setSearchingSubs(true);
      setSubStatusMsg(null);
      try {
        const res = await searchOpenSubtitles({
          query: effectiveQuery,
          imdbId: media.imdbID,
          tmdbId: media.tmdbID,
          season: file.seasonNumber,
          episode: file.episodeNumber,
          languages: "zh-cn,zh-tw,en",
          apiKey: settings.openSubtitlesKey || undefined
        });
        if (!mountedRef.current || fileIdRef.current !== activeFileId || subReqSeqRef.current !== seq) {
          return;
        }
        setSearchingSubs(false);
        if (!res.ok) {
          setSubResults([]);
          setSubStatusMsg(
            res.error?.includes("API key")
              ? ta("player.openSubNeedKey", "请先在设置或 .env 配置 OpenSubtitles API Key")
              : res.error || ta("player.openSubEmpty")
          );
          return;
        }
        setSubResults(res.items);
        if (res.items.length === 0) {
          setSubStatusMsg(ta("player.openSubEmpty", "未搜索到匹配的在线字幕"));
        }
      } catch (err) {
        if (!mountedRef.current || fileIdRef.current !== activeFileId || subReqSeqRef.current !== seq) {
          return;
        }
        setSearchingSubs(false);
        setSubResults([]);
        setSubStatusMsg(err instanceof Error ? err.message : ta("player.openSubEmpty", "未搜索到匹配的在线字幕"));
      }
    },
    [subQuery, media.originalTitle, media.title, media.imdbID, media.tmdbID, file.seasonNumber, file.episodeNumber, settings.openSubtitlesKey, ta]
  );

  const handleDownloadAndMount = async (item: OpenSubtitleSearchItem) => {
    const activeFileId = fileIdRef.current;
    const seq = ++subReqSeqRef.current;
    setDownloadingId(item.fileId);
    setSubStatusMsg(null);
    try {
      const dl = await downloadOpenSubtitle({
        fileId: item.fileId,
        fileName: item.fileName,
        apiKey: settings.openSubtitlesKey || undefined
      });
      if (!mountedRef.current || fileIdRef.current !== activeFileId || subReqSeqRef.current !== seq) {
        return;
      }
      setDownloadingId(null);

      if (!dl.ok || !dl.localPath) {
        setSubStatusMsg(dl.error || "字幕下载失败");
        return;
      }

      const subId = `os-${item.fileId}`;
      const label = dl.fileName || item.fileName;
      if (nativeHost) {
        NativeBridge.player.addSubtitle({
          path: dl.localPath,
          title: label,
          lang: item.language
        });
      } else if (dl.content) {
        setFallbackCues(parseSubtitleText(dl.content));
      }

      setMountedSubs((prev) => {
        const filtered = prev.filter((s) => s.id !== subId);
        return [...filtered, { id: subId, label, lang: item.language, localPath: dl.localPath!, content: dl.content }];
      });
      setSelectedSubId(subId);
      const okText = ta("player.openSubMounted", "已挂载字幕：{name}", { name: label });
      setSubStatusMsg(okText);
      toast(okText);
    } catch (err) {
      if (!mountedRef.current || fileIdRef.current !== activeFileId || subReqSeqRef.current !== seq) {
        return;
      }
      setDownloadingId(null);
      setSubStatusMsg(err instanceof Error ? err.message : "字幕下载失败");
    }
  };

  const fileIdx = media.files.findIndex((f) => f.id === file.id);
  const epKey = buildEpisodeKey(file.seasonNumber ?? 1, file.episodeNumber ?? fileIdx + 1);
  const epMeta = media.episodesMeta?.[epKey];
  const epBadge = media.kind === "tvSeries" && media.files.length > 1 ? episodeLabel(file, Math.max(0, fileIdx)) : "";
  const badges = useMemo(
    () => Array.from(new Set([...extractMediaBadges(file.fileName), ...(media.badges || [])])),
    [file.fileName, media.badges]
  );

  const episodesProp: TVPlayerEpisodeItem[] | undefined = useMemo(() => {
    if (media.files.length <= 1) return undefined;
    return media.files.map((f, i) => {
      const fKey = buildEpisodeKey(f.seasonNumber ?? 1, f.episodeNumber ?? i + 1);
      const fMeta = media.episodesMeta?.[fKey];
      const fHist = history[f.id];
      const lbl = media.kind === "tvSeries" ? episodeLabel(f, i) : f.fileName;
      return {
        id: f.id,
        title: fMeta?.title ? `${lbl} · ${fMeta.title}` : lbl,
        subtitle: fMeta?.overview || f.fileName,
        duration: fHist?.dur || (fMeta?.runtimeMin ? fMeta.runtimeMin * 60 : undefined),
        thumbnailUrl: resolveArtworkURL(fMeta?.stillURL || media.backdropURL || media.fallbackBackdropURL),
        active: f.id === file.id,
        progressSeconds: fHist?.pos,
        onSelect: () => onPlayFile(f, computeResumeSeconds(f.id, history))
      };
    });
  }, [media, file.id, history, onPlayFile]);

  const nextEpisodeProp = useMemo(() => {
    if (!settings.autoPlayNextEpisode || fileIdx < 0 || fileIdx + 1 >= media.files.length) {
      return undefined;
    }
    const nextFile = media.files[fileIdx + 1];
    const nextKey = buildEpisodeKey(nextFile.seasonNumber ?? 1, nextFile.episodeNumber ?? fileIdx + 2);
    const nextMeta = media.episodesMeta?.[nextKey];
    const lbl = episodeLabel(nextFile, fileIdx + 1);
    return {
      title: nextMeta?.title ? `${lbl} · ${nextMeta.title}` : lbl,
      subtitle: nextFile.fileName,
      onPlayNext: () => onPlayFile(nextFile, 0)
    };
  }, [settings.autoPlayNextEpisode, fileIdx, media.files, media.episodesMeta, onPlayFile]);

  const subtitleOptions: TVPlayerSubtitleOption[] = useMemo(() => {
    const ext = file.subtitleURLs.map((url, i) => {
      const id = `ext-${i}`;
      const label = fileNameFromURL(url);
      return {
        id,
        label,
        selected: selectedSubId === id,
        onSelect: () => {
          setSelectedSubId(id);
          mountExternalUrl(url, label);
        }
      };
    });
    const online = mountedSubs.map((s) => ({
      id: s.id,
      label: s.label,
      lang: s.lang,
      selected: selectedSubId === s.id,
      onSelect: () => {
        setSelectedSubId(s.id);
        if (nativeHost) {
          NativeBridge.player.addSubtitle({
            path: s.localPath,
            title: s.label,
            lang: s.lang
          });
        } else if (s.content) {
          setFallbackCues(parseSubtitleText(s.content));
        }
      }
    }));
    return [...ext, ...online];
  }, [file.subtitleURLs, mountedSubs, selectedSubId, mountExternalUrl, nativeHost]);

  const activeCueText = useMemo(() => {
    if (nativeHost || fallbackCues.length === 0 || !selectedSubId) return null;
    return findSubtitleAtTime(fallbackCues, currentTimeSec);
  }, [nativeHost, fallbackCues, selectedSubId, currentTimeSec]);

  const subtitlePanelExtra = (
    <div ref={setSubExtraEl} className="nas-sub-search">
      <div className="t-footnote t-secondary">{ta("player.openSubTitle", "在线搜字幕（OpenSubtitles）")}</div>
      <FocusGroup id="nas-opensub-bar" className="nas-match-bar">
        <TVTextField
          value={subQuery}
          onChange={setSubQuery}
          onSubmit={(v) => void runSubtitleSearch(v)}
          placeholder={ta("player.openSubPlaceholder", "输入片名或关键词检索字幕…")}
          wide
        />
        <TVButton
          icon={<Search size="1em" />}
          disabled={searchingSubs}
          onSelect={() => void runSubtitleSearch()}
        >
          {ta("player.openSubSearch", "搜索字幕")}
        </TVButton>
      </FocusGroup>

      {searchingSubs && (
        <div className="nas-sub-status t-footnote t-secondary">
          <span className="nas-spinner is-small" />
          {ta("player.openSubSearching", "正在搜索字幕…")}
        </div>
      )}

      {subStatusMsg && <div className="t-footnote t-secondary">{subStatusMsg}</div>}

      {subResults.length > 0 && (
        <FocusGroup id="nas-opensub-results" className="nas-sub-results">
          {subResults.slice(0, 12).map((item) => (
            <TVListRow
              key={item.fileId}
              icon={<Download size="1em" />}
              title={item.fileName}
              subtitle={[
                item.language?.toUpperCase(),
                item.release,
                item.downloadCount ? `${item.downloadCount} ↓` : ""
              ]
                .filter(Boolean)
                .join(" · ")}
              value={downloadingId === item.fileId ? "下载中…" : item.ratings ? `★ ${item.ratings.toFixed(1)}` : undefined}
              checked={mountedSubs.some((m) => m.id === `os-${item.fileId}`)}
              onSelect={() => void handleDownloadAndMount(item)}
            />
          ))}
        </FocusGroup>
      )}
    </div>
  );

  return (
    <TVPlayerViewController
      src={file.remoteURL}
      authHeader={authHeader}
      preferNativeMpv={true}
      title={media.title}
      subtitle={[epBadge, epMeta?.title || media.year, ...badges].filter(Boolean).join(" · ")}
      description={epMeta?.overview || media.overview}
      metadataBadges={badges}
      posterUrl={resolveArtworkURL(media.posterURL || media.fallbackPosterURL)}
      startSeconds={startSeconds}
      initialSubDelay={settings.subtitleDelayDefaultSec}
      episodes={episodesProp}
      nextEpisode={nextEpisodeProp}
      subtitles={subtitleOptions}
      subtitlePanelExtra={subtitlePanelExtra}
      overlaySlot={
        activeCueText ? (
          <div
            className="nas-player-sub-overlay"
            style={{ ["--sub-scale" as string]: String(settings.subtitleScale) }}
          >
            {activeCueText}
          </div>
        ) : undefined
      }
      onTimeUpdate={(pos, dur) => {
        setCurrentTimeSec(pos);
        onProgress(file.id, pos, dur, false);
      }}
      onEnded={() => {
        onProgress(file.id, 0, 0, true);
        if (!nextEpisodeProp) onExit();
      }}
      onBack={onExit}
    />
  );
};
