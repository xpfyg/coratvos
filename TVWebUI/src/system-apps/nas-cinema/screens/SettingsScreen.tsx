import React, { useEffect, useRef, useState } from "react";
import {
  ArrowDownUp,
  Clock,
  Edit3,
  Film,
  FolderOpen,
  FolderTree,
  Globe,
  HardDrive,
  KeyRound,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Subtitles,
  Trash2
} from "lucide-react";
import {
  FocusGroup,
  NativeBridge,
  TVButton,
  TVCycleRow,
  TVListRow,
  TVScrollView,
  TVSection,
  TVTextField,
  TVToggleRow,
  type ExternalDriveInfo
} from "@cora/sdk";
import { useNasI18n } from "../i18n";
import { DEFAULT_TMDB_BASE_URL } from "../services/tmdbScraper";
import type {
  NASMetadataLang,
  NASSettings,
  NASSortBy,
  NASSortOrder,
  WebDAVServerConfig
} from "../types";
import { FolderPickerSheet } from "./FolderPickerSheet";

interface SettingsScreenProps {
  servers: WebDAVServerConfig[];
  tmdbKey: string;
  settings: NASSettings;
  isScanning: boolean;
  scanProgress: string;
  scrollTopSignal: number;
  onScrollTopChange: (scrollTop: number) => void;
  onAddWebdav: () => void;
  onEditServer: (server: WebDAVServerConfig) => void;
  onAddDrive: (drive: ExternalDriveInfo) => void;
  onUpdateServerPaths: (serverId: string, selectedPaths: string[]) => void;
  onScanServer: (serverId: string) => void;
  onRemoveServer: (serverId: string) => void;
  onScanAll: () => void;
  onClearAndRescrape: () => void;
  onUpdateTmdbKey: (key: string) => void;
  onUpdateSettings: (patch: Partial<NASSettings>) => void;
}

function isLocalPath(url: string): boolean {
  return url.startsWith("/") || url.startsWith("file://");
}

const LANG_OPTIONS: ReadonlyArray<{ value: NASMetadataLang; label: string }> = [
  { value: "auto", label: "跟随系统" },
  { value: "zh-CN", label: "简体中文 (zh-CN)" },
  { value: "zh-TW", label: "繁體中文 (zh-TW)" },
  { value: "en-US", label: "English (en-US)" },
  { value: "ja-JP", label: "日本語 (ja-JP)" }
];

const SUB_SCALE_OPTIONS = [
  { value: 0.85, label: "小 (85%)" },
  { value: 1, label: "标准 (100%)" },
  { value: 1.15, label: "大 (115%)" },
  { value: 1.3, label: "特大 (130%)" }
];

const SUB_DELAY_OPTIONS = [
  { value: -1, label: "-1.0s" },
  { value: -0.5, label: "-0.5s" },
  { value: 0, label: "0.0s" },
  { value: 0.5, label: "+0.5s" },
  { value: 1, label: "+1.0s" }
];

export const SettingsScreen: React.FC<SettingsScreenProps> = ({
  servers,
  tmdbKey,
  settings,
  isScanning,
  scanProgress,
  scrollTopSignal,
  onScrollTopChange,
  onAddWebdav,
  onEditServer,
  onAddDrive,
  onUpdateServerPaths,
  onScanServer,
  onRemoveServer,
  onScanAll,
  onClearAndRescrape,
  onUpdateTmdbKey,
  onUpdateSettings
}) => {
  const { ta } = useNasI18n();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [drives, setDrives] = useState<ExternalDriveInfo[]>([]);
  const [pickerServer, setPickerServer] = useState<WebDAVServerConfig | null>(null);

  useEffect(() => {
    if (scrollTopSignal > 0 && scrollRef.current) {
      scrollRef.current.scrollTo({ top: 0, behavior: "smooth" });
    }
  }, [scrollTopSignal]);

  useEffect(() => {
    void NativeBridge.system.listDrives().then(setDrives).catch(() => {});
  }, []);

  const sortByOptions: ReadonlyArray<{ value: NASSortBy; label: string }> = [
    { value: "recent", label: ta("settings.sortRecent", "最近添加") },
    { value: "rating", label: ta("settings.sortRating", "评分") },
    { value: "year", label: ta("settings.sortYear", "年份") },
    { value: "title", label: ta("settings.sortTitle", "标题") }
  ];

  const sortOrderOptions: ReadonlyArray<{ value: NASSortOrder; label: string }> = [
    { value: "desc", label: ta("settings.orderDesc", "降序") },
    { value: "asc", label: ta("settings.orderAsc", "升序") }
  ];

  return (
    <div className="nas-library">
      <TVScrollView
        ref={scrollRef}
        maskTop
        className="nas-page-scroll"
        onScroll={(e) => onScrollTopChange(e.currentTarget.scrollTop)}
      >
        <div className="nas-settings-container">
          <h1 className="t-title2">{ta("nav.settings", "设置")}</h1>

          {/* ① 媒体源管理 */}
          <TVSection title={ta("settings.groupSources", "媒体源管理")}>
            {servers.length > 0 && (
              <FocusGroup id="nas-settings-servers" className="nas-settings-server-list">
                {servers.map((srv) => {
                  const pathText =
                    srv.selectedPaths && srv.selectedPaths.length > 0
                      ? srv.selectedPaths.join("、")
                      : "全部目录";
                  return (
                    <div key={srv.id} className="nas-server-row">
                      <div className="nas-server-info">
                        <div className="t-callout">{srv.name}</div>
                        <div className="t-footnote t-tertiary t-ellipsis">
                          {srv.baseURL} · {pathText}
                          {srv.scanSubdirs === false ? " · 仅当前层" : ""}
                        </div>
                      </div>
                      <div className="nas-server-actions">
                        {!isLocalPath(srv.baseURL) && (
                          <>
                            <TVButton icon={<Edit3 size="1em" />} onSelect={() => onEditServer(srv)}>
                              {ta("settings.edit", "编辑")}
                            </TVButton>
                            <TVButton icon={<FolderTree size="1em" />} onSelect={() => setPickerServer(srv)}>
                              {ta("settings.pickDirs", "选目录")}
                            </TVButton>
                          </>
                        )}
                        <TVButton icon={<RefreshCw size="1em" />} onSelect={() => onScanServer(srv.id)}>
                          {ta("settings.scanNow", "扫描")}
                        </TVButton>
                        <TVButton icon={<Trash2 size="1em" />} onSelect={() => onRemoveServer(srv.id)}>
                          {ta("settings.remove", "移除")}
                        </TVButton>
                      </div>
                    </div>
                  );
                })}
              </FocusGroup>
            )}

            <FocusGroup id="nas-settings-sources">
              <TVListRow
                autoFocus
                icon={<Plus size="1em" />}
                title={ta("settings.addWebdav", "添加 WebDAV 媒体源")}
                chevron
                onSelect={onAddWebdav}
              />
              <TVListRow
                icon={<FolderOpen size="1em" />}
                title={ta("settings.addLocal", "添加本机文件夹")}
                chevron
                onSelect={() => NativeBridge.pickLocalFolder()}
              />
              {drives
                .filter((d) => !servers.some((s) => s.baseURL === d.path))
                .map((d) => (
                  <TVListRow
                    key={d.id}
                    icon={<HardDrive size="1em" />}
                    title={`添加外接盘：${d.name}`}
                    subtitle={d.path}
                    onSelect={() => onAddDrive(d)}
                  />
                ))}
              <TVToggleRow
                icon={<Clock size="1em" />}
                title={ta("settings.autoScan", "打开应用自动静默增量扫描")}
                subtitle={ta("settings.autoScanSub", "启动 NAS 影院后后台检查目录变化")}
                checked={settings.autoScanOnLaunch}
                onToggle={() => onUpdateSettings({ autoScanOnLaunch: !settings.autoScanOnLaunch })}
              />
              <TVListRow
                icon={<RefreshCw size="1em" />}
                title={ta("settings.scanAll", "立即增量扫描全部片源")}
                value={isScanning ? scanProgress || "扫描中…" : undefined}
                onSelect={onScanAll}
              />
            </FocusGroup>
          </TVSection>

          {/* ② 刮削设置 */}
          <TVSection title={ta("settings.groupScrape", "刮削设置")}>
            <FocusGroup id="nas-settings-scrape">
              <TVToggleRow
                icon={<Sparkles size="1em" />}
                title={ta("settings.preferNfo", "本地 NFO 与本地图片优先")}
                subtitle={ta("settings.preferNfoSub", "优先读取同目录 .nfo、poster、fanart 与 clearlogo")}
                checked={settings.preferLocalNfo}
                onToggle={() => onUpdateSettings({ preferLocalNfo: !settings.preferLocalNfo })}
              />
              <TVCycleRow
                icon={<Globe size="1em" />}
                title={ta("settings.metaLang", "元数据语言")}
                options={LANG_OPTIONS}
                value={settings.metadataLanguage}
                onChange={(metadataLanguage) => onUpdateSettings({ metadataLanguage })}
              />
              <TVTextField
                layout="inline"
                icon={<KeyRound size="1em" />}
                label={ta("settings.tmdbKey", "TMDB API Key")}
                value={tmdbKey}
                onChange={onUpdateTmdbKey}
                placeholder="TMDB v3 API Key"
              />
              <TVTextField
                layout="inline"
                icon={<Globe size="1em" />}
                label={ta("settings.tmdbMirror", "TMDB 接口镜像 / 代理")}
                value={settings.tmdbBaseURL}
                onChange={(tmdbBaseURL) => onUpdateSettings({ tmdbBaseURL })}
                placeholder={DEFAULT_TMDB_BASE_URL}
              />
              <div className="nas-mirror-presets">
                <TVButton
                  active={settings.tmdbBaseURL === DEFAULT_TMDB_BASE_URL}
                  onSelect={() => onUpdateSettings({ tmdbBaseURL: DEFAULT_TMDB_BASE_URL })}
                >
                  {ta("settings.tmdbMirrorReset", "恢复官方地址")}
                </TVButton>
                <TVButton
                  onSelect={() => onUpdateSettings({ tmdbBaseURL: "https://tmdb.2333333.xyz/3" })}
                >
                  {ta("settings.tmdbMirrorPreset", "使用镜像模板")}
                </TVButton>
              </div>
              <TVListRow
                tone="destructive"
                icon={<RotateCcw size="1em" />}
                title={ta("settings.rescrapeAll", "清空缓存并全量重刮")}
                subtitle={ta("settings.rescrapeAllSub", "清除本地刮削与目录快照缓存后重新识别")}
                onSelect={onClearAndRescrape}
              />
            </FocusGroup>
          </TVSection>

          {/* ③ 播放与字幕 */}
          <TVSection title={ta("settings.groupPlayback", "播放与字幕")}>
            <FocusGroup id="nas-settings-playback">
              <TVToggleRow
                icon={<Film size="1em" />}
                title={ta("settings.autoPlayNext", "剧集自动连播下一集")}
                subtitle={ta("settings.autoPlayNextSub", "片尾倒计时结束或播放完成自动衔接下一集")}
                checked={settings.autoPlayNextEpisode}
                onToggle={() =>
                  onUpdateSettings({ autoPlayNextEpisode: !settings.autoPlayNextEpisode })
                }
              />
              <TVToggleRow
                icon={<Subtitles size="1em" />}
                title={ta("settings.preferExtSub", "外挂字幕优先")}
                subtitle={ta("settings.preferExtSubSub", "开播时自动挂载同目录外挂字幕文件")}
                checked={settings.preferExternalSubtitles}
                onToggle={() =>
                  onUpdateSettings({ preferExternalSubtitles: !settings.preferExternalSubtitles })
                }
              />
              <TVCycleRow
                icon={<Subtitles size="1em" />}
                title={ta("settings.subScale", "字幕字体大小")}
                options={SUB_SCALE_OPTIONS}
                value={settings.subtitleScale}
                match={(a, b) => Math.abs(a - b) < 0.05}
                onChange={(subtitleScale) => onUpdateSettings({ subtitleScale })}
              />
              <TVCycleRow
                icon={<Clock size="1em" />}
                title={ta("settings.subDelay", "默认字幕偏移")}
                options={SUB_DELAY_OPTIONS}
                value={settings.subtitleDelayDefaultSec}
                match={(a, b) => Math.abs(a - b) < 0.05}
                onChange={(subtitleDelayDefaultSec) =>
                  onUpdateSettings({ subtitleDelayDefaultSec })
                }
              />
              <TVTextField
                layout="inline"
                icon={<KeyRound size="1em" />}
                label={ta("settings.openSubKey", "OpenSubtitles API Key")}
                value={settings.openSubtitlesKey}
                onChange={(openSubtitlesKey) => onUpdateSettings({ openSubtitlesKey })}
                placeholder="可选（不填则使用系统 .env 配置）"
              />
            </FocusGroup>
          </TVSection>

          {/* ④ 浏览排序 */}
          <TVSection title={ta("settings.groupSort", "浏览排序")}>
            <FocusGroup id="nas-settings-sort">
              <TVCycleRow
                icon={<ArrowDownUp size="1em" />}
                title={ta("settings.sortBy", "默认排序方式")}
                options={sortByOptions}
                value={settings.sortBy}
                onChange={(sortBy) => onUpdateSettings({ sortBy })}
              />
              <TVCycleRow
                icon={<ArrowDownUp size="1em" />}
                title={ta("settings.sortOrder", "排序方向")}
                options={sortOrderOptions}
                value={settings.sortOrder}
                onChange={(sortOrder) => onUpdateSettings({ sortOrder })}
              />
            </FocusGroup>
          </TVSection>
        </div>

        <div className="nas-rows-tail" />
      </TVScrollView>

      <FolderPickerSheet
        open={Boolean(pickerServer)}
        server={pickerServer}
        initialSelectedPaths={pickerServer?.selectedPaths || []}
        onClose={() => setPickerServer(null)}
        onConfirm={(paths) => {
          if (pickerServer) onUpdateServerPaths(pickerServer.id, paths);
        }}
      />
    </div>
  );
};
