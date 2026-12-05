import { contextBridge, ipcRenderer } from "electron";

const isLowFxMode = process.argv.includes("--cora-low-fx=1");
const isTVOSMode = process.argv.includes("--cora-tvos=1");
if (isLowFxMode || isTVOSMode) {
  const applyHostClasses = () => {
    if (isLowFxMode) document.documentElement?.classList.add("cora-low-fx");
    if (isTVOSMode) document.documentElement?.classList.add("cora-tvos");
  };
  if (document.documentElement) applyHostClasses();
  window.addEventListener("DOMContentLoaded", applyHostClasses, { once: true });
}

function subscribe<T>(channel: string, fn: (payload: T) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, payload: T) => fn(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld("coraHost", {
  isLowFxMode,
  isTVOSMode,
  postMessage(msg: Record<string, unknown>) {
    ipcRenderer.send("cora:shell-msg", msg);
  },
  onRemote(fn: (cmd: unknown) => void) {
    return subscribe("cora:remote-cmd", fn);
  },
  onPlayerTick(fn: (tick: unknown) => void) {
    return subscribe("cora:player-tick", fn);
  },
  onDrmTick(fn: (tick: unknown) => void) {
    return subscribe("cora:drm-tick", fn);
  },
  onDrmAuth(fn: (status: unknown) => void) {
    return subscribe("cora:drm-auth", fn);
  },
  invokeChannelRpc(payload: Record<string, unknown>) {
    return ipcRenderer.invoke("cora:channel-rpc", payload);
  },
  onLocalFolder(fn: (folder: { name: string; path: string }) => void) {
    return subscribe("cora:local-folder", fn);
  },
  onFallbackVideo(fn: (dir: unknown) => void) {
    return subscribe("cora:fallback-video", fn);
  },
  onAIEvent(fn: (ev: unknown) => void) {
    return subscribe("cora:ai-event", fn);
  },
  onUIRpcRequest(fn: (req: unknown) => void) {
    return subscribe("cora:ui-rpc-req", fn);
  },
  sendUIRpcResponse(resp: { reqId: string; result?: unknown; error?: string }) {
    ipcRenderer.send("cora:ui-rpc-res", resp);
  }
});
