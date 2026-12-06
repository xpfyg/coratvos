import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { LocalControlServer } from "../dist/server/controlServer.js";
import { AerialCacheManager } from "../dist/system/aerialCache.js";

function httpRequest(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const bodyStr = opts.body ? JSON.stringify(opts.body) : null;
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method: opts.method || "GET",
        headers: {
          ...(bodyStr ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(bodyStr) } : {}),
          ...(opts.headers || {})
        }
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const buf = Buffer.concat(chunks);
          const text = buf.toString("utf8");
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            /* binary */
          }
          resolve({ status: res.statusCode, headers: res.headers, buf, text, json });
        });
      }
    );
    req.on("error", reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

function startRangeMediaServer(payloadBuf, opts = {}) {
  let requests = [];
  const server = http.createServer(async (req, res) => {
    requests.push({ url: req.url, range: req.headers.range || null });
    const rangeHdr = req.headers.range;
    const total = payloadBuf.length;

    if (opts.chunkedDelayMs) {
      res.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": total, "Accept-Ranges": "bytes" });
      const mid = Math.floor(total / 2);
      res.write(payloadBuf.subarray(0, mid));
      await new Promise((r) => setTimeout(r, opts.chunkedDelayMs));
      if (!res.destroyed) {
        res.end(payloadBuf.subarray(mid));
      }
      return;
    }

    if (rangeHdr) {
      const m = /^bytes=(\d+)-(\d*)$/i.exec(String(rangeHdr));
      if (!m) {
        res.writeHead(416, { "Content-Range": `bytes */${total}` });
        res.end();
        return;
      }
      const start = Number.parseInt(m[1], 10);
      const end = m[2] ? Math.min(total - 1, Number.parseInt(m[2], 10)) : total - 1;
      if (start >= total || start > end) {
        res.writeHead(416, { "Content-Range": `bytes */${total}` });
        res.end();
        return;
      }
      const chunk = payloadBuf.subarray(start, end + 1);
      res.writeHead(206, {
        "Content-Type": "video/mp4",
        "Content-Range": `bytes ${start}-${end}/${total}`,
        "Content-Length": chunk.length,
        "Accept-Ranges": "bytes"
      });
      res.end(chunk);
      return;
    }

    res.writeHead(200, {
      "Content-Type": "video/mp4",
      "Content-Length": total,
      "Accept-Ranges": "bytes"
    });
    res.end(payloadBuf);
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        requests,
        close: () => new Promise((r) => server.close(() => r()))
      });
    });
  });
}

describe("F8 AerialCacheManager & ControlServer /api/screensaver/* endpoints", () => {
  it("skips downloading on compact memory tier (<=4GB)", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cora-aerial-compact-"));
    try {
      let fetchCalls = 0;
      const mgr = new AerialCacheManager({
        userDataDir: tmpRoot,
        getMemoryTier: () => "compact",
        isIdle: () => true,
        catalog: [
          { id: "test-1", kicker: "AERIAL", title: "Test 1", subtitle: "4K", url: "http://127.0.0.1:9999/a.mp4" }
        ],
        fetchFn: async () => {
          fetchCalls++;
          throw new Error("should not fetch");
        }
      });

      const res = mgr.refreshCache();
      await res.promise;
      assert.equal(res.started, false);
      assert.equal(res.skippedReason, "compact_memory_tier");
      assert.equal(fetchCalls, 0);
      assert.equal(mgr.listAerials().memoryTier, "compact");
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("aborts active download on pauseForActivity leaving .part intact and resumes via Range 206 when idle", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cora-aerial-resume-"));
    const payload = Buffer.alloc(64 * 1024, 0x41);
    payload.write("FTYPMP4TEST", 0);

    let callCount = 0;
    const srv = await startRangeMediaServer(payload, { chunkedDelayMs: 0 });
    // Custom server that stalls after first chunk on first request, then supports Range on second request
    const receivedRanges = [];
    const customSrv = http.createServer((req, res) => {
      callCount++;
      receivedRanges.push(req.headers.range || null);
      if (callCount === 1) {
        res.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": payload.length, "Accept-Ranges": "bytes" });
        res.write(payload.subarray(0, 16 * 1024));
        // Hold connection open until client aborts
        return;
      }
      const m = /^bytes=(\d+)-$/i.exec(String(req.headers.range || ""));
      if (m) {
        const start = Number.parseInt(m[1], 10);
        const chunk = payload.subarray(start);
        res.writeHead(206, {
          "Content-Type": "video/mp4",
          "Content-Range": `bytes ${start}-${payload.length - 1}/${payload.length}`,
          "Content-Length": chunk.length,
          "Accept-Ranges": "bytes"
        });
        res.end(chunk);
        return;
      }
      res.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": payload.length });
      res.end(payload);
    });
    await new Promise((r) => customSrv.listen(0, "127.0.0.1", r));
    const port = customSrv.address().port;

    try {
      await srv.close();
      let idle = false;
      const mgr = new AerialCacheManager({
        userDataDir: tmpRoot,
        getMemoryTier: () => "standard",
        isIdle: () => idle,
        getDiskFreeBytes: () => 50 * 1024 * 1024 * 1024,
        catalog: [
          { id: "iceland-fjord", kicker: "AERIAL", title: "Iceland", subtitle: "4K", url: `http://127.0.0.1:${port}/a.mp4` }
        ],
        fetchFn: fetch
      });

      // Not idle -> skipped
      const skipRes = mgr.refreshCache();
      await skipRes.promise;
      assert.equal(skipRes.started, false);
      assert.equal(skipRes.skippedReason, "not_idle");

      // Idle -> start download, wait for partial bytes, then pauseForActivity
      idle = true;
      const pass1 = mgr.refreshCache();
      assert.equal(pass1.started, true);
      const partPath = path.join(mgr.cacheDir, "iceland-fjord.mp4.part");
      for (let i = 0; i < 40; i++) {
        if (fs.existsSync(partPath) && fs.statSync(partPath).size >= 16 * 1024) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.ok(fs.existsSync(partPath), ".part file should exist");
      assert.ok(fs.statSync(partPath).size >= 16 * 1024);

      idle = false;
      mgr.pauseForActivity("dlna_cast");
      await pass1.promise;

      // .part should still exist and final .mp4 should not exist yet
      const finalPath = path.join(mgr.cacheDir, "iceland-fjord.mp4");
      assert.equal(fs.existsSync(partPath), true);
      assert.equal(fs.existsSync(finalPath), false);
      // Activity pause should NOT falsely flag weak network
      assert.equal(mgr.lowBandwidthHint, false);

      // Resume when idle -> sends Range header and completes file
      idle = true;
      const pass2 = mgr.refreshCache();
      await pass2.promise;

      assert.equal(fs.existsSync(finalPath), true);
      assert.equal(fs.existsSync(partPath), false);
      assert.deepEqual(fs.readFileSync(finalPath), payload);
      assert.match(String(receivedRanges[1]), /^bytes=\d+-$/);

      const list = mgr.listAerials();
      assert.equal(list.cachedCount, 1);
      assert.equal(list.items[0].ready, true);
      assert.equal(list.items[0].cached, true);
      assert.equal(list.items[0].videoUrl, "/api/screensaver/video?id=iceland-fjord");
    } finally {
      await new Promise((r) => customSrv.close(() => r()));
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("enforces maxCacheBytes and minFreeDiskBytes budgets and handles offline errors safely", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cora-aerial-budget-"));
    const payload = Buffer.alloc(10 * 1024, 0x55);
    const srv = await startRangeMediaServer(payload);

    try {
      // 1. maxCacheBytes smaller than payload -> skips second / stays within budget
      const mgrBudget = new AerialCacheManager({
        userDataDir: tmpRoot,
        getMemoryTier: () => "standard",
        isIdle: () => true,
        maxCacheBytes: 4 * 1024,
        minFreeDiskBytes: 1024,
        getDiskFreeBytes: () => 100 * 1024 * 1024,
        catalog: [
          { id: "scene-big", kicker: "AERIAL", title: "Big", subtitle: "4K", url: `${srv.baseUrl}/big.mp4` }
        ],
        fetchFn: fetch
      });
      const r1 = mgrBudget.refreshCache();
      await r1.promise;
      assert.equal(mgrBudget.listAerials().stats.cachedCount, 0);

      // 2. minFreeDiskBytes guard -> skips when free disk below threshold
      const mgrLowDisk = new AerialCacheManager({
        userDataDir: tmpRoot,
        getMemoryTier: () => "standard",
        isIdle: () => true,
        minFreeDiskBytes: 2 * 1024 * 1024 * 1024,
        getDiskFreeBytes: () => 100 * 1024 * 1024,
        catalog: [{ id: "scene-off", kicker: "AERIAL", title: "Off", subtitle: "4K", url: "http://127.0.0.1:1/off.mp4" }],
        fetchFn: fetch
      });
      const rLowDisk = mgrLowDisk.refreshCache();
      await rLowDisk.promise;
      assert.equal(rLowDisk.started, false);
      assert.equal(rLowDisk.skippedReason, "insufficient_disk_space");

      // 3. Offline fetch failure -> does not throw, marks networkOnline = false & lowBandwidthHint = true
      const mgrOffline = new AerialCacheManager({
        userDataDir: tmpRoot,
        getMemoryTier: () => "standard",
        isIdle: () => true,
        minFreeDiskBytes: 1024,
        getDiskFreeBytes: () => 100 * 1024 * 1024,
        catalog: [{ id: "scene-off", kicker: "AERIAL", title: "Off", subtitle: "4K", url: "http://127.0.0.1:1/off.mp4" }],
        fetchFn: async () => {
          throw new Error("fetch failed: ECONNREFUSED");
        }
      });
      const r2 = mgrOffline.refreshCache();
      await r2.promise;
      assert.equal(mgrOffline.lowBandwidthHint, true);
      assert.equal(mgrOffline.networkOnline, false);
    } finally {
      await srv.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("scans local/NAS video dirs safely, rejects protected roots, and streams 206 Partial Content without traversal", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cora-aerial-server-"));
    const mediaDir = path.join(tmpRoot, "nas_aerials");
    const outsideDir = path.join(tmpRoot, "outside");
    fs.mkdirSync(mediaDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    const sampleBytes = Buffer.from("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ");
    fs.writeFileSync(path.join(mediaDir, "alps-4k.mp4"), sampleBytes);
    fs.writeFileSync(path.join(mediaDir, "fjord.mov"), Buffer.from("MOVDATA"));
    fs.writeFileSync(path.join(mediaDir, ".hidden.mp4"), Buffer.from("HIDDEN"));
    fs.writeFileSync(path.join(mediaDir, "notes.txt"), Buffer.from("TEXT"));
    const outsideSecret = path.join(outsideDir, "secret.mp4");
    fs.writeFileSync(outsideSecret, Buffer.from("SECRET"));
    try {
      fs.symlinkSync(outsideSecret, path.join(mediaDir, "escape.mp4"));
    } catch {
      /* ignore if platform restricts symlinks */
    }

    const server = new LocalControlServer({
      remoteWebRoot: tmpRoot,
      tvWebUIRoot: tmpRoot,
      gamesRoot: tmpRoot,
      userDataDir: tmpRoot
    });
    if (server.mdnsResponder) {
      server.mdnsResponder.rebindResponders = () => {};
      server.mdnsResponder.scheduleGratuitousAnnouncements = () => {};
    }

    try {
      server.aerialCache.setDirs(["/", "/etc", mediaDir]);
      const port = await server.start(19750);

      const listRes = await httpRequest(`http://127.0.0.1:${port}/api/screensaver/aerials`);
      assert.equal(listRes.status, 200);
      assert.equal(listRes.json.ok, true);
      const localItems = listRes.json.items.filter((it) => it.source === "local-dir");
      assert.equal(localItems.length, 2);
      assert.ok(localItems.some((it) => it.mime === "video/mp4"));
      assert.ok(localItems.some((it) => it.mime === "video/quicktime"));
      assert.ok(!localItems.some((it) => it.title.includes("hidden") || it.title.includes("escape")));

      const mp4Item = localItems.find((it) => it.mime === "video/mp4");
      assert.ok(mp4Item.id.startsWith("local_"));

      // Range 206 streaming check
      const rangeRes = await httpRequest(`http://127.0.0.1:${port}${mp4Item.videoUrl}`, {
        headers: { Range: "bytes=10-19" }
      });
      assert.equal(rangeRes.status, 206);
      assert.equal(rangeRes.headers["content-range"], `bytes 10-19/${sampleBytes.length}`);
      assert.equal(rangeRes.text, "ABCDEFGHIJ");

      // HEAD check
      const headRes = await httpRequest(`http://127.0.0.1:${port}${mp4Item.videoUrl}`, { method: "HEAD" });
      assert.equal(headRes.status, 200);
      assert.equal(Number(headRes.headers["content-length"]), sampleBytes.length);

      // Traversal / unknown ID rejection
      const bad1 = await httpRequest(`http://127.0.0.1:${port}/api/screensaver/video?id=../../etc/passwd`);
      assert.equal(bad1.status, 404);
      const bad2 = await httpRequest(`http://127.0.0.1:${port}/api/screensaver/video?id=unknown_id`);
      assert.equal(bad2.status, 404);

      // Clear aerial cache endpoint
      fs.writeFileSync(path.join(server.aerialCache.cacheDir, "dummy.mp4"), Buffer.from("12345"));
      const clearRes = await httpRequest(`http://127.0.0.1:${port}/api/system/cache/clear`, {
        method: "POST",
        body: { target: "aerial" }
      });
      assert.equal(clearRes.status, 200);
      assert.equal(clearRes.json.ok, true);
      assert.ok(clearRes.json.freedBytes >= 5);
    } finally {
      server.stop();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("resets lowBandwidthHint after a healthy refreshCache pass", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cora-aerial-reset-"));
    const payload = Buffer.alloc(4096, 0x33);
    const srv = await startRangeMediaServer(payload);
    try {
      let failOnce = true;
      const mgr = new AerialCacheManager({
        userDataDir: tmpRoot,
        getMemoryTier: () => "standard",
        isIdle: () => true,
        minFreeDiskBytes: 1024,
        getDiskFreeBytes: () => 100 * 1024 * 1024,
        catalog: [{ id: "scene-ok", kicker: "AERIAL", title: "OK", subtitle: "4K", url: `${srv.baseUrl}/ok.mp4` }],
        fetchFn: async (url, init) => {
          if (failOnce) {
            failOnce = false;
            return new Response("err", { status: 503 });
          }
          return fetch(url, init);
        }
      });

      await mgr.refreshCache().promise;
      assert.equal(mgr.lowBandwidthHint, true);

      await mgr.refreshCache().promise;
      assert.equal(mgr.lowBandwidthHint, false);

      // Even if lowBandwidthHint was toggled true externally, a cached-all pass resets it
      mgr.lowBandwidthHint = true;
      await mgr.refreshCache().promise;
      assert.equal(mgr.lowBandwidthHint, false);
    } finally {
      await srv.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
