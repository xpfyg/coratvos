import React, { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight, CornerLeftUp, Film, Folder, Play, RefreshCw, Server, Subtitles } from "lucide-react";
import { FocusGroup, TVButton, TVCard, TVScrollView, useBack } from "@cora/sdk";
import { useNasI18n } from "../i18n";
import { listWebDAVDirectoryEntries } from "../services/webdavClient";
import { formatFileSize } from "../store";
import type {
  NASMediaItem,
  NASVideoFile,
  WebDAVRawBrowseResult,
  WebDAVRawFileEntry,
  WebDAVServerConfig
} from "../types";

interface FilesBrowserProps {
  servers: WebDAVServerConfig[];
  scrollTopSignal: number;
  onScrollTopChange: (scrollTop: number) => void;
  onCanGoUpChange?: (canGoUp: boolean) => void;
  onPlayRawFile: (media: NASMediaItem, file: NASVideoFile) => void;
  onOpenSettings: () => void;
}

export const FilesBrowser: React.FC<FilesBrowserProps> = ({
  servers,
  scrollTopSignal,
  onScrollTopChange,
  onCanGoUpChange,
  onPlayRawFile,
  onOpenSettings
}) => {
  const { ta } = useNasI18n();
  const scrollRef = useRef<HTMLDivElement>(null);

  const [activeServerId, setActiveServerId] = useState<string>(() => servers[0]?.id || "");
  const [currentPath, setCurrentPath] = useState("/");
  const [listing, setListing] = useState<WebDAVRawBrowseResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reqSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      reqSeqRef.current++;
    };
  }, []);

  useEffect(() => {
    if (scrollTopSignal > 0 && scrollRef.current) {
      scrollRef.current.scrollTo({ top: 0, behavior: "smooth" });
    }
  }, [scrollTopSignal]);

  useEffect(() => {
    if (servers.length === 0) {
      reqSeqRef.current++;
      setActiveServerId("");
      setListing(null);
      setLoading(false);
      setError(null);
      return;
    }
    if (!servers.some((s) => s.id === activeServerId)) {
      setActiveServerId(servers[0].id);
      setCurrentPath("/");
    }
  }, [servers, activeServerId]);

  const activeServer = servers.find((s) => s.id === activeServerId) || servers[0];

  const loadDirectory = useCallback(
    async (srv: WebDAVServerConfig | undefined, relPath: string) => {
      if (!srv) return;
      const seq = ++reqSeqRef.current;
      setLoading(true);
      setError(null);
      try {
        const res = await listWebDAVDirectoryEntries(srv, relPath);
        if (!mountedRef.current || seq !== reqSeqRef.current) return;
        setCurrentPath(res.currentPath);
        setListing(res);
      } catch (err) {
        if (!mountedRef.current || seq !== reqSeqRef.current) return;
        setError((err as Error).message || "目录读取失败");
      } finally {
        if (mountedRef.current && seq === reqSeqRef.current) {
          setLoading(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    if (activeServer) {
      void loadDirectory(activeServer, currentPath);
    }
  }, [activeServer, currentPath, loadDirectory]);

  const canGoUp = Boolean(activeServer && currentPath !== "/");

  useEffect(() => {
    onCanGoUpChange?.(canGoUp);
    return () => onCanGoUpChange?.(false);
  }, [canGoUp, onCanGoUpChange]);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    onScrollTopChange(0);
  }, [activeServerId, currentPath, onScrollTopChange]);

  const goUp = useCallback(() => {
    if (currentPath === "/") return;
    const parts = currentPath.split("/").filter(Boolean);
    parts.pop();
    setCurrentPath(parts.length > 0 ? `/${parts.join("/")}` : "/");
  }, [currentPath]);

  useBack(() => {
    goUp();
  }, canGoUp);

  const handlePlayFile = (entry: WebDAVRawFileEntry) => {
    if (!activeServer) return;
    const file: NASVideoFile = {
      id: `raw:${activeServer.id}:${entry.fullURL}`,
      serverID: activeServer.id,
      fileName: entry.name,
      parentFolder: currentPath === "/" ? activeServer.name : currentPath.split("/").filter(Boolean).pop() || "",
      remoteURL: entry.fullURL,
      sizeBytes: entry.sizeBytes,
      subtitleURLs: entry.subtitleURLs
    };
    const media: NASMediaItem = {
      id: file.id,
      kind: "other",
      title: entry.name.replace(/\.[^.]+$/, ""),
      originalTitle: entry.name,
      year: "",
      rating: 0,
      overview: entry.relativePath,
      genres: [],
      badges: entry.badges,
      resolutionBadge: entry.badges[0] || "HD",
      metadataSource: "filename",
      files: [file]
    };
    onPlayRawFile(media, file);
  };

  if (servers.length === 0) {
    return (
      <div className="nas-center">
        <div className="t-title3">{ta("files.noServers", "尚未配置任何媒体源")}</div>
        <FocusGroup id="nas-files-empty-actions">
          <TVButton variant="solid" size="lg" autoFocus onSelect={onOpenSettings}>
            {ta("nav.settings", "设置")}
          </TVButton>
        </FocusGroup>
      </div>
    );
  }

  return (
    <div className="nas-library">
      <TVScrollView
        ref={scrollRef}
        maskTop
        className="nas-page-scroll"
        onScroll={(e) => onScrollTopChange(e.currentTarget.scrollTop)}
      >
        <div className="nas-files-head">
          <div>
            <h1 className="t-title2">{ta("files.title", "文件直览")}</h1>
            <div className="t-caption t-secondary">{ta("files.sub")}</div>
          </div>

          {servers.length > 1 && (
            <FocusGroup id="nas-files-servers" className="nas-folder-chips">
              {servers.map((srv) => (
                <TVButton
                  key={srv.id}
                  icon={<Server size="1em" />}
                  active={srv.id === activeServer?.id}
                  onSelect={() => {
                    setActiveServerId(srv.id);
                    setCurrentPath("/");
                  }}
                >
                  {srv.name}
                </TVButton>
              ))}
            </FocusGroup>
          )}
        </div>

        <div className="nas-files-bar">
          <div className="t-callout t-ellipsis nas-files-crumb">
            {activeServer?.name} · {currentPath}
          </div>
          <FocusGroup id="nas-files-nav" className="nas-folder-nav-btns">
            <TVButton
              icon={<CornerLeftUp size="1em" />}
              disabled={currentPath === "/"}
              onSelect={goUp}
            >
              {ta("files.up", "上级目录")}
            </TVButton>
            <TVButton
              icon={<RefreshCw size="1em" />}
              onSelect={() => void loadDirectory(activeServer, currentPath)}
            >
              {ta("files.refresh", "刷新")}
            </TVButton>
          </FocusGroup>
        </div>

        {loading ? (
          <div className="nas-folder-state">
            <div className="nas-spinner is-small" />
            <span className="t-caption t-secondary">正在读取目录…</span>
          </div>
        ) : error ? (
          <div className="nas-folder-state">
            <span className="t-caption nas-form-msg is-err">{error}</span>
          </div>
        ) : !listing || (listing.folders.length === 0 && listing.files.length === 0) ? (
          <div className="nas-folder-state">
            <span className="t-caption t-tertiary">{ta("files.empty", "此目录下没有文件夹或视频文件")}</span>
          </div>
        ) : (
          <FocusGroup id="nas-files-entries" className="nas-files-list">
            {listing.folders.map((folder, idx) => (
              <TVCard
                key={folder.relativePath}
                variant="surface"
                padding="sm"
                autoFocus={idx === 0}
                aiLabel={folder.name}
                onSelect={() => setCurrentPath(folder.relativePath)}
              >
                <div className="nas-file-row">
                  <Folder size="1.2em" className="nas-file-icon" />
                  <span className="t-callout t-ellipsis nas-file-name">{folder.name}</span>
                  <ChevronRight size="1.1em" className="nas-folder-chevron" />
                </div>
              </TVCard>
            ))}

            {listing.files.map((file, idx) => (
              <TVCard
                key={file.relativePath}
                variant="surface"
                padding="sm"
                autoFocus={listing.folders.length === 0 && idx === 0}
                aiLabel={file.name}
                onSelect={() => handlePlayFile(file)}
              >
                <div className="nas-file-row">
                  <Film size="1.2em" className="nas-file-icon" />
                  <div className="nas-file-main">
                    <div className="t-callout t-ellipsis">{file.name}</div>
                    <div className="t-footnote t-secondary nas-file-meta">
                      {file.badges.map((b) => (
                        <span key={b} className="nas-chip">
                          {b}
                        </span>
                      ))}
                      {file.sizeBytes > 0 && <span>{formatFileSize(file.sizeBytes)}</span>}
                      {file.subtitleURLs.length > 0 && (
                        <span className="nas-sub-badge">
                          <Subtitles size="0.95em" />
                          {ta("files.extSub", "外挂字幕 ({count})", { count: file.subtitleURLs.length })}
                        </span>
                      )}
                    </div>
                  </div>
                  <Play size="1.1em" />
                </div>
              </TVCard>
            ))}
          </FocusGroup>
        )}

        <div className="nas-rows-tail" />
      </TVScrollView>
    </div>
  );
};
