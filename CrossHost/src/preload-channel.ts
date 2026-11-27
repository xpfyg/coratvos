import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("coraChannelHost", {
  postMessage(msg: Record<string, unknown>) {
    ipcRenderer.send("cora:channel-msg", msg);
  }
});
