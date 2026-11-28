import { contextBridge, ipcRenderer } from "electron";
import fs from "node:fs";
import path from "node:path";

function readArg(prefix: string): string {
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : "";
}

const adapterId = readArg("--cora-adapter=");
const adaptersRoot = readArg("--cora-adapters-root=");

contextBridge.exposeInMainWorld("coraChannelHost", {
  postMessage(msg: Record<string, unknown>) {
    ipcRenderer.send("cora:channel-msg", msg);
  },
  invoke(action: string, payload: Record<string, unknown> = {}): Promise<unknown> {
    return ipcRenderer.invoke("cora:channel-rpc", { action, ...payload });
  }
});

if (adapterId === "bilibili" && adaptersRoot) {
  const cssParts: string[] = [];
  for (const rel of [
    path.join("core", "tv-core.css"),
    path.join("core", "appletv-shell.css"),
    path.join("bilibili", "adapter.css")
  ]) {
    const full = path.join(adaptersRoot, rel);
    if (fs.existsSync(full)) {
      try {
        cssParts.push(fs.readFileSync(full, "utf8"));
      } catch {
        /* ignore */
      }
    }
  }
  const combinedCss = cssParts.join("\n");

  const isPlayPath = (pathname: string): boolean =>
    pathname.startsWith("/video/") || pathname.startsWith("/bangumi/play/") || pathname.startsWith("/festival/");

  const applyEarlyIsolation = () => {
    const root = document.documentElement;
    if (!root) return false;
    root.classList.add("cora-bili-isolated");
    const playing = isPlayPath(window.location.pathname || "");
    if (playing) {
      root.classList.add("mactv-bili-cinema");
      root.classList.remove("cora-bili-browse", "cora-bili-booting");
    } else {
      root.classList.add("cora-bili-browse");
      root.classList.remove("mactv-bili-cinema", "cora-bili-booting");
    }

    if (combinedCss && !document.getElementById("cora-preload-adapter-css")) {
      const style = document.createElement("style");
      style.id = "cora-preload-adapter-css";
      style.textContent = combinedCss;
      (document.head || root).appendChild(style);
    }
    return true;
  };

  applyEarlyIsolation();
  const observer = new MutationObserver(() => {
    applyEarlyIsolation();
    if (document.head && document.getElementById("cora-preload-adapter-css")) {
      observer.disconnect();
    }
  });
  observer.observe(document, { childList: true, subtree: true });
  window.addEventListener("DOMContentLoaded", () => {
    applyEarlyIsolation();
    const st = document.getElementById("cora-preload-adapter-css");
    if (st && document.head && st.parentElement !== document.head) {
      document.head.appendChild(st);
    }
  });
}
