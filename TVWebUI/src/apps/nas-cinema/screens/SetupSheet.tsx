import React, { useEffect, useRef, useState } from "react";
import { FolderOpen, FolderTree, HardDrive, PlugZap, RotateCcw, Save, Trash2 } from "lucide-react";
import {
  FocusGroup,
  NativeBridge,
  Sheet,
  TVButton,
  useFocusable,
  type ExternalDriveInfo
} from "@cora/sdk";
import { dedupeSelectedPaths, testWebDAVConnection } from "../services/webdavClient";
import type { WebDAVServerConfig } from "../types";
import { FolderPickerSheet } from "./FolderPickerSheet";

interface Props {
  open: boolean;
  servers: WebDAVServerConfig[];
  tmdbKey: string;
  fanartKey: string;
  onClose: () => void;
  onSave: (srv: WebDAVServerConfig, keys: { tmdbKey: string; fanartKey: string }) => void;
  onUpdateServerPaths: (serverId: string, selectedPaths: string[]) => void;
  onSaveKeys: (keys: { tmdbKey: string; fanartKey: string }) => void;
  onForceRescrape: (keys: { tmdbKey: string; fanartKey: string }) => void;
  onRemove: (id: string) => void;
}

export const SetupSheet: React.FC<Props> = (props) => (
  <Sheet id="nas-setup" open={props.open} onClose={props.onClose} title="存储与刮削" subtitle="支持自定义 WebDAV 扫描目录 · 本地缓存增量刮削">
    <SetupForm {...props} />
  </Sheet>
);

function isLocalPath(url: string): boolean {
  return url.startsWith("/") || url.startsWith("file://");
}

const SetupForm: React.FC<Props> = ({
  servers,
  tmdbKey,
  fanartKey,
  onClose,
  onSave,
  onUpdateServerPaths,
  onSaveKeys,
  onForceRescrape,
  onRemove
}) => {
  const [name, setName] = useState("我的 NAS");
  const [baseURL, setBaseURL] = useState("http://192.168.2.1:5244/dav");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [draftPaths, setDraftPaths] = useState<string[]>([]);
  const [tKey, setTKey] = useState(tmdbKey);
  const [fKey, setFKey] = useState(fanartKey);
  const [drives, setDrives] = useState<ExternalDriveInfo[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pickerTarget, setPickerTarget] = useState<{
    mode: "draft" | "existing";
    server: WebDAVServerConfig;
    paths: string[];
  } | null>(null);

  useEffect(() => {
    void NativeBridge.system.listDrives().then(setDrives).catch(() => {});
  }, []);

  useEffect(() => {
    setTKey(tmdbKey);
  }, [tmdbKey]);

  useEffect(() => {
    setFKey(fanartKey);
  }, [fanartKey]);

  const draftServer: WebDAVServerConfig = {
    id: "draft",
    name: name || "我的 NAS",
    baseURL: baseURL.trim(),
    username,
    password,
    selectedPaths: draftPaths
  };

  return (
    <div className="nas-setup">
      {servers.length > 0 && (
        <FocusGroup id="nas-servers" className="nas-server-list">
          {servers.map((s) => {
            const pathText =
              s.selectedPaths && s.selectedPaths.length > 0
                ? `仅扫描：${s.selectedPaths.join("、")}`
                : "扫描范围：全部目录";
            return (
              <div key={s.id} className="nas-server-row">
                <div className="nas-server-info">
                  <div className="t-callout">{s.name}</div>
                  <div className="t-footnote t-tertiary t-ellipsis">
                    {s.baseURL} · {pathText}
                  </div>
                </div>
                <div className="nas-server-actions">
                  {!isLocalPath(s.baseURL) && (
                    <TVButton
                      icon={<FolderTree />}
                      onSelect={() =>
                        setPickerTarget({
                          mode: "existing",
                          server: s,
                          paths: s.selectedPaths || []
                        })
                      }
                    >
                      选目录
                    </TVButton>
                  )}
                  <TVButton icon={<Trash2 />} onSelect={() => onRemove(s.id)}>
                    移除
                  </TVButton>
                </div>
              </div>
            );
          })}
        </FocusGroup>
      )}

      {drives.filter((d) => !servers.some((s) => s.baseURL === d.path)).length > 0 && (
        <FocusGroup id="nas-detected-drives" className="nas-folder-chips">
          {drives
            .filter((d) => !servers.some((s) => s.baseURL === d.path))
            .map((d) => (
              <TVButton
                key={d.id}
                icon={<HardDrive />}
                onSelect={() => {
                  onSave(
                    { id: `${Date.now()}`, name: d.name, baseURL: d.path, username: "", password: "" },
                    { tmdbKey: tKey, fanartKey: fKey }
                  );
                  onClose();
                }}
              >
                添加外接盘：{d.name}
              </TVButton>
            ))}
        </FocusGroup>
      )}

      <FocusGroup id="nas-form" className="nas-form">
        <Field label="名称" value={name} onChange={setName} placeholder="极空间 / 群晖 / AList" autoFocus />
        <Field
          label="WebDAV 地址"
          value={baseURL}
          onChange={(v) => {
            setBaseURL(v);
            setDraftPaths([]);
          }}
          placeholder="http://192.168.x.x:5244/dav"
        />
        <Field label="用户名" value={username} onChange={setUsername} placeholder="选填" />
        <Field label="密码" value={password} onChange={setPassword} placeholder="选填" type="password" />
        <Field label="TMDB API Key" value={tKey} onChange={setTKey} />
        <Field label="Fanart.tv API Key（高清艺术字 Logo）" value={fKey} onChange={setFKey} />
      </FocusGroup>

      <div className="nas-draft-path-bar">
        <div className="t-footnote t-secondary t-ellipsis">
          新存储扫描目录：
          {draftPaths.length > 0 ? draftPaths.join("、") : "全部目录（可点击右侧选择特定子目录）"}
        </div>
        <FocusGroup id="nas-draft-path-btn">
          <TVButton
            icon={<FolderTree />}
            disabled={!baseURL.trim() || isLocalPath(baseURL.trim())}
            onSelect={() =>
              setPickerTarget({
                mode: "draft",
                server: draftServer,
                paths: draftPaths
              })
            }
          >
            选择子目录
          </TVButton>
        </FocusGroup>
      </div>

      <div className={`nas-form-msg t-caption ${msg ? (msg.ok ? "is-ok" : "is-err") : ""}`}>{msg?.text}</div>

      <FocusGroup id="nas-form-actions" className="nas-form-actions">
        <TVButton
          icon={<PlugZap />}
          onSelect={async () => {
            setMsg({ ok: true, text: "正在测试连接…" });
            try {
              const n = await testWebDAVConnection(draftServer);
              setMsg({ ok: true, text: `连接成功，根目录发现 ${n} 个条目` });
            } catch (err) {
              setMsg({ ok: false, text: (err as Error).message });
            }
          }}
        >
          测试连接
        </TVButton>
        <TVButton
          icon={<FolderOpen />}
          onSelect={() => {
            onClose();
            NativeBridge.pickLocalFolder();
          }}
        >
          本机目录
        </TVButton>
        {servers.length > 0 && (
          <>
            <TVButton
              icon={<Save />}
              onSelect={() => {
                onSaveKeys({ tmdbKey: tKey, fanartKey: fKey });
                onClose();
              }}
            >
              仅更新 Key
            </TVButton>
            <TVButton
              icon={<RotateCcw />}
              onSelect={() => {
                onForceRescrape({ tmdbKey: tKey, fanartKey: fKey });
                onClose();
              }}
            >
              全量重刮
            </TVButton>
          </>
        )}
        <span style={{ flex: 1 }} />
        <TVButton
          size="lg"
          onSelect={() => {
            const cleanURL = baseURL.trim();
            if (!cleanURL) return;
            onSave(
              {
                id: `${Date.now()}`,
                name: name || "我的 NAS",
                baseURL: cleanURL,
                username,
                password,
                selectedPaths: dedupeSelectedPaths(draftPaths)
              },
              { tmdbKey: tKey, fanartKey: fKey }
            );
            onClose();
          }}
        >
          保存并增量刮削
        </TVButton>
      </FocusGroup>

      <FolderPickerSheet
        open={!!pickerTarget}
        server={pickerTarget?.server || null}
        initialSelectedPaths={pickerTarget?.paths || []}
        onClose={() => setPickerTarget(null)}
        onConfirm={(paths) => {
          if (!pickerTarget) return;
          if (pickerTarget.mode === "draft") {
            setDraftPaths(paths);
          } else {
            onUpdateServerPaths(pickerTarget.server.id, paths);
          }
        }}
      />
    </div>
  );
};

/** 遥控器可聚焦的输入框：确认键进入编辑，Esc / Enter 退出编辑 */
const Field: React.FC<{
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
  wide?: boolean;
  autoFocus?: boolean;
}> = ({ label, value, onChange, placeholder, type = "text", wide, autoFocus }) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const { ref, focused, focusSelf } = useFocusable<HTMLLabelElement>({
    autoFocus,
    onSelect: () => inputRef.current?.focus()
  });
  return (
    <label
      ref={ref}
      className={`focusable nas-field ${wide ? "is-wide" : ""} ${focused ? "is-focused" : ""}`}
      onMouseMove={() => !focused && focusSelf()}
    >
      <span className="t-footnote">{label}</span>
      <input
        ref={inputRef}
        type={type}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onFocus={focusSelf}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        }}
      />
    </label>
  );
};
