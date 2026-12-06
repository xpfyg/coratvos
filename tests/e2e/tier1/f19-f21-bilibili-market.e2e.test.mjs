import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { execFile as execFileCb, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";

const execFileAsync = promisify(execFileCb);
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

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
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
      const idx = jar.findIndex((c) => c.name === details.name && c.domain === details.domain);
      const rec = {
        name: details.name,
        value: details.value,
        domain: details.domain || ".bilibili.com",
        path: details.path || "/",
        secure: Boolean(details.secure)
      };
      if (idx >= 0) jar[idx] = rec;
      else jar.push(rec);
    },
    remove: async (url, name) => {
      for (let i = jar.length - 1; i >= 0; i--) {
        if (jar[i].name === name) jar.splice(i, 1);
      }
    },
    flushStore: async () => {}
  };
}

function createMockBilibiliFetch(upstreamLog, opts = {}) {
  const wbiImgKey = "7cd084941338484aae1ad9425b84077c";
  const wbiSubKey = "4932caff0ff746eab6f01bf08b70ac45";
  return async (url, init = {}) => {
    const u = new URL(String(url));
    upstreamLog.push({
      method: (init.method || "GET").toUpperCase(),
      url: String(url),
      pathname: u.pathname,
      searchParams: Object.fromEntries(u.searchParams.entries()),
      body: typeof init.body === "string" ? init.body : undefined
    });

    const jsonResp = (data) =>
      new Response(JSON.stringify(data), {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8" }
      });

    if (u.pathname === "/x/web-interface/nav") {
      return jsonResp({
        code: 0,
        data: {
          isLogin: Boolean(opts.loggedIn),
          uname: "TestBiliUser",
          mid: 10001,
          wbi_img: {
            img_url: `https://i0.hdslb.com/bfs/wbi/${wbiImgKey}.png`,
            sub_url: `https://i0.hdslb.com/bfs/wbi/${wbiSubKey}.png`
          }
        }
      });
    }

    if (u.pathname === "/x/frontend/finger/spi") {
      return jsonResp({ code: 0, data: { b_3: "TEST_BUVID3", b_4: "TEST_BUVID4" } });
    }

    if (u.pathname === "/x/player/wbi/playurl") {
      if (opts.mp4Only) {
        return jsonResp({
          code: 0,
          data: {
            timelength: 185000,
            durl: [{ url: "https://upos-sz-mirrorcos.bilivideo.com/sample-ugc.mp4", size: 123456 }]
          }
        });
      }
      return jsonResp({
        code: 0,
        data: {
          quality: Number(u.searchParams.get("qn") || 120),
          timelength: 240000,
          accept_quality: [126, 120, 116, 80, 64],
          accept_description: ["杜比视界", "4K 超清", "1080P60", "1080P", "720P"],
          support_formats: [
            { quality: 120, new_description: "4K 超清", codecs: ["hev1.1.6.L150"] },
            { quality: 80, new_description: "1080P 高清", codecs: ["avc1.640032"] }
          ],
          dash: {
            duration: 240,
            video: [
              {
                id: 120,
                baseUrl: "https://upos-sz-mirrorcos.bilivideo.com/4k-hdr-video.m4s",
                codecs: "hev1.1.6.L150",
                width: 3840,
                height: 2160
              },
              {
                id: 80,
                baseUrl: "https://upos-sz-mirrorcos.bilivideo.com/1080p-video.m4s",
                codecs: "avc1.640032",
                width: 1920,
                height: 1080
              }
            ],
            audio: [
              {
                id: 30251,
                baseUrl: "https://upos-sz-mirrorcos.bilivideo.com/hi-res-dolby.m4s",
                codecs: "ec-3"
              }
            ],
            dolby: {
              type: 2,
              audio: [
                {
                  id: 30255,
                  baseUrl: "https://upos-sz-mirrorcos.bilivideo.com/dolby-atmos.m4s",
                  codecs: "ec-3"
                }
              ]
            }
          }
        }
      });
    }

    if (u.pathname === "/pgc/player/web/v2/playurl" || u.pathname === "/pgc/player/web/playurl") {
      return jsonResp({
        code: 0,
        result: {
          video_info: {
            timelength: 1420000,
            durl: [{ url: "https://upos-sz-mirrorcos.bilivideo.com/bangumi-ep1.mp4" }]
          }
        }
      });
    }

    if (u.pathname === "/x/v1/dm/list.so") {
      const xml = `<?xml version="1.0" encoding="UTF-8"?><i><d p="12.50,1,25,16777215,1700000000,0,abcd1234,100001">前方高能</d><d p="5.20,5,25,16738740,1700000001,0,abcd1235,100002">第一名报道</d></i>`;
      return new Response(xml, { status: 200, headers: { "Content-Type": "application/xml" } });
    }

    if (u.pathname === "/x/v2/history/report") {
      return jsonResp({ code: 0, message: "0", ttl: 1 });
    }

    if (u.pathname === "/x/web-interface/wbi/index/top/feed/rcmd") {
      return jsonResp({
        code: 0,
        data: {
          item: [
            {
              bvid: "BV1Home0001",
              aid: 101,
              cid: 201,
              title: "4K HDR 客厅演示",
              pic: "https://i0.hdslb.com/bfs/archive/home1.jpg",
              duration: 320,
              owner: { name: "影视飓风", mid: 946974 },
              stat: { view: 520000, danmaku: 1200 }
            }
          ]
        }
      });
    }

    if (u.pathname === "/x/web-interface/popular") {
      return jsonResp({
        code: 0,
        data: {
          list: [
            {
              bvid: "BV1Pop0001",
              aid: 102,
              cid: 202,
              title: "全站热门测试片",
              pic: "https://i0.hdslb.com/bfs/archive/pop1.jpg",
              duration: 185,
              owner: { name: "科技美学", mid: 37663924 },
              stat: { view: 890000, danmaku: 4300 }
            }
          ]
        }
      });
    }

    if (u.pathname.includes("/pgc/")) {
      return jsonResp({
        code: 0,
        result: {
          list: [
            {
              season_id: 42001,
              title: "测试番剧第一季",
              cover: "https://i0.hdslb.com/bfs/bangumi/bg1.jpg",
              new_ep: { index_show: "全12话", id: 77001 },
              stat: { view: 1200000 }
            }
          ]
        },
        data: {
          list: [
            {
              season_id: 42001,
              title: "测试番剧第一季",
              cover: "https://i0.hdslb.com/bfs/bangumi/bg1.jpg",
              new_ep: { index_show: "全12话", id: 77001 }
            }
          ]
        }
      });
    }

    if (u.pathname === "/x/web-interface/wbi/search/type" || u.pathname === "/x/web-interface/search/type") {
      return jsonResp({
        code: 0,
        data: {
          result: [
            {
              bvid: "BV1Search01",
              aid: 103,
              cid: 203,
              title: "电影解说 <em class=\"keyword\">4K</em>",
              pic: "//i0.hdslb.com/bfs/archive/search1.jpg",
              author: "木鱼水心",
              mid: 927587,
              duration: "12:30",
              play: 310000
            }
          ]
        }
      });
    }

    if (u.pathname === "/x/passport-login/web/qrcode/generate") {
      return jsonResp({
        code: 0,
        data: {
          url: "https://passport.bilibili.com/h5-app/passport/login/scan?navhide=1&qrcode_key=test_qr_key",
          qrcode_key: "test_qr_key"
        }
      });
    }

    if (u.pathname === "/x/web-interface/view/detail") {
      return jsonResp({
        code: 0,
        data: {
          View: {
            bvid: "BV1Detail01",
            aid: 555,
            cid: 666,
            title: "详情页测试视频",
            desc: "测试简介",
            pic: "https://i0.hdslb.com/bfs/archive/detail.jpg",
            duration: 420,
            owner: { mid: 888, name: "测试UP", face: "https://i0.hdslb.com/bfs/face/up.jpg" },
            stat: { view: 1000, like: 50, coin: 20, favorite: 30, reply: 5, danmaku: 12 },
            pages: [{ cid: 666, page: 1, part: "P1 主片", duration: 420 }]
          },
          Card: { follower: 9999, following: false },
          Related: []
        }
      });
    }

    if (u.pathname === "/x/web-interface/archive/like/triple") {
      return jsonResp({ code: 0, data: { like: true, coin: true, multiply: 2, fav: true } });
    }

    if (u.pathname === "/x/web-interface/card") {
      return jsonResp({
        code: 0,
        data: {
          card: {
            mid: "888",
            name: "测试UP",
            face: "https://i0.hdslb.com/bfs/face/up.jpg",
            sign: "专注 4K 原生测试",
            level_info: { current_level: 6 },
            fans: 9999
          },
          follower: 9999,
          archive_count: 1,
          like_num: 1234,
          following: false
        }
      });
    }

    if (u.pathname === "/x/space/wbi/arc/search") {
      return jsonResp({
        code: 0,
        data: {
          page: { count: 1 },
          list: {
            vlist: [
              {
                bvid: "BV1Up0001",
                title: "UP 投稿作品 1",
                pic: "https://i0.hdslb.com/bfs/archive/up1.jpg",
                length: "05:00",
                play: 2000,
                video_review: 10,
                created: 1700000000
              }
            ]
          }
        }
      });
    }

    return jsonResp({ code: 0, data: {} });
  };
}

function makeTempBiliAppsRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cora_e2e_bili_apps_"));
  fs.symlinkSync(BILI_DIR, path.join(root, "coratvos-bilibili"), "dir");
  return root;
}

// =========================================================================
// F19 — Bilibili cora-react Packaging & Market Sync (T1-F19-01 .. T1-F19-06)
// =========================================================================

test("[F19] T1-F19-01: coratvos-bilibili/app.json conforms to coraos.app.v2 cora-react contract", () => {
  const manifest = readJson(path.join(BILI_DIR, "app.json"));
  assertRequirement(manifest.schema === "coraos.app.v2", "F19", "schema must be coraos.app.v2");
  assertRequirement(manifest.id === "bilibili", "F19", "app id must be bilibili");
  assertRequirement(
    manifest.runtime === "cora-react",
    "F19",
    `expected runtime === "cora-react", got "${manifest.runtime}"`
  );
  assertRequirement(manifest.entry === "dist/bundle.js", "F19", `expected entry === "dist/bundle.js", got "${manifest.entry}"`);
  assertRequirement(manifest.style === "dist/style.css", "F19", `expected style === "dist/style.css", got "${manifest.style}"`);
  assertRequirement(manifest.serverEntry === "server/index.cjs", "F19", "serverEntry must be server/index.cjs");

  const imgHosts = manifest.mediaProxy?.imageHosts || [];
  const mediaHosts = manifest.mediaProxy?.mediaHosts || [];
  const allHosts = [...imgHosts, ...mediaHosts].join(",");
  assertRequirement(allHosts.includes("hdslb.com"), "F19", "mediaProxy must cover hdslb.com");
  assertRequirement(allHosts.includes("bilivideo.com"), "F19", "mediaProxy must cover bilivideo.com");
});

test("[F19] T1-F19-02: built dist/bundle.js & dist/style.css exist and load in Chromium via __CORA_RUNTIME__", async () => {
  const bundlePath = path.join(BILI_DIR, "dist", "bundle.js");
  const stylePath = path.join(BILI_DIR, "dist", "style.css");
  assertRequirement(fs.existsSync(bundlePath) && fs.statSync(bundlePath).size > 0, "F19", "dist/bundle.js missing or empty");
  assertRequirement(fs.existsSync(stylePath) && fs.statSync(stylePath).size > 0, "F19", "dist/style.css missing or empty");

  const appsRoot = makeTempBiliAppsRoot();
  const host = await startIsolatedCrossHost({ extraAppsRoot: appsRoot });
  try {
    const { status, data: json } = await jsonFetch(`${host.baseUrl}/api/apps`);
    assert.equal(status, 200);
    const bili = (json.apps || []).find((a) => a.id === "bilibili");
    assertRequirement(Boolean(bili), "F19", "/api/apps must expose bilibili");
    assertRequirement(bili.runtime === "cora-react", "F19", `expected /api/apps bilibili runtime === "cora-react", got "${bili?.runtime}"`);

    const pyCheck = `
import sys
sys.path.insert(0, ${JSON.stringify(HARNESS_DIR)})
from browser_playwright import PlaywrightSession
with PlaywrightSession() as pw:
    page, errs = pw.open_tv_page(${JSON.stringify(host.baseUrl)})
    res = page.evaluate("""async () => {
      const rt = globalThis.__CORA_RUNTIME__;
      const hasTVP = Boolean(rt && rt.CoraSDK && rt.CoraSDK.TVPlayerViewController);
      const mod = await import('/apps/coratvos-bilibili/dist/bundle.js');
      const m = mod.manifest || mod.default;
      return { hasTVP, id: m?.id, kind: m?.kind, hasEntry: typeof m?.entry === 'function' };
    }""")
    assert res['hasTVP'], '[F19] __CORA_RUNTIME__.CoraSDK.TVPlayerViewController missing'
    assert res['id'] == 'bilibili' and res['kind'] == 'react' and res['hasEntry'], f'[F19] invalid bundle manifest: {res}'
    assert not errs, f'[F19] console/page errors: {errs}'
`;
    await execFileAsync(PYTHON_BIN, ["-c", pyCheck]);
  } finally {
    await host.stop();
    fs.rmSync(appsRoot, { recursive: true, force: true });
  }
});

test("[F19] T1-F19-03: vite.config.ts externalizes TVPlayerViewController & @cora/sdk without bundling duplicate React", () => {
  const viteConfig = fs.readFileSync(path.join(BILI_DIR, "vite.config.ts"), "utf8");
  assertRequirement(
    viteConfig.includes("TVPlayerViewController"),
    "F19",
    "vite.config.ts coraRuntimeExternals must destructure TVPlayerViewController from @cora/sdk"
  );
  assertRequirement(
    viteConfig.includes("src/manifest") || viteConfig.includes("bundle.js"),
    "F19",
    "vite.config.ts build.lib must build src/manifest -> dist/bundle.js"
  );

  const bundlePath = path.join(BILI_DIR, "dist", "bundle.js");
  assertRequirement(fs.existsSync(bundlePath), "F19", "dist/bundle.js must exist to verify externalized runtime");
  const bundleSrc = fs.readFileSync(bundlePath, "utf8");
  assertRequirement(
    bundleSrc.includes("__CORA_RUNTIME__"),
    "F19",
    "dist/bundle.js must reference globalThis.__CORA_RUNTIME__ externals"
  );
  assertRequirement(
    !bundleSrc.includes("react-dom.production.min.js") && !bundleSrc.includes("__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED"),
    "F19",
    "dist/bundle.js must NOT bundle a duplicate copy of React"
  );
});

test("[F19] T1-F19-04: manifest.topShelf / topShelf.js returns valid carousel TopShelfContent", async () => {
  const prevStorage = globalThis.localStorage;
  const prevFetch = globalThis.fetch;
  const mem = new Map();
  globalThis.localStorage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k)
  };
  globalThis.fetch = async (url) => {
    if (String(url).includes("/api/proxy")) {
      return new Response(
        JSON.stringify({
          ok: true,
          status: 200,
          body: JSON.stringify({
            code: 0,
            data: {
              list: [
                {
                  bvid: "BV1TopShelf1",
                  title: "TopShelf 测试视频",
                  desc: "测试描述",
                  pic: "https://i0.hdslb.com/bfs/archive/ts1.jpg",
                  owner: { name: "测试UP" },
                  stat: { view: 120000 }
                }
              ]
            }
          })
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    return new Response("{}", { status: 404 });
  };

  try {
    const mockSdk = {
      NativeBridge: {
        proxyFetch: async (spec) => {
          const r = await globalThis.fetch("/api/proxy", { method: "POST", body: JSON.stringify(spec) });
          return r.json();
        }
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
    };
    globalThis.__CORA_RUNTIME__ = {
      React: require(path.join(MAC_CONTROL_ROOT, "TVWebUI/node_modules/react")),
      ReactDOM: require(path.join(MAC_CONTROL_ROOT, "TVWebUI/node_modules/react-dom")),
      jsxRuntime: require(path.join(MAC_CONTROL_ROOT, "TVWebUI/node_modules/react/jsx-runtime")),
      MotionReact: {},
      CoraSDK: mockSdk
    };

    const topShelfJs = path.join(BILI_DIR, "dist", "topShelf.js");
    const bundleJs = path.join(BILI_DIR, "dist", "bundle.js");
    let content = null;
    if (fs.existsSync(topShelfJs)) {
      const mod = await import(`${pathToFileURL(topShelfJs).href}?t=${Date.now()}`);
      content = await mod.provider.load();
    } else if (fs.existsSync(bundleJs)) {
      const mod = await import(`${pathToFileURL(bundleJs).href}?t=${Date.now()}`);
      const m = mod.manifest || mod.default;
      assertRequirement(typeof m?.topShelf === "function", "F19", "bundle manifest must expose topShelf()");
      const provider = await m.topShelf();
      content = typeof provider?.load === "function" ? await provider.load() : provider;
    } else {
      assertRequirement(false, "F19", "neither dist/topShelf.js nor dist/bundle.js exists");
    }

    assertRequirement(content && content.style === "carousel", "F19", "topShelf must return style: carousel");
    assertRequirement(Array.isArray(content.items) && content.items.length > 0, "F19", "topShelf must return >= 1 item");
    assertRequirement(content.items[0].action?.appId === "bilibili", "F19", "topShelf item action.appId must be bilibili");
  } finally {
    globalThis.localStorage = prevStorage;
    globalThis.fetch = prevFetch;
    delete globalThis.__CORA_RUNTIME__;
  }
});

test("[F19] T1-F19-05: coratvos-market/registry.json synced with coratvos-bilibili & passes validate-registry.mjs", () => {
  const validateScript = path.join(MARKET_DIR, "scripts", "validate-registry.mjs");
  execFileSync("node", [validateScript], { stdio: "pipe" });

  const registry = readJson(path.join(MARKET_DIR, "registry.json"));
  const biliApp = readJson(path.join(BILI_DIR, "app.json"));
  const entry = (registry.apps || []).find((a) => a.id === "bilibili");
  assertRequirement(Boolean(entry), "F19", "registry.json must contain bilibili entry");
  assertRequirement(
    entry.runtime === "cora-react",
    "F19",
    `registry.json bilibili runtime must be "cora-react", got "${entry?.runtime}"`
  );
  assertRequirement(
    entry.version === biliApp.version,
    "F19",
    `registry.json bilibili version (${entry?.version}) must match app.json (${biliApp.version})`
  );
});

test("[F19] T1-F19-06: coratvos-bilibili test suite passes via npm test", () => {
  const pkg = readJson(path.join(BILI_DIR, "package.json"));
  assertRequirement(
    Boolean(pkg.scripts?.test && !pkg.scripts.test.includes("no test specified")),
    "F19",
    "coratvos-bilibili/package.json must define a real test script"
  );
  execFileSync("npm", ["--prefix", BILI_DIR, "test"], { stdio: "pipe" });
});

// =========================================================================
// F20 — Bilibili Server RPC Upgrades (T1-F20-01 .. T1-F20-06)
// =========================================================================

test("[F20] T1-F20-01: playUrl RPC resolves WBI-signed UGC DASH 4K/HDR/Dolby streams via /api/app-rpc/bilibili", async () => {
  const appsRoot = makeTempBiliAppsRoot();
  const upstreamLog = [];
  const host = await startIsolatedCrossHost({ extraAppsRoot: appsRoot });
  try {
    await jsonFetch(`${host.baseUrl}/api/apps`);
    host.server.pluginHost.setElectronBridge({
      sessionFetch: createMockBilibiliFetch(upstreamLog, { loggedIn: true }),
      cookies: makeMockCookieJar([
        { name: "SESSDATA", value: "mock_sessdata", domain: ".bilibili.com" },
        { name: "bili_jct", value: "mock_csrf_jct", domain: ".bilibili.com" }
      ])
    });

    const { status, data: json } = await jsonFetch(`${host.baseUrl}/api/app-rpc/bilibili`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        operation: "playUrl",
        params: { bvid: "BV1Home0001", aid: 101, cid: 201, qn: 120, fnval: 4048 }
      })
    });

    assert.equal(status, 200);
    assertRequirement(json.ok === true, "F20", `playUrl RPC must succeed, got: ${JSON.stringify(json)}`);
    assertRequirement(json.mode === "dash", "F20", `expected mode="dash", got ${json.mode}`);
    assertRequirement(typeof json.videoUrl === "string" && json.videoUrl.includes(".m4s"), "F20", "missing DASH videoUrl");
    assertRequirement(typeof json.audioUrl === "string" && json.audioUrl.includes(".m4s"), "F20", "missing DASH audioUrl");
    assertRequirement(
      Boolean(json.headers?.Referer) && Boolean(json.headers?.["User-Agent"]),
      "F20",
      "playUrl must return Referer & User-Agent headers"
    );
    assertRequirement(Array.isArray(json.qualities) && json.qualities.length > 0, "F20", "playUrl must return qualities[]");

    const playReq = upstreamLog.find((r) => r.pathname === "/x/player/wbi/playurl");
    assertRequirement(Boolean(playReq), "F20", "must call WBI /x/player/wbi/playurl upstream");
    assertRequirement(
      Boolean(playReq?.searchParams?.w_rid) && Boolean(playReq?.searchParams?.wts),
      "F20",
      "playUrl must include WBI signature query params (wts + w_rid)"
    );
  } finally {
    await host.stop();
    fs.rmSync(appsRoot, { recursive: true, force: true });
  }
});

test("[F20] T1-F20-02: playUrl resolves PGC/Bangumi epId stream & MP4 fallback without crash", async () => {
  const appsRoot = makeTempBiliAppsRoot();
  const upstreamLog = [];
  const host = await startIsolatedCrossHost({ extraAppsRoot: appsRoot });
  try {
    await jsonFetch(`${host.baseUrl}/api/apps`);
    host.server.pluginHost.setElectronBridge({
      sessionFetch: createMockBilibiliFetch(upstreamLog, { loggedIn: true, mp4Only: true }),
      cookies: makeMockCookieJar([{ name: "SESSDATA", value: "mock_sess", domain: ".bilibili.com" }])
    });

    const { status, data: json } = await jsonFetch(`${host.baseUrl}/api/app-rpc/bilibili`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        operation: "playUrl",
        params: { epId: 12345, cid: 67890 }
      })
    });

    assert.equal(status, 200);
    assertRequirement(json.ok === true, "F20", `PGC MP4 playUrl failed: ${JSON.stringify(json)}`);
    assertRequirement(json.mode === "mp4", "F20", `expected mode="mp4", got ${json.mode}`);
    assertRequirement(typeof json.videoUrl === "string" && json.videoUrl.endsWith(".mp4"), "F20", "expected MP4 videoUrl");
    assertRequirement(!json.audioUrl, "F20", "MP4 fallback must not fabricate invalid audioUrl");
  } finally {
    await host.stop();
    fs.rmSync(appsRoot, { recursive: true, force: true });
  }
});

test("[F20] T1-F20-03: danmaku RPC parses XML danmaku into structured timeSec/mode/colorHex/text items", async () => {
  const appsRoot = makeTempBiliAppsRoot();
  const upstreamLog = [];
  const host = await startIsolatedCrossHost({ extraAppsRoot: appsRoot });
  try {
    await jsonFetch(`${host.baseUrl}/api/apps`);
    host.server.pluginHost.setElectronBridge({
      sessionFetch: createMockBilibiliFetch(upstreamLog),
      cookies: makeMockCookieJar()
    });

    const { status, data: json } = await jsonFetch(`${host.baseUrl}/api/app-rpc/bilibili`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operation: "danmaku", params: { cid: 67890, segmentIndex: 1 } })
    });

    assert.equal(status, 200);
    assertRequirement(json.ok === true, "F20", `danmaku RPC failed: ${JSON.stringify(json)}`);
    assertRequirement(Array.isArray(json.items) && json.items.length === 2, "F20", "expected 2 parsed danmaku items");
    const texts = json.items.map((i) => i.text);
    assertRequirement(texts.includes("前方高能") && texts.includes("第一名报道"), "F20", "parsed danmaku text mismatch");
    const first = json.items[0];
    assertRequirement(
      typeof first.timeSec === "number" &&
        typeof first.mode === "number" &&
        typeof first.colorHex === "string" &&
        first.colorHex.startsWith("#"),
      "F20",
      `danmaku item shape invalid: ${JSON.stringify(first)}`
    );
    assertRequirement(json.items[0].timeSec <= json.items[1].timeSec, "F20", "danmaku items should be sorted by timeSec");
  } finally {
    await host.stop();
    fs.rmSync(appsRoot, { recursive: true, force: true });
  }
});

test("[F20] T1-F20-04: reportProgress posts heartbeat with CSRF bili_jct", async () => {
  const appsRoot = makeTempBiliAppsRoot();
  const upstreamLog = [];
  const host = await startIsolatedCrossHost({ extraAppsRoot: appsRoot });
  try {
    await jsonFetch(`${host.baseUrl}/api/apps`);
    host.server.pluginHost.setElectronBridge({
      sessionFetch: createMockBilibiliFetch(upstreamLog, { loggedIn: true }),
      cookies: makeMockCookieJar([
        { name: "SESSDATA", value: "s_123", domain: ".bilibili.com" },
        { name: "bili_jct", value: "csrf_xyz", domain: ".bilibili.com" }
      ])
    });

    const { status, data: json } = await jsonFetch(`${host.baseUrl}/api/app-rpc/bilibili`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operation: "reportProgress", params: { aid: 111, cid: 222, progressSec: 95 } })
    });

    assert.equal(status, 200);
    assertRequirement(json.ok === true, "F20", `reportProgress failed: ${JSON.stringify(json)}`);
    const postReq = upstreamLog.find((r) => r.pathname === "/x/v2/history/report" && r.method === "POST");
    assertRequirement(Boolean(postReq), "F20", "reportProgress must POST /x/v2/history/report");
    const form = new URLSearchParams(postReq?.body || "");
    assertRequirement(form.get("aid") === "111" && form.get("cid") === "222", "F20", "aid/cid mismatch in reportProgress");
    assertRequirement(form.get("progress") === "95" && form.get("csrf") === "csrf_xyz", "F20", "progress/csrf mismatch");
  } finally {
    await host.stop();
    fs.rmSync(appsRoot, { recursive: true, force: true });
  }
});

test("[F20] T1-F20-05: browse & search RPCs (homeFeed, popularFeed, bangumiFeed, searchVideos) return normalized items", async () => {
  const appsRoot = makeTempBiliAppsRoot();
  const upstreamLog = [];
  const host = await startIsolatedCrossHost({ extraAppsRoot: appsRoot });
  try {
    await jsonFetch(`${host.baseUrl}/api/apps`);
    host.server.pluginHost.setElectronBridge({
      sessionFetch: createMockBilibiliFetch(upstreamLog),
      cookies: makeMockCookieJar()
    });

    for (const [op, params] of [
      ["homeFeed", { page: 1, freshIdx: 0 }],
      ["popularFeed", { page: 1, pageSize: 20 }],
      ["bangumiFeed", { page: 1, type: 1 }],
      ["searchVideos", { keyword: "4K", page: 1, order: "totalrank" }]
    ]) {
      const { status, data: json } = await jsonFetch(`${host.baseUrl}/api/app-rpc/bilibili`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operation: op, params })
      });
      assert.equal(status, 200);
      assertRequirement(json.ok === true, "F20", `${op} failed: ${JSON.stringify(json)}`);
      assertRequirement(Array.isArray(json.items) && json.items.length > 0, "F20", `${op} returned empty items`);
      const first = json.items[0];
      assertRequirement(Boolean(first.title) && Boolean(first.cover), "F20", `${op} item missing title/cover`);
    }
  } finally {
    await host.stop();
    fs.rmSync(appsRoot, { recursive: true, force: true });
  }
});

test("[F20] T1-F20-06: preserved legacy RPCs (qrGenerate, videoDetail, tripleVideo, upSpace) remain intact", async () => {
  const appsRoot = makeTempBiliAppsRoot();
  const upstreamLog = [];
  const host = await startIsolatedCrossHost({ extraAppsRoot: appsRoot });
  try {
    await jsonFetch(`${host.baseUrl}/api/apps`);
    host.server.pluginHost.setElectronBridge({
      sessionFetch: createMockBilibiliFetch(upstreamLog, { loggedIn: true }),
      cookies: makeMockCookieJar([
        { name: "SESSDATA", value: "s_123", domain: ".bilibili.com" },
        { name: "bili_jct", value: "csrf_xyz", domain: ".bilibili.com" }
      ])
    });

    const qr = await jsonFetch(`${host.baseUrl}/api/app-rpc/bilibili`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operation: "qrGenerate", params: {} })
    });
    assertRequirement(qr.data?.ok === true && Boolean(qr.data?.url) && Boolean(qr.data?.qrcodeKey), "F20", "qrGenerate regression");

    const detail = await jsonFetch(`${host.baseUrl}/api/app-rpc/bilibili`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operation: "videoDetail", params: { bvid: "BV1Detail01" } })
    });
    assertRequirement(detail.data?.ok === true && Boolean(detail.data?.video?.bvid), "F20", "videoDetail regression");

    const triple = await jsonFetch(`${host.baseUrl}/api/app-rpc/bilibili`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operation: "tripleVideo", params: { bvid: "BV1Detail01", aid: 555 } })
    });
    assertRequirement(triple.data?.ok === true && triple.data?.like === true, "F20", "tripleVideo regression");

    const up = await jsonFetch(`${host.baseUrl}/api/app-rpc/bilibili`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operation: "upSpace", params: { mid: 888 } })
    });
    assertRequirement(up.data?.ok === true && up.data?.profile?.mid === 888, "F20", "upSpace regression");
  } finally {
    await host.stop();
    fs.rmSync(appsRoot, { recursive: true, force: true });
  }
});

// =========================================================================
// F21 — Bilibili Native React UI & <TVPlayerViewController /> (T1-F21-01..06)
// =========================================================================

async function runBilibiliBrowserTest(testName, pyBody) {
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

MOCK_APP_RPC = {
    "userProfile": {"ok": True, "loggedIn": False},
    "homeFeed": {
        "ok": True,
        "heroItems": [{"id": "BV1Test01", "bvid": "BV1Test01", "aid": 11, "cid": 22, "url": "https://www.bilibili.com/video/BV1Test01", "title": "精选4K演示", "cover": "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>", "backdrop": "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>", "author": "影视飓风", "mid": 888, "duration": "04:00", "view": 50000}],
        "shelves": [{"id": "rcmd", "title": "为你推荐", "cardAspect": "16:9", "items": [{"id": "BV1Test01", "bvid": "BV1Test01", "aid": 11, "cid": 22, "url": "https://www.bilibili.com/video/BV1Test01", "title": "精选4K演示", "cover": "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>", "backdrop": "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>", "author": "影视飓风", "mid": 888, "duration": "04:00", "view": 50000}]}],
        "items": [{"id": "BV1Test01", "bvid": "BV1Test01", "aid": 11, "cid": 22, "url": "https://www.bilibili.com/video/BV1Test01", "title": "精选4K演示", "cover": "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>", "backdrop": "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>", "author": "影视飓风", "mid": 888, "duration": "04:00", "view": 50000}]
    },
    "popularFeed": {"ok": True, "items": [{"id": "BV1Pop01", "bvid": "BV1Pop01", "aid": 12, "cid": 23, "url": "https://www.bilibili.com/video/BV1Pop01", "title": "热门排行第一", "cover": "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>", "backdrop": "", "author": "科技美学", "mid": 889, "duration": "06:10", "view": 90000}], "hasMore": False},
    "bangumiFeed": {
        "ok": True,
        "heroItems": [{"id": "ep77001", "bvid": "BV1Bgm01", "epId": "77001", "aid": 13, "cid": 24, "url": "https://www.bilibili.com/bangumi/play/ep77001", "title": "测试番剧第一季", "cover": "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>", "backdrop": "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>", "author": "番剧频道", "mid": 1, "duration": "24:00"}],
        "shelves": [{"id": "anime", "title": "热播番剧 TOP", "cardAspect": "2:3", "items": [{"id": "ep77001", "bvid": "BV1Bgm01", "epId": "77001", "aid": 13, "cid": 24, "url": "https://www.bilibili.com/bangumi/play/ep77001", "title": "测试番剧第一季", "cover": "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>", "backdrop": "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>", "author": "番剧频道", "mid": 1, "duration": "24:00"}]}],
        "items": [{"id": "ep77001", "bvid": "BV1Bgm01", "epId": "77001", "aid": 13, "cid": 24, "url": "https://www.bilibili.com/bangumi/play/ep77001", "title": "测试番剧第一季", "cover": "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>", "backdrop": "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>", "author": "番剧频道", "mid": 1, "duration": "24:00"}]
    },
    "searchVideos": {"ok": True, "items": [{"id": "BV1Src01", "bvid": "BV1Src01", "aid": 14, "cid": 25, "url": "https://www.bilibili.com/video/BV1Src01", "title": "电影搜索命中项", "cover": "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>", "backdrop": "", "author": "木鱼水心", "mid": 927587, "duration": "12:30"}]},
    "qrGenerate": {"ok": True, "url": "https://passport.bilibili.com/scan?k=1", "qrcodeKey": "qr_k1"},
    "qrPoll": {"ok": True, "status": 0, "loggedIn": True, "user": {"uname": "MockTVUser", "mid": 10001}},
    "videoDetail": {
        "ok": True,
        "kind": "ugc",
        "loggedIn": True,
        "video": {
            "bvid": "BV1Test01",
            "aid": 11,
            "cid": 22,
            "url": "https://www.bilibili.com/video/BV1Test01",
            "title": "精选4K演示",
            "desc": "详情简介",
            "cover": "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>",
            "backdrop": "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>",
            "pubdate": 1700000000,
            "duration": "04:00",
            "tname": "数码",
            "tags": ["4K", "HDR"],
            "stat": {"view": 50000, "danmaku": 120, "reply": 2, "favorite": 30, "coin": 50, "share": 10, "like": 100}
        },
        "relation": {"liked": False, "coinCount": 0, "favorited": False, "following": False},
        "owner": {"mid": 888, "name": "影视飓风", "avatar": "", "sign": "无限进步", "fans": 1000000, "archiveCount": 200, "likeNum": 500000, "following": False},
        "episodes": [
            {"id": "p1", "bvid": "BV1Test01", "aid": 11, "cid": 22, "page": 1, "badge": "P1", "title": "P1 主片", "url": "https://www.bilibili.com/video/BV1Test01?p=1", "duration": "04:00", "active": True},
            {"id": "p2", "bvid": "BV1Test01", "aid": 11, "cid": 29, "page": 2, "badge": "P2", "title": "P2 幕后", "url": "https://www.bilibili.com/video/BV1Test01?p=2", "duration": "02:00", "active": False}
        ],
        "comments": [
            {"id": "1", "user": "观众甲", "mid": 201, "avatar": "", "level": 5, "message": "画质太棒了", "likeCount": 18, "ctime": 1700000000, "subCount": 1, "subReplies": [{"id": "2", "user": "观众乙", "avatar": "", "message": "同感", "likeCount": 3}]}
        ],
        "totalComments": 1,
        "related": [{"id": "BV1Rel01", "bvid": "BV1Rel01", "url": "https://www.bilibili.com/video/BV1Rel01", "title": "相关推荐视频", "cover": "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>", "backdrop": "", "author": "推荐UP", "duration": "05:00"}]
    },
    "upSpace": {"ok": True, "profile": {"mid": 888, "name": "影视飓风", "avatar": "", "sign": "无限进步", "fans": 1000000, "archiveCount": 200, "likeNum": 500000, "following": False}, "videos": [{"id": "BV1Up01", "bvid": "BV1Up01", "url": "https://www.bilibili.com/video/BV1Up01", "title": "UP主代表作", "cover": "", "backdrop": ""}]},
    "playUrl": {"ok": True, "mode": "dash", "cid": 22, "aid": 11, "bvid": "BV1Test01", "videoUrl": "https://upos.bilivideo.com/v4k.m4s", "audioUrl": "https://upos.bilivideo.com/a4k.m4s", "headers": {"Referer": "https://www.bilibili.com/", "User-Agent": "CoraOS/3.1.6"}, "qualities": [{"qn": 120, "label": "4K 超清"}, {"qn": 80, "label": "1080P"}], "currentQn": 120, "duration": 240},
    "danmaku": {"ok": True, "items": [{"id": "d1", "timeSec": 1.0, "mode": 1, "fontSize": 25, "colorHex": "#FFFFFF", "text": "测试弹幕Alpha"}]},
    "tripleVideo": {"ok": True, "like": True, "coin": True, "fav": True},
    "followUser": {"ok": True, "following": True},
    "reportProgress": {"ok": True}
}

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

    # Launch bilibili directly on HomeScreen
    card = page.locator("text=哔哩哔哩").first
    card.wait_for(timeout=8000)
    card.click()
    page.wait_for_timeout(600)
${pyBody}
    assert not errs, f"[F21] browser errors: {errs}"
`;
    await execFileAsync(PYTHON_BIN, ["-c", script]);
  } finally {
    await host.stop();
    fs.rmSync(appsRoot, { recursive: true, force: true });
  }
}

test("[F21] T1-F21-01: 10-ft channel tabs (精选/热门/番剧/动态/历史) render browse grid & switch RPC feeds", async () => {
  await runBilibiliBrowserTest(
    "T1-F21-01",
    `
    body_text = page.locator("body").inner_text()
    for tab in ["精选", "热门", "番剧", "动态", "历史"]:
        assert tab in body_text, f"[F21] missing Bilibili channel tab: {tab}"
    page.locator("text=热门").first.click()
    page.wait_for_timeout(350)
    assert "热门排行第一" in page.locator("body").inner_text(), "[F21] popularFeed did not render"
    page.locator("text=番剧").first.click()
    page.wait_for_timeout(350)
    assert "测试番剧第一季" in page.locator("body").inner_text(), "[F21] bangumiFeed did not render"
    `
  );
});

test("[F21] T1-F21-02: Bilibili search triggers phone-linked input without 4x10 OSK and renders searchVideos results", async () => {
  await runBilibiliBrowserTest(
    "T1-F21-02",
    `
    page.locator("text=搜索").first.click()
    page.wait_for_timeout(300)
    inp = page.locator("input").first
    inp.focus()
    page.wait_for_timeout(150)
    assert page.locator(".tv-osk-grid, [data-testid='tv-osk']").count() == 0, "[F21] 4x10 OSK must NOT render"
    inp.fill("电影")
    inp.press("Enter")
    page.wait_for_timeout(400)
    assert "电影搜索命中项" in page.locator("body").inner_text(), "[F21] searchVideos result not rendered"
    `
  );
});

test("[F21] T1-F21-03: QR login modal renders QRCodeSVG & updates state upon qrPoll success", async () => {
  await runBilibiliBrowserTest(
    "T1-F21-03",
    `
    page.locator("text=/登录|扫码登录/").first.click()
    page.wait_for_timeout(500)
    svg_count = page.locator("svg").count()
    assert svg_count > 0, "[F21] QRCodeSVG not rendered in login modal"
    page.wait_for_timeout(2500)
    assert any(c["op"] == "qrGenerate" for c in rpc_calls), "[F21] qrGenerate not invoked"
    assert any(c["op"] == "qrPoll" for c in rpc_calls), "[F21] qrPoll not invoked"
    `
  );
});

test("[F21] T1-F21-04: Cinematic video detail page, comments, triple & UP Space navigation", async () => {
  await runBilibiliBrowserTest(
    "T1-F21-04",
    `
    page.locator("button:visible:has-text('视频详情')").first.click()
    page.wait_for_timeout(500)
    txt = page.locator("body").inner_text()
    assert "详情简介" in txt and "画质太棒了" in txt, "[F21] detail description/comments missing"
    page.locator(".bili-up-card:visible").first.click()
    page.wait_for_timeout(400)
    assert "UP主代表作" in page.locator("body").inner_text() or any(c["op"] == "upSpace" for c in rpc_calls), "[F21] UP Space failed to open"
    `
  );
});

test("[F21] T1-F21-05: Player mounts <TVPlayerViewController /> with DASH audioUrl & headers", async () => {
  await runBilibiliBrowserTest(
    "T1-F21-05",
    `
    page.locator("button:visible:has-text('视频详情')").first.click()
    page.wait_for_timeout(400)
    page.locator("button:visible:has-text('立即播放')").first.click()
    page.wait_for_timeout(500)
    open_msgs = page.evaluate("() => window.__CORA_SPY__.ofType('nativePlayer.open')")
    assert len(open_msgs) > 0, "[F21] nativePlayer.open was not called"
    last = open_msgs[-1]
    assert "v4k.m4s" in str(last.get("url", "")), f"[F21] missing DASH videoUrl: {last}"
    assert "a4k.m4s" in str(last.get("audioUrl", "")), f"[F21] missing DASH audioUrl: {last}"
    hdrs = last.get("headers", {})
    assert hdrs.get("Referer") and hdrs.get("User-Agent"), f"[F21] missing Referer/User-Agent headers: {last}"
    `
  );
});

test("[F21] T1-F21-06: overlaySlot danmaku, quickActions (half-screen/quality/triple) & extraTabs (parts/related)", async () => {
  await runBilibiliBrowserTest(
    "T1-F21-06",
    `
    page.locator("button:visible:has-text('视频详情')").first.click()
    page.wait_for_timeout(400)
    page.locator("button:visible:has-text('立即播放')").first.click()
    page.wait_for_timeout(400)
    page.evaluate("() => window.__CORA_SPY__.emitPlayerTick({isActive:true,isPlaying:true,isBuffering:false,currentTime:1.2,duration:240,playbackRate:1,isBoosting2x:false,audioTracks:[],selectedAudioTrack:0})")
    page.wait_for_timeout(200)
    assert "测试弹幕Alpha" in page.locator("body").inner_text(), "[F21] overlaySlot danmaku cue not rendered at timeSec"
    page.keyboard.press("ArrowDown")
    page.wait_for_timeout(300)
    txt = page.locator("body").inner_text()
    assert "P2 幕后" in txt or "分P" in txt, "[F21] extraTabs parts missing in drawer"
    assert "相关推荐" in txt, "[F21] extraTabs related recommendations missing in drawer"
    `
  );
});
