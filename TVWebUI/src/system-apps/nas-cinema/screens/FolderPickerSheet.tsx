import React, { useCallback, useEffect, useRef, useState } from "react";
import { Check, ChevronRight, CornerLeftUp, Folder, FolderCheck, Plus, RefreshCw, X } from "lucide-react";
import { FocusGroup, Sheet, TVButton, TVCard, TVScrollView } from "@cora/sdk";
import { dedupeSelectedPaths, listWebDAVSubfolders, normalizeRelativePath } from "../services/webdavClient";
import type { WebDAVFolderNode, WebDAVServerConfig } from "../types";

interface Props {
  open: boolean;
  server: WebDAVServerConfig | null;
  initialSelectedPaths: string[];
  onClose: () => void;
  onConfirm: (paths: string[]) => void;
}

export const FolderPickerSheet: React.FC<Props> = ({
  open,
  server,
  initialSelectedPaths,
  onClose,
  onConfirm
}) => (
  <Sheet
    id="nas-folder-picker"
    open={open && !!server}
    onClose={onClose}
    size="tall"
    title="选择刮削目录"
    subtitle={server ? `${server.name || "WebDAV"} · 仅扫描勾选的子目录` : undefined}
  >
    {open && server && (
      <FolderPickerBody
        server={server}
        initialSelectedPaths={initialSelectedPaths}
        onClose={onClose}
        onConfirm={onConfirm}
      />
    )}
  </Sheet>
);

const FolderPickerBody: React.FC<{
  server: WebDAVServerConfig;
  initialSelectedPaths: string[];
  onClose: () => void;
  onConfirm: (paths: string[]) => void;
}> = ({ server, initialSelectedPaths, onClose, onConfirm }) => {
  const [currentPath, setCurrentPath] = useState("/");
  const [folders, setFolders] = useState<WebDAVFolderNode[]>([]);
  const [videoCount, setVideoCount] = useState(0);
  const [selected, setSelected] = useState<string[]>(() => dedupeSelectedPaths(initialSelectedPaths));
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

  const loadDir = useCallback(
    async (relPath: string) => {
      const target = normalizeRelativePath(relPath);
      const seq = ++reqSeqRef.current;
      setLoading(true);
      setError(null);
      try {
        const res = await listWebDAVSubfolders(server, target);
        if (!mountedRef.current || seq !== reqSeqRef.current) return;
        setCurrentPath(res.currentPath);
        setFolders(res.folders);
        setVideoCount(res.videoCountInCurrent);
      } catch (err) {
        if (!mountedRef.current || seq !== reqSeqRef.current) return;
        setError((err as Error).message || "目录读取失败");
      } finally {
        if (mountedRef.current && seq === reqSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [server]
  );

  useEffect(() => {
    void loadDir("/");
  }, [loadDir]);

  const togglePath = useCallback((relPath: string) => {
    const norm = normalizeRelativePath(relPath);
    if (norm === "/") {
      setSelected([]);
      return;
    }
    setSelected((prev) => {
      if (prev.includes(norm)) {
        return prev.filter((p) => p !== norm);
      }
      return dedupeSelectedPaths([...prev, norm]);
    });
  }, []);

  const isCoveredBySelected = useCallback(
    (relPath: string) => {
      const norm = normalizeRelativePath(relPath);
      return selected.some((s) => norm === s || norm.startsWith(`${s}/`));
    },
    [selected]
  );

  const goUp = useCallback(() => {
    if (currentPath === "/") return;
    const parts = currentPath.split("/").filter(Boolean);
    parts.pop();
    const parent = parts.length > 0 ? `/${parts.join("/")}` : "/";
    void loadDir(parent);
  }, [currentPath, loadDir]);

  const isCurrentSelected = currentPath !== "/" && selected.includes(currentPath);

  return (
    <div className="nas-folder-picker">
      <div className="nas-folder-bar">
        <div className="nas-folder-crumb">
          <span className="t-callout">{currentPath}</span>
          {videoCount > 0 && <span className="t-footnote t-tertiary">含 {videoCount} 个直属视频</span>}
        </div>
        <FocusGroup id="folder-picker-nav" className="nas-folder-nav-btns">
          <TVButton icon={<CornerLeftUp />} disabled={currentPath === "/"} onSelect={goUp}>
            上级目录
          </TVButton>
          {currentPath !== "/" && (
            <TVButton
              icon={isCurrentSelected ? <FolderCheck /> : <Plus />}
              active={isCurrentSelected}
              onSelect={() => togglePath(currentPath)}
            >
              {isCurrentSelected ? "取消当前" : "选中当前"}
            </TVButton>
          )}
        </FocusGroup>
      </div>

      <div className="nas-folder-selected-wrap">
        {selected.length === 0 ? (
          <div className="t-footnote t-tertiary">当前未限定子目录（将扫描根目录下的全部目录）</div>
        ) : (
          <FocusGroup id="folder-picker-chips" className="nas-folder-chips">
            {selected.map((p) => (
              <TVButton key={p} active icon={<X />} onSelect={() => togglePath(p)}>
                {p}
              </TVButton>
            ))}
          </FocusGroup>
        )}
      </div>

      <TVScrollView className="nas-folder-scroll">
        {loading ? (
          <div className="nas-folder-state">
            <div className="nas-spinner is-small" />
            <span className="t-caption t-secondary">正在读取 WebDAV 目录…</span>
          </div>
        ) : error ? (
          <div className="nas-folder-state">
            <span className="t-caption nas-form-msg is-err">{error}</span>
            <FocusGroup id="folder-picker-retry">
              <TVButton autoFocus icon={<RefreshCw />} aiLabel="重试读取目录" onSelect={() => void loadDir(currentPath)}>
                重试
              </TVButton>
            </FocusGroup>
          </div>
        ) : folders.length === 0 ? (
          <div className="nas-folder-state">
            <span className="t-caption t-tertiary">此目录下没有子目录</span>
          </div>
        ) : (
          <FocusGroup id="folder-picker-list" className="nas-folder-list">
            {folders.map((f, idx) => {
              const checked = selected.includes(f.relativePath);
              const covered = isCoveredBySelected(f.relativePath);
              return (
                <div key={f.relativePath} className="nas-folder-row">
                  <TVCard
                    variant="surface"
                    padding="none"
                    autoFocus={idx === 0}
                    className="nas-folder-enter nas-folder-enter-inner"
                    aiLabel={`打开目录 ${f.name}`}
                    onSelect={() => void loadDir(f.relativePath)}
                  >
                    <span className="nas-folder-icon">
                      {covered ? <FolderCheck /> : <Folder />}
                    </span>
                    <span className="nas-folder-name t-callout t-ellipsis">{f.name}</span>
                    <ChevronRight className="nas-folder-chevron" />
                  </TVCard>
                  <TVButton
                    active={checked || covered}
                    icon={checked || covered ? <Check /> : <Plus />}
                    aiLabel={checked ? `取消选择 ${f.name}` : `选择目录 ${f.name}`}
                    onSelect={() => togglePath(f.relativePath)}
                  >
                    {checked ? "已选" : covered ? "已包含" : "选择"}
                  </TVButton>
                </div>
              );
            })}
          </FocusGroup>
        )}
      </TVScrollView>

      <FocusGroup id="folder-picker-actions" className="nas-form-actions">
        <TVButton disabled={selected.length === 0} onSelect={() => setSelected([])}>
          清空为全盘
        </TVButton>
        <span style={{ flex: 1 }} />
        <TVButton onSelect={onClose}>取消</TVButton>
        <TVButton
          size="lg"
          icon={<Check />}
          onSelect={() => {
            onConfirm(dedupeSelectedPaths(selected));
            onClose();
          }}
        >
          确认目录（{selected.length === 0 ? "全部" : `${selected.length} 个`}）
        </TVButton>
      </FocusGroup>
    </div>
  );
};
