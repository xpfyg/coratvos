import { contextBridge, ipcRenderer } from "electron";
import fs from "node:fs";
import path from "node:path";

function readArg(prefix: string): string {
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : "";
}

const adapterId = readArg("--cora-adapter=");
const adaptersRoot = readArg("--cora-adapters-root=");
const customAdapterCss = readArg("--cora-adapter-css=");
const preloadIsolation = readArg("--cora-preload-isolation=") === "1";
const searchUrlTemplate = readArg("--cora-search-tpl=");

contextBridge.exposeInMainWorld("coraChannelHost", {
  postMessage(msg: Record<string, unknown>) {
    ipcRenderer.send("cora:channel-msg", msg);
  },
  invoke(action: string, payload: Record<string, unknown> = {}): Promise<unknown> {
    return ipcRenderer.invoke("cora:channel-rpc", { action, ...payload });
  }
});

if (searchUrlTemplate) {
  contextBridge.exposeInMainWorld("__CORA_CHANNEL_META__", {
    adapterId,
    searchUrlTemplate
  });
}

if (preloadIsolation && (adaptersRoot || customAdapterCss)) {
  const cssParts: string[] = [];
  const candidateFiles: string[] = [];
  if (adaptersRoot) {
    candidateFiles.push(path.join(adaptersRoot, "core", "tv-core.css"));
    candidateFiles.push(path.join(adaptersRoot, "core", "appletv-shell.css"));
  }
  if (customAdapterCss) {
    candidateFiles.push(customAdapterCss);
  } else if (adaptersRoot && adapterId) {
    candidateFiles.push(path.join(adaptersRoot, adapterId, "adapter.css"));
  }
  for (const full of candidateFiles) {
    if (full && fs.existsSync(full)) {
      try {
        cssParts.push(fs.readFileSync(full, "utf8"));
      } catch {
        /* ignore */
      }
    }
  }
  const combinedCss = cssParts.join("\n");

  const rawPrefixes = readArg("--cora-play-prefixes=");
  const playPrefixes = rawPrefixes ? rawPrefixes.split(",").filter(Boolean) : [];
  const isPlayPath = (pathname: string): boolean =>
    playPrefixes.some((p) => pathname.startsWith(p));

  const applyEarlyIsolation = () => {
    const root = document.documentElement;
    if (!root) return false;
    root.classList.add("cora-tv-isolated");
    const playing = isPlayPath(window.location.pathname || "");
    if (playing) {
      root.classList.add("cora-tv-cinema");
      root.classList.remove("cora-tv-browse");
    } else {
      root.classList.add("cora-tv-browse");
      root.classList.remove("cora-tv-cinema");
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
