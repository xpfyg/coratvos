import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFile, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";

const execFileAsync = promisify(execFile);
import { createRequire } from "node:module";
import { startIsolatedCrossHost } from "../harness/crosshostHarness.mjs";
import { assertRequirement, jsonFetch } from "../harness/assertionHelpers.mjs";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MAC_CONTROL_ROOT = path.resolve(__dirname, "../../..");
const CORATVOS_APPS_ROOT = path.resolve(MAC_CONTROL_ROOT, "../coratvos-apps");
const BILI_DIR = path.join(CORATVOS_APPS_ROOT, "coratvos-bilibili");
const MARKET_DIR = path.join(CORATVOS_APPS_ROOT, "coratvos-market");
const PYTHON_BIN = "/opt/homebrew/opt/python@3.13/bin/python3.13";
const HARNESS_DIR = path.resolve(__dirname, "../harness");

function makeTempBiliAppsRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cora_e2e_bili_t2_"));
  fs.symlinkSync(BILI_DIR, path.join(root, "coratvos-bilibili"), "dir");
  return root;
}

function makeMockCookieJar(initialCookies = []) {
  const jar = [...initialCookies];
  return {
    get: async (filter = {}) => {
      if (!filter.domain) return [...jar];
      const clean = filter.domain.replace(/^\./, "");
      return jar.filter((c) => (c.domain || "").replace(/^\./, "").endsWith(clean));
    },
    set: async (details) => {
      jar.push({ name: details.name, value: details.value, domain: details.domain || ".bilibili.com" });
    },
    remove: async () => {},
    flushStore: async () => {}
  };
}

// =========================================================================
// F19 Tier 2 — Negative / Boundary / Fault Tests (T2-F19-01 .. T2-F19-06)
// =========================================================================

test("[F19] T2-F19-01: missing dist/bundle.js excludes broken cora-react package from /api/apps without 500", async () => {
  const appsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cora_e2e_broken_app_"));
  const brokenDir = path.join(appsRoot, "broken-react-app");
  fs.mkdirSync(brokenDir, { recursive: true });
  fs.writeFileSync(
    path.join(brokenDir, "app.json"),
    JSON.stringify({
      schema: "coraos.app.v2",
      id: "broken-react-app",
      name: "Broken React App",
      runtime: "cora-react",
      entry: "dist/bundle.js"
    })
  );

  const host = await startIsolatedCrossHost({ extraAppsRoot: appsRoot });
  try {
    const { status, data: json } = await jsonFetch(`${host.baseUrl}/api/apps`);
    assert.equal(status, 200);
    const found = (json.apps || []).find((a) => a.id === "broken-react-app");
    assertRequirement(!found, "F19", "broken cora-react app missing dist/bundle.js must be skipped cleanly");
  } finally {
    await host.stop();
    fs.rmSync(appsRoot, { recursive: true, force: true });
  }
});

test("[F19] T2-F19-02: malformed registry.json fails validate-registry.mjs with non-zero exit", () => {
  const tempMarket = fs.mkdtempSync(path.join(os.tmpdir(), "cora_e2e_bad_market_"));
  try {
    fs.mkdirSync(path.join(tempMarket, "scripts"), { recursive: true });
    fs.copyFileSync(
      path.join(MARKET_DIR, "scripts", "validate-registry.mjs"),
      path.join(tempMarket, "scripts", "validate-registry.mjs")
    );
    fs.writeFileSync(
      path.join(tempMarket, "registry.json"),
      JSON.stringify({
        schema: "coraos.market.v1",
        id: "bad-market",
        name: "Bad",
        apps: [
          { id: "dup", runtime: "cora-react", gitUrl: "http://insecure.example/a.git", version: "1.0.0" },
          { id: "dup", runtime: "invalid-runtime", gitUrl: "https://ok.example/b.git", version: "1.0.0" }
        ]
      })
    );
    const res = spawnSync("node", [path.join(tempMarket, "scripts", "validate-registry.mjs")], { encoding: "utf8" });
    assertRequirement(res.status !== 0, "F19", "validate-registry.mjs must fail non-zero on invalid registry");
  } finally {
    fs.rmSync(tempMarket, { recursive: true, force: true });
  }
});

test("[F19] T2-F19-03: __CORA_RUNTIME__.CoraSDK exposes every symbol required by coratvos-bilibili", async () => {
  const bundlePath = path.join(BILI_DIR, "dist", "bundle.js");
  assertRequirement(fs.existsSync(bundlePath), "F19", "coratvos-bilibili/dist/bundle.js missing");

  const appsRoot = makeTempBiliAppsRoot();
  const host = await startIsolatedCrossHost({ extraAppsRoot: appsRoot });
  try {
    const pyCheck = `
import sys
sys.path.insert(0, ${JSON.stringify(HARNESS_DIR)})
from browser_playwright import PlaywrightSession
with PlaywrightSession() as pw:
    page, errs = pw.open_tv_page(${JSON.stringify(host.baseUrl)})
    keys = page.evaluate("""() => {
      const sdk = globalThis.__CORA_RUNTIME__?.CoraSDK || {};
      return {
        hasTVPlayerViewController: typeof sdk.TVPlayerViewController,
        hasTVVideoPlayer: typeof sdk.TVVideoPlayer,
        hasTVButton: typeof sdk.TVButton,
        hasNativeBridge: typeof sdk.NativeBridge,
        hasPoster: typeof sdk.Poster,
        hasQRCodeSVG: typeof sdk.QRCodeSVG
      };
    }""")
    for k, t in keys.items():
        assert t != 'undefined', f'[F19] missing CoraSDK symbol {k}'
    assert not errs, f'[F19] errors: {errs}'
`;
    await execFileAsync(PYTHON_BIN, ["-c", pyCheck]);
  } finally {
    await host.stop();
    fs.rmSync(appsRoot, { recursive: true, force: true });
  }
});

test("[F19] T2-F19-04: topShelf returns null cleanly on expired cache & network failure", async () => {
  const prevStorage = globalThis.localStorage;
  const prevFetch = globalThis.fetch;
  const mem = new Map([
    ["coraos.bili.topshelf.v1", JSON.stringify({ ts: Date.now() - 60 * 60 * 1000, items: [{ id: "old" }] })]
  ]);
  globalThis.localStorage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k)
  };
  globalThis.fetch = async () => {
    throw new Error("ECONNREFUSED");
  };

  try {
    globalThis.__CORA_RUNTIME__ = {
      React: require(path.join(MAC_CONTROL_ROOT, "TVWebUI/node_modules/react")),
      ReactDOM: require(path.join(MAC_CONTROL_ROOT, "TVWebUI/node_modules/react-dom")),
      jsxRuntime: require(path.join(MAC_CONTROL_ROOT, "TVWebUI/node_modules/react/jsx-runtime")),
      MotionReact: {},
      CoraSDK: {
        NativeBridge: {
          proxyFetch: async () => ({ ok: false, status: 0, body: "", error: "network down" })
        },
        createAppStore: (_appId, initial) => {
          let state = { ...(initial || {}) };
          return {
            get: () => state,
            set: (next) => {
              state = typeof next === "function" ? next(state) : { ...state, ...(next || {}) };
            },
            subscribe: () => () => {}
          };
        },
        isNativeHost: () => false,
        resolveCachedImageUrl: (u) => String(u || ""),
        resolveProxiedMediaUrl: (u) => String(u || ""),
        TVPlayerViewController: () => null,
        TVVideoPlayer: () => null
      }
    };
    const topShelfJs = path.join(BILI_DIR, "dist", "topShelf.js");
    const bundleJs = path.join(BILI_DIR, "dist", "bundle.js");
    let res = "unset";
    if (fs.existsSync(topShelfJs)) {
      const mod = await import(`${pathToFileURL(topShelfJs).href}?t=${Date.now()}`);
      res = await mod.provider.load();
    } else if (fs.existsSync(bundleJs)) {
      const mod = await import(`${pathToFileURL(bundleJs).href}?t=${Date.now()}`);
      const m = mod.manifest || mod.default;
      const provider = await m.topShelf();
      res = typeof provider?.load === "function" ? await provider.load() : provider;
    } else {
      assertRequirement(false, "F19", "missing topShelf bundle");
    }
    assertRequirement(res === null, "F19", `expected null on topShelf network failure, got ${JSON.stringify(res)}`);
  } finally {
    globalThis.localStorage = prevStorage;
    globalThis.fetch = prevFetch;
    delete globalThis.__CORA_RUNTIME__;
  }
});

test("[F19] T2-F19-05: POST /api/app-rpc/unknown-app and unknown operation return structured JSON errors", async () => {
  const appsRoot = makeTempBiliAppsRoot();
  const host = await startIsolatedCrossHost({ extraAppsRoot: appsRoot });
  try {
    await jsonFetch(`${host.baseUrl}/api/apps`);
    const r1 = await jsonFetch(`${host.baseUrl}/api/app-rpc/nonexistent-app`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operation: "ping", params: {} })
    });
    assert.equal(r1.status, 200);
    assertRequirement(
      r1.data?.ok === false && String(r1.data?.error || "").includes("未安装"),
      "F19",
      `unknown app must return { ok: false, error: ...未安装... }, got ${JSON.stringify(r1.data)}`
    );

    const r2 = await jsonFetch(`${host.baseUrl}/api/app-rpc/bilibili`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operation: "bogusOperation123", params: {} })
    });
    assert.equal(r2.status, 200);
    const err2 = String(r2.data?.error || "");
    assertRequirement(
      r2.data?.ok === false &&
        Boolean(err2) &&
        !err2.includes("未安装") &&
        (err2.includes("未知") || err2.includes("不支持") || err2.includes("bogusOperation123")),
      "F19",
      `unknown operation on installed bilibili must reach server/index.cjs and reject operation, got ${JSON.stringify(r2.data)}`
    );
  } finally {
    await host.stop();
    fs.rmSync(appsRoot, { recursive: true, force: true });
  }
});

test("[F19] T2-F19-06: /api/media-proxy and /api/img-cache reject non-whitelisted hosts & SSRF targets", async () => {
  const appsRoot = makeTempBiliAppsRoot();
  const host = await startIsolatedCrossHost({ extraAppsRoot: appsRoot });
  try {
    const ssrfMedia = await fetch(`${host.baseUrl}/api/media-proxy?url=${encodeURIComponent("http://127.0.0.1:8080/secret.mp4")}`);
    assertRequirement(ssrfMedia.status === 400 || ssrfMedia.status === 403, "F19", `expected 400/403 for SSRF media-proxy, got ${ssrfMedia.status}`);

    const evilImg = await fetch(`${host.baseUrl}/api/img-cache?url=${encodeURIComponent("https://evil.example/a.png")}`);
    assertRequirement(evilImg.status === 400 || evilImg.status === 403, "F19", `expected 400/403 for non-whitelisted img-cache, got ${evilImg.status}`);
  } finally {
    await host.stop();
    fs.rmSync(appsRoot, { recursive: true, force: true });
  }
});

// =========================================================================
// F20 Tier 2 — Bilibili Server RPC Faults & Edge Cases (T2-F20-01 .. T2-F20-06)
// =========================================================================

test("[F20] T2-F20-01: playUrl missing bvid/aid/cid returns validation error immediately", async () => {
  const appsRoot = makeTempBiliAppsRoot();
  let fetched = false;
  const host = await startIsolatedCrossHost({ extraAppsRoot: appsRoot });
  try {
    await jsonFetch(`${host.baseUrl}/api/apps`);
    host.server.pluginHost.setElectronBridge({
      sessionFetch: async () => {
        fetched = true;
        return new Response("{}", { status: 200 });
      },
      cookies: makeMockCookieJar()
    });
    const { status, data: json } = await jsonFetch(`${host.baseUrl}/api/app-rpc/bilibili`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operation: "playUrl", params: {} })
    });
    assert.equal(status, 200);
    const errMsg = String(json.error || "");
    assertRequirement(
      json.ok === false &&
        Boolean(errMsg) &&
        !errMsg.includes("未安装") &&
        !errMsg.includes("未知") &&
        (errMsg.includes("缺少") || errMsg.includes("参数") || errMsg.includes("bvid") || errMsg.includes("cid") || errMsg.includes("epId")),
      "F20",
      `playUrl({}) must validate params via playUrl RPC (not unimplemented/uninstalled), got: ${JSON.stringify(json)}`
    );
    assertRequirement(!fetched, "F20", "playUrl({}) should validate params before calling upstream");
  } finally {
    await host.stop();
    fs.rmSync(appsRoot, { recursive: true, force: true });
  }
});

test("[F20] T2-F20-02: playUrl handles upstream -10403 VIP-only / region-locked error cleanly", async () => {
  const appsRoot = makeTempBiliAppsRoot();
  const host = await startIsolatedCrossHost({ extraAppsRoot: appsRoot });
  let upstreamCalls = 0;
  try {
    await jsonFetch(`${host.baseUrl}/api/apps`);
    host.server.pluginHost.setElectronBridge({
      sessionFetch: async (url) => {
        const u = new URL(String(url));
        if (u.pathname === "/x/web-interface/nav") {
          return new Response(JSON.stringify({
            code: 0,
            data: { wbi_img: { img_url: "https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png", sub_url: "https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png" } }
          }));
        }
        if (u.pathname === "/x/frontend/finger/spi") {
          return new Response(JSON.stringify({ code: 0, data: { b_3: "B3", b_4: "B4" } }));
        }
        upstreamCalls++;
        return new Response(JSON.stringify({ code: -10403, message: "大会员专享" }), { status: 200 });
      },
      cookies: makeMockCookieJar()
    });

    const { data: json } = await jsonFetch(`${host.baseUrl}/api/app-rpc/bilibili`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operation: "playUrl", params: { bvid: "BV1Vip01", cid: 99 } })
    });
    const errMsg = String(json.error || "");
    assertRequirement(
      json.ok === false &&
        upstreamCalls > 0 &&
        !errMsg.includes("未安装") &&
        !errMsg.includes("未知") &&
        (errMsg.includes("大会员") || errMsg.includes("-10403") || json.code === -10403),
      "F20",
      `must invoke upstream playurl and surface -10403/大会员 error, got: ${JSON.stringify(json)} (upstreamCalls=${upstreamCalls})`
    );
  } finally {
    await host.stop();
    fs.rmSync(appsRoot, { recursive: true, force: true });
  }
});

test("[F20] T2-F20-03: playUrl falls back to durl MP4 when dash.video array is empty", async () => {
  const appsRoot = makeTempBiliAppsRoot();
  const host = await startIsolatedCrossHost({ extraAppsRoot: appsRoot });
  try {
    await jsonFetch(`${host.baseUrl}/api/apps`);
    host.server.pluginHost.setElectronBridge({
      sessionFetch: async (url) => {
        const u = new URL(String(url));
        if (u.pathname === "/x/web-interface/nav") {
          return new Response(JSON.stringify({
            code: 0,
            data: { wbi_img: { img_url: "https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png", sub_url: "https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png" } }
          }));
        }
        if (u.pathname === "/x/frontend/finger/spi") {
          return new Response(JSON.stringify({ code: 0, data: { b_3: "B3", b_4: "B4" } }));
        }
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              timelength: 120000,
              dash: { video: [], audio: [] },
              durl: [{ url: "https://upos.bilivideo.com/fallback.mp4" }]
            }
          }),
          { status: 200 }
        );
      },
      cookies: makeMockCookieJar()
    });

    const { data: json } = await jsonFetch(`${host.baseUrl}/api/app-rpc/bilibili`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operation: "playUrl", params: { bvid: "BV1Fb01", cid: 100 } })
    });
    assertRequirement(json.ok === true && json.mode === "mp4", "F20", `expected MP4 fallback, got ${JSON.stringify(json)}`);
    assertRequirement(String(json.videoUrl).includes("fallback.mp4"), "F20", "fallback MP4 URL mismatch");
  } finally {
    await host.stop();
    fs.rmSync(appsRoot, { recursive: true, force: true });
  }
});

test("[F20] T2-F20-04: danmaku handles corrupt XML or HTTP 504 without throwing", async () => {
  const appsRoot = makeTempBiliAppsRoot();
  const host = await startIsolatedCrossHost({ extraAppsRoot: appsRoot });
  let upstreamCalls = 0;
  try {
    await jsonFetch(`${host.baseUrl}/api/apps`);
    host.server.pluginHost.setElectronBridge({
      sessionFetch: async (url) => {
        if (String(url).includes("/x/v1/dm/list.so")) {
          upstreamCalls++;
          return new Response("<<<NOT VALID XML>>>", { status: 504 });
        }
        return new Response(JSON.stringify({ code: 0, data: { b_3: "B3", b_4: "B4" } }));
      },
      cookies: makeMockCookieJar()
    });

    const { status, data: json } = await jsonFetch(`${host.baseUrl}/api/app-rpc/bilibili`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operation: "danmaku", params: { cid: 67890 } })
    });
    assert.equal(status, 200);
    assertRequirement(
      upstreamCalls > 0 && Array.isArray(json.items) && json.items.length === 0,
      "F20",
      `corrupt/504 danmaku must invoke dm/list.so and return empty items[] cleanly, got ${JSON.stringify(json)}`
    );
  } finally {
    await host.stop();
    fs.rmSync(appsRoot, { recursive: true, force: true });
  }
});

test("[F20] T2-F20-05: reportProgress while logged out fails gracefully without crashing", async () => {
  const appsRoot = makeTempBiliAppsRoot();
  const host = await startIsolatedCrossHost({ extraAppsRoot: appsRoot });
  try {
    await jsonFetch(`${host.baseUrl}/api/apps`);
    host.server.pluginHost.setElectronBridge({
      sessionFetch: async () => new Response(JSON.stringify({ code: -101, message: "账号未登录" }), { status: 200 }),
      cookies: makeMockCookieJar([])
    });

    const { status, data: json } = await jsonFetch(`${host.baseUrl}/api/app-rpc/bilibili`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operation: "reportProgress", params: { aid: 111, cid: 222, progressSec: 30 } })
    });
    assert.equal(status, 200);
    const errMsg = String(json.error || "");
    assertRequirement(
      json.ok === false &&
        !errMsg.includes("未安装") &&
        !errMsg.includes("未知") &&
        (json.needLogin === true || errMsg.includes("登录") || errMsg.includes("-101")),
      "F20",
      `logged-out reportProgress must return login-related { ok: false }, got: ${JSON.stringify(json)}`
    );
  } finally {
    await host.stop();
    fs.rmSync(appsRoot, { recursive: true, force: true });
  }
});

test("[F20] T2-F20-06: searchVideos rejects empty keyword & surfaces -412 risk control cleanly", async () => {
  const appsRoot = makeTempBiliAppsRoot();
  const host = await startIsolatedCrossHost({ extraAppsRoot: appsRoot });
  let upstreamCalls = 0;
  try {
    await jsonFetch(`${host.baseUrl}/api/apps`);
    host.server.pluginHost.setElectronBridge({
      sessionFetch: async (url) => {
        const u = new URL(String(url));
        if (u.pathname === "/x/web-interface/nav") {
          return new Response(JSON.stringify({
            code: 0,
            data: { wbi_img: { img_url: "https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png", sub_url: "https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png" } }
          }));
        }
        if (u.pathname === "/x/frontend/finger/spi") {
          return new Response(JSON.stringify({ code: 0, data: { b_3: "B3", b_4: "B4" } }));
        }
        upstreamCalls++;
        return new Response(JSON.stringify({ code: -412, message: "请求被拦截" }), { status: 412 });
      },
      cookies: makeMockCookieJar()
    });

    const emptyRes = await jsonFetch(`${host.baseUrl}/api/app-rpc/bilibili`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operation: "searchVideos", params: { keyword: "   " } })
    });
    assert.equal(emptyRes.status, 200);
    const emptyErr = String(emptyRes.data?.error || "");
    assertRequirement(
      emptyRes.data?.ok === false &&
        upstreamCalls === 0 &&
        !emptyErr.includes("未安装") &&
        !emptyErr.includes("未知") &&
        (emptyErr.includes("关键词") || emptyErr.includes("keyword") || emptyErr.includes("空") || emptyErr.includes("缺少")),
      "F20",
      `empty search keyword must return validation error before upstream, got: ${JSON.stringify(emptyRes.data)}`
    );

    const riskRes = await jsonFetch(`${host.baseUrl}/api/app-rpc/bilibili`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operation: "searchVideos", params: { keyword: "4K" } })
    });
    assert.equal(riskRes.status, 200);
    const riskErr = String(riskRes.data?.error || "");
    assertRequirement(
      riskRes.data?.ok === false &&
        upstreamCalls > 0 &&
        !riskErr.includes("未安装") &&
        !riskErr.includes("未知") &&
        (riskErr.includes("412") || riskErr.includes("风控") || riskErr.includes("拦截") || riskErr.includes("请求")),
      "F20",
      `-412 risk control must hit upstream and return structured error, got: ${JSON.stringify(riskRes.data)} (upstreamCalls=${upstreamCalls})`
    );
  } finally {
    await host.stop();
    fs.rmSync(appsRoot, { recursive: true, force: true });
  }
});

// =========================================================================
// F21 Tier 2 — Bilibili Native React UI Faults & Limits (T2-F21-01..06)
// =========================================================================

async function runBilibiliT2BrowserTest(testName, customMocksPy, bodyPy) {
  const bundlePath = path.join(BILI_DIR, "dist", "bundle.js");
  assertRequirement(
    fs.existsSync(bundlePath),
    "F21",
    `coratvos-bilibili/dist/bundle.js missing for ${testName} (M6 cora-react UI not yet built)`
  );
  const appsRoot = makeTempBiliAppsRoot();
  const host = await startIsolatedCrossHost({ extraAppsRoot: appsRoot });
  try {
    const script = `
import json, sys
sys.path.insert(0, ${JSON.stringify(HARNESS_DIR)})
from browser_playwright import PlaywrightSession

HERO_ITEM = {
    "id": "BV1Test01",
    "bvid": "BV1Test01",
    "aid": 11,
    "cid": 22,
    "url": "https://www.bilibili.com/video/BV1Test01",
    "title": "测试视频Alpha",
    "cover": "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>",
    "backdrop": "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>",
    "author": "影视飓风",
    "mid": 888,
    "duration": "04:00"
}

MOCK_APP_RPC = {
    "userProfile": {"ok": True, "loggedIn": False},
    "homeFeed": {"ok": True, "heroItems": [HERO_ITEM], "shelves": [{"id": "rcmd", "title": "精选推荐", "items": [HERO_ITEM]}], "items": [HERO_ITEM]},
    "dynamicFeed": {"ok": False, "needLogin": True, "code": -101, "message": "未登录", "items": []},
    "historyFeed": {"ok": False, "needLogin": True, "code": -101, "message": "未登录", "items": []},
    "qrGenerate": {"ok": True, "url": "https://passport.bilibili.com/scan?k=expired", "qrcodeKey": "qr_exp"},
    "qrPoll": {"ok": False, "code": 86038, "loggedIn": False, "expired": True, "message": "二维码已过期"},
    "videoDetail": {
        "ok": True,
        "kind": "ugc",
        "loggedIn": False,
        "video": {
            "bvid": "BV1Test01",
            "aid": 11,
            "cid": 22,
            "url": "https://www.bilibili.com/video/BV1Test01",
            "title": "测试视频Alpha",
            "desc": "desc",
            "cover": "",
            "backdrop": "",
            "pubdate": 1700000000,
            "duration": "04:00",
            "tname": "数码",
            "tags": ["4K"],
            "stat": {"view": 50000, "danmaku": 120, "reply": 2, "favorite": 3, "coin": 5, "share": 1, "like": 10}
        },
        "relation": {"liked": False, "coinCount": 0, "favorited": False, "following": False},
        "owner": {"mid": 888, "name": "影视飓风", "avatar": "", "sign": "test", "fans": 1000, "archiveCount": 10, "likeNum": 100, "following": False},
        "episodes": [{"id": "p1", "bvid": "BV1Test01", "aid": 11, "cid": 22, "page": 1, "badge": "P1", "title": "P1", "url": "https://www.bilibili.com/video/BV1Test01?p=1", "duration": "04:00", "active": True}],
        "related": [],
        "comments": [],
        "totalComments": 0
    },
    "tripleVideo": {"ok": False, "needLogin": True, "error": "请先扫码登录"},
    "playUrl": {"ok": True, "mode": "dash", "cid": 22, "aid": 11, "bvid": "BV1Test01", "videoUrl": "https://upos.bilivideo.com/v.m4s", "audioUrl": "https://upos.bilivideo.com/a.m4s", "headers": {"Referer": "https://www.bilibili.com/", "User-Agent": "CoraOS"}, "qualities": [{"qn": 80, "label": "1080P"}], "currentQn": 80, "duration": 180},
    "danmaku": {"ok": True, "items": [{"id": f"d{i}", "timeSec": 10.0, "mode": 1, "fontSize": 25, "colorHex": "#FFFFFF", "text": f"Cue_{i}"} for i in range(500)]},
    "reportProgress": {"ok": True}
}
${customMocksPy}

with PlaywrightSession() as pw:
    page, errs = pw.open_tv_page(${JSON.stringify(host.baseUrl)})
    rpc_calls = []
    def handle_rpc(route):
        body = json.loads(route.request.post_data or "{}")
        op = body.get("operation", "")
        rpc_calls.append({"op": op, "params": body.get("params", {})})
        resp = MOCK_APP_RPC.get(op, {"ok": True, "items": []})
        route.fulfill(status=200, content_type="application/json", body=json.dumps(resp))
    page.route("**/api/app-rpc/bilibili", handle_rpc)

    card = page.locator("text=哔哩哔哩").first
    card.wait_for(timeout=8000)
    card.click()
    page.wait_for_timeout(500)
${bodyPy}
    assert not errs, f"[F21] browser errors: {errs}"
`;
    await execFileAsync(PYTHON_BIN, ["-c", script]);
  } finally {
    await host.stop();
    fs.rmSync(appsRoot, { recursive: true, force: true });
  }
}

test("[F21] T2-F21-01: unauthenticated 动态 / 历史 tab shows clean QR login CTA", async () => {
  await runBilibiliT2BrowserTest(
    "T2-F21-01",
    "",
    `
    page.locator("text=动态").first.click()
    page.wait_for_timeout(400)
    txt = page.locator("body").inner_text()
    assert "扫码" in txt or "登录" in txt, "[F21] unauthenticated 动态 tab must show QR login prompt"
    `
  );
});

test("[F21] T2-F21-02: qrPoll expired (86038) stops polling & displays refresh state", async () => {
  await runBilibiliT2BrowserTest(
    "T2-F21-02",
    "",
    `
    page.locator("text=/登录|扫码登录/").first.click()
    page.get_by_text("过期").wait_for(timeout=4500)
    txt = page.locator("body").inner_text()
    assert "过期" in txt, "[F21] expired QR state not surfaced"
    poll_count_after_expire = sum(1 for c in rpc_calls if c["op"] == "qrPoll")
    assert poll_count_after_expire >= 1, "[F21] qrPoll must be called before expiry"
    page.wait_for_timeout(2500)
    poll_count_later = sum(1 for c in rpc_calls if c["op"] == "qrPoll")
    assert poll_count_later == poll_count_after_expire, f"[F21] qrPoll must stop after 86038 expired ({poll_count_after_expire} -> {poll_count_later})"
    `
  );
});

test("[F21] T2-F21-03: tripleVideo while logged out prompts login instead of toggling liked state", async () => {
  await runBilibiliT2BrowserTest(
    "T2-F21-03",
    "",
    `
    page.locator("button:visible:has-text('视频详情')").first.click()
    page.wait_for_timeout(400)
    page.locator("button:visible:has-text('一键三连')").first.click()
    page.wait_for_timeout(400)
    txt = page.locator("body").inner_text()
    assert "登录" in txt or "扫码" in txt, "[F21] tripleVideo logged out must prompt login"
    `
  );
});

test("[F21] T2-F21-04: player displays actionable error & Back recovery when playUrl fails", async () => {
  await runBilibiliT2BrowserTest(
    "T2-F21-04",
    `MOCK_APP_RPC["playUrl"] = {"ok": False, "error": "地区限制无法播放"}`,
    `
    page.locator("button:visible:has-text('视频详情')").first.click()
    page.wait_for_timeout(400)
    page.locator("button:visible:has-text('立即播放')").first.click()
    page.wait_for_timeout(400)
    txt = page.locator("body").inner_text()
    assert "地区限制" in txt or "无法" in txt, "[F21] playUrl failure message not shown"
    page.keyboard.press("Escape")
    page.wait_for_timeout(300)
    assert "测试视频Alpha" in page.locator("body").inner_text(), "[F21] Escape failed to recover to Detail"
    `
  );
});

test("[F21] T2-F21-05: danmaku overlay caps concurrent DOM nodes under 500-cue stress", async () => {
  await runBilibiliT2BrowserTest(
    "T2-F21-05",
    "",
    `
    page.locator("button:visible:has-text('视频详情')").first.click()
    page.wait_for_timeout(400)
    page.locator("button:visible:has-text('立即播放')").first.click()
    page.wait_for_timeout(400)
    page.evaluate("() => window.__CORA_SPY__.emitPlayerTick({isActive:true,isPlaying:true,isBuffering:false,currentTime:10.2,duration:180,playbackRate:1,isBoosting2x:false,audioTracks:[],selectedAudioTrack:0})")
    page.wait_for_timeout(250)
    cue_count = page.locator("text=/Cue_/").count()
    assert 0 < cue_count <= 48, f"[F21] danmaku density cap failed: rendered {cue_count} nodes for 500 concurrent cues"
    `
  );
});

test("[F21] T2-F21-06: exiting Bilibili player calls nativePlayer.stop() and flushes reportProgress", async () => {
  await runBilibiliT2BrowserTest(
    "T2-F21-06",
    "",
    `
    page.locator("button:visible:has-text('视频详情')").first.click()
    page.wait_for_timeout(400)
    page.locator("button:visible:has-text('立即播放')").first.click()
    page.wait_for_timeout(400)
    page.evaluate("() => window.__CORA_SPY__.emitPlayerTick({isActive:true,isPlaying:true,isBuffering:false,currentTime:45,duration:180,playbackRate:1,isBoosting2x:false,audioTracks:[],selectedAudioTrack:0})")
    page.wait_for_timeout(200)
    page.keyboard.press("Escape")
    page.wait_for_timeout(400)
    stop_msgs = page.evaluate("() => window.__CORA_SPY__.ofType('nativePlayer.stop')")
    assert len(stop_msgs) > 0, "[F21] exiting player must call nativePlayer.stop"
    assert any(c["op"] == "reportProgress" for c in rpc_calls), "[F21] exiting player must flush reportProgress"
    `
  );
});
