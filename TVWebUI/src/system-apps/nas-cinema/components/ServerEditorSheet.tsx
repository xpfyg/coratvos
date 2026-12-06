import React, { useCallback, useEffect, useState } from "react";
import { FolderTree, PlugZap, Radar, RefreshCw, Save, Server } from "lucide-react";
import { FocusGroup, Sheet, TVButton, TVTextField, TVToggleRow } from "@cora/sdk";
import { useNasI18n } from "../i18n";
import {
  dedupeSelectedPaths,
  discoverLanWebDAV,
  testWebDAVConnection
} from "../services/webdavClient";
import { FolderPickerSheet } from "../screens/FolderPickerSheet";
import type { DiscoveredWebDAVService, WebDAVServerConfig } from "../types";

interface ServerEditorSheetProps {
  open: boolean;
  editingServer: WebDAVServerConfig | null;
  onClose: () => void;
  onSave: (server: WebDAVServerConfig) => void;
}

function isLocalPath(url: string): boolean {
  return url.startsWith("/") || url.startsWith("file://");
}

export const ServerEditorSheet: React.FC<ServerEditorSheetProps> = ({
  open,
  editingServer,
  onClose,
  onSave
}) => {
  const { ta } = useNasI18n();
  return (
    <Sheet
      id="nas-server-editor"
      open={open}
      onClose={onClose}
      size="tall"
      title={editingServer ? ta("editor.editTitle", "编辑 WebDAV 媒体源") : ta("editor.addTitle", "添加 WebDAV 媒体源")}
      subtitle={ta("editor.subtitle", "支持局域网自动发现 · 手机遥控器联动输入")}
    >
      {open && (
        <ServerEditorBody
          editingServer={editingServer}
          onClose={onClose}
          onSave={onSave}
        />
      )}
    </Sheet>
  );
};

const ServerEditorBody: React.FC<{
  editingServer: WebDAVServerConfig | null;
  onClose: () => void;
  onSave: (server: WebDAVServerConfig) => void;
}> = ({ editingServer, onClose, onSave }) => {
  const { ta } = useNasI18n();

  const [name, setName] = useState(() => editingServer?.name || "我的 NAS");
  const [baseURL, setBaseURL] = useState(() => editingServer?.baseURL || "");
  const [username, setUsername] = useState(() => editingServer?.username || "");
  const [password, setPassword] = useState(() => editingServer?.password || "");
  const [selectedPaths, setSelectedPaths] = useState<string[]>(() =>
    dedupeSelectedPaths(editingServer?.selectedPaths)
  );
  const [scanSubdirs, setScanSubdirs] = useState(() => editingServer?.scanSubdirs !== false);
  const [discovering, setDiscovering] = useState(false);
  const [discovered, setDiscovered] = useState<DiscoveredWebDAVService[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [showFolderPicker, setShowFolderPicker] = useState(false);

  const runDiscovery = useCallback(async () => {
    setDiscovering(true);
    try {
      const list = await discoverLanWebDAV();
      setDiscovered(list);
    } finally {
      setDiscovering(false);
    }
  }, []);

  useEffect(() => {
    if (!editingServer) {
      void runDiscovery();
    }
  }, [editingServer, runDiscovery]);

  const draftServer: WebDAVServerConfig = {
    id: editingServer?.id || `${Date.now()}`,
    name: name.trim() || "我的 NAS",
    baseURL: baseURL.trim(),
    username,
    password,
    selectedPaths: dedupeSelectedPaths(selectedPaths),
    scanSubdirs
  };

  return (
    <div className="nas-setup">
      {/* 局域网自动探测 */}
      <div className="nas-discover-box">
        <div className="nas-discover-head">
          <span className="nas-discover-label t-caption t-secondary">
            <Radar size="1em" />
            {discovering
              ? ta("editor.discovering", "正在探测局域网 WebDAV 服务…")
              : discovered.length > 0
                ? ta("editor.discovered", "发现局域网服务（点击一键填入）")
                : ta("editor.noDiscovered", "未自动探测到局域网服务，可手动填写或重试探测")}
          </span>
          <FocusGroup id="nas-discover-refresh">
            <TVButton
              icon={<RefreshCw size="1em" />}
              disabled={discovering}
              onSelect={() => void runDiscovery()}
            >
              {ta("editor.rediscover", "重新探测")}
            </TVButton>
          </FocusGroup>
        </div>

        {discovered.length > 0 && (
          <FocusGroup id="nas-discovered-list" className="nas-folder-chips">
            {discovered.map((svc) => (
              <TVButton
                key={`${svc.host}:${svc.port}${svc.path}`}
                icon={<Server size="1em" />}
                active={baseURL.trim() === svc.url}
                onSelect={() => {
                  setName(svc.name || svc.vendorHint || svc.host);
                  setBaseURL(svc.url);
                  setSelectedPaths([]);
                  setMsg({ ok: true, text: `已填入 ${svc.url}` });
                }}
              >
                {svc.vendorHint ? `${svc.vendorHint} · ` : ""}{svc.host}:{svc.port}{svc.path}
              </TVButton>
            ))}
          </FocusGroup>
        )}
      </div>

      {/* OSK-free 手机遥控器联动输入表单 */}
      <FocusGroup id="nas-editor-form" className="nas-form">
        <TVTextField
          label={ta("editor.name", "名称")}
          value={name}
          onChange={setName}
          placeholder="OpenList / 群晖 / 飞牛"
          autoFocus
        />
        <TVTextField
          label={ta("editor.url", "WebDAV 地址")}
          value={baseURL}
          onChange={(v) => {
            setBaseURL(v);
            if (!editingServer || v.trim() !== editingServer.baseURL) {
              setSelectedPaths([]);
            }
          }}
          placeholder="http://192.168.x.x:5244/dav"
        />
        <TVTextField
          label={ta("editor.username", "用户名")}
          value={username}
          onChange={setUsername}
          placeholder="可选"
        />
        <TVTextField
          label={ta("editor.password", "密码")}
          value={password}
          onChange={setPassword}
          placeholder="可选"
          type="password"
        />
      </FocusGroup>

      <div className="t-footnote t-tertiary">{ta("editor.inputHint")}</div>

      <FocusGroup id="nas-editor-subdir-toggle" className="nas-editor-toggle-wrap">
        <TVToggleRow
          title={ta("editor.scanSubdirs", "递归扫描子目录")}
          subtitle={ta("editor.scanSubdirsSub", "关闭后仅扫描所选目录当前层级")}
          checked={scanSubdirs}
          onToggle={() => setScanSubdirs((v) => !v)}
        />
      </FocusGroup>

      {!isLocalPath(baseURL.trim()) && (
        <div className="nas-draft-path-bar">
          <div className="t-footnote t-secondary t-ellipsis">
            {selectedPaths.length > 0
              ? selectedPaths.join("、")
              : "扫描范围：全部根目录"}
          </div>
          <FocusGroup id="nas-editor-pick-dir">
            <TVButton
              icon={<FolderTree size="1em" />}
              disabled={!baseURL.trim()}
              onSelect={() => setShowFolderPicker(true)}
            >
              {ta("editor.pickDirs", "选择刮削目录")}
            </TVButton>
          </FocusGroup>
        </div>
      )}

      <div className={`nas-form-msg t-caption ${msg ? (msg.ok ? "is-ok" : "is-err") : ""}`}>
        {msg?.text}
      </div>

      <FocusGroup id="nas-editor-actions" className="nas-form-actions">
        <TVButton
          icon={<PlugZap size="1em" />}
          onSelect={async () => {
            setMsg({ ok: true, text: "正在测试连接…" });
            try {
              const count = await testWebDAVConnection(draftServer);
              setMsg({ ok: true, text: `连接成功，发现 ${count} 个条目` });
            } catch (err) {
              setMsg({ ok: false, text: (err as Error).message });
            }
          }}
        >
          {ta("editor.testConn", "测试连接")}
        </TVButton>
        <span className="nas-spacer" />
        <TVButton onSelect={onClose}>取消</TVButton>
        <TVButton
          variant="solid"
          size="lg"
          icon={<Save size="1em" />}
          disabled={!baseURL.trim()}
          onSelect={() => {
            if (!baseURL.trim()) return;
            onSave(draftServer);
            onClose();
          }}
        >
          {ta("editor.save", "保存并扫描")}
        </TVButton>
      </FocusGroup>

      <FolderPickerSheet
        open={showFolderPicker}
        server={draftServer}
        initialSelectedPaths={selectedPaths}
        onClose={() => setShowFolderPicker(false)}
        onConfirm={(paths) => setSelectedPaths(paths)}
      />
    </div>
  );
};
