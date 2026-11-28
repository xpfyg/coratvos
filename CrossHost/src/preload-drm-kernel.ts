import { contextBridge, ipcRenderer } from "electron";

function subscribe<T>(channel: string, fn: (payload: T) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, payload: T) => fn(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld("coraDrmKernel", {
  sendTick(payload: Record<string, unknown>) {
    ipcRenderer.send("cora:drm-kernel-tick", payload);
  },
  sendAuthEvent(payload: Record<string, unknown>) {
    ipcRenderer.send("cora:drm-kernel-auth", payload);
  },
  onCommand(fn: (cmd: Record<string, unknown>) => void) {
    return subscribe("cora:drm-kernel-cmd", fn);
  }
});
