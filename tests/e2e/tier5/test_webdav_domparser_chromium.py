#!/usr/bin/env python3.13
"""Tier 5 Real Chromium DOMParser Regression Test for WebDAV XML & Percent-Encoding (Finding 1)."""

from __future__ import annotations

import subprocess
import sys
import unittest
from pathlib import Path

from playwright.sync_api import sync_playwright

HARNESS_DIR = str(Path(__file__).resolve().parents[1] / "harness")
if HARNESS_DIR not in sys.path:
    sys.path.insert(0, HARNESS_DIR)

from browser_playwright import find_chromium_executable

REPO_ROOT = Path(__file__).resolve().parents[3]
WEBDAV_TS = REPO_ROOT / "TVWebUI" / "src" / "system-apps" / "nas-cinema" / "services" / "webdavClient.ts"
ESBUILD_BIN = REPO_ROOT / "TVWebUI" / "node_modules" / ".bin" / "esbuild"
SDK_INDEX = REPO_ROOT / "TVWebUI" / "src" / "sdk" / "index.ts"


class TestWebDAVChromiumDOMParser(unittest.TestCase):
    def test_t5_adv_06_webdav_chromium_domparser_finding1(self) -> None:
        """[T5-ADV-06] [F17] Real Chromium DOMParser handles raw % and rejects HTML/truncated/<parsererror> WebDAV responses."""
        chromium_bin = find_chromium_executable()
        if not chromium_bin:
            self.fail("Chromium executable not found for Tier 5 DOMParser test")

        # Bundle webdavClient.ts for browser execution via esbuild without creating temp files
        shim_code = f"""
import * as WebDAVClient from {str(WEBDAV_TS)!r};
import {{ NativeBridge }} from {str(SDK_INDEX)!r};
globalThis.__T5_WEBDAV__ = WebDAVClient;
globalThis.__T5_BRIDGE__ = NativeBridge;
"""
        proc = subprocess.run(
            [
                str(ESBUILD_BIN),
                "--bundle",
                "--format=iife",
                "--resolve-extensions=.ts,.tsx,.js,.jsx",
                "--sourcefile=entry.ts",
                "--loader:.css=empty",
                '--define:import.meta.env={"DEV":false}',
                f"--alias:@cora/sdk={SDK_INDEX}",
                "--loader=ts",
            ],
            input=shim_code,
            cwd=str(REPO_ROOT / "TVWebUI"),
            text=True,
            capture_output=True,
        )
        if proc.returncode != 0:
            self.fail(f"esbuild failed ({proc.returncode}): {proc.stderr}")
        bundle_js = proc.stdout

        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=chromium_bin, headless=True)
            try:
                page = browser.new_page()
                page.add_script_tag(content=bundle_js)

                result = page.evaluate(
                    """async () => {
                        const { parsePropfindXML, testWebDAVConnection, scanServerVideos } = globalThis.__T5_WEBDAV__;
                        const bridge = globalThis.__T5_BRIDGE__;

                        const rawPctXml = `<?xml version="1.0" encoding="utf-8"?>
<D:multistatus xmlns:D="DAV:">
  <D:response><D:href>/dav/100%Pure/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>
  <D:response><D:href>/dav/100%Pure/Movie%20100%25%20%26%20Raw%End.mkv</D:href><D:propstat><D:prop><D:displayname>Movie.mkv</D:displayname><D:getcontentlength>4096</D:getcontentlength></D:prop></D:propstat></D:response>
</D:multistatus>`;
                        const pctParsed = parsePropfindXML(rawPctXml, "http://127.0.0.1:5244/dav/100%Pure/");

                        const captureErr = (fn) => {
                            try { fn(); return { threw: false }; }
                            catch (e) { return { threw: true, name: e?.name || "Error", message: String(e?.message || e) }; }
                        };

                        const htmlGateway = captureErr(() => parsePropfindXML("<html><head><title>502 Bad Gateway</title></head><body><h1>502 Bad Gateway</h1></body></html>", "http://127.0.0.1:5244/dav/"));
                        const truncatedXml = captureErr(() => parsePropfindXML('<?xml version="1.0"?><D:multistatus xmlns:D="DAV:"><D:response><D:href>/dav/</D:href>', "http://127.0.0.1:5244/dav/"));
                        const unescapedAmp = captureErr(() => parsePropfindXML('<?xml version="1.0"?><D:multistatus xmlns:D="DAV:"><D:response><D:href>/dav/Tom & Jerry.mkv</D:href></D:response></D:multistatus>', "http://127.0.0.1:5244/dav/"));

                        bridge.proxyFetch = async () => ({
                            ok: true,
                            status: 200,
                            body: "<html><body><h1>502 Bad Gateway</h1></body></html>"
                        });

                        let connErr = null;
                        try { await testWebDAVConnection({ id: "s1", name: "S1", baseURL: "http://127.0.0.1:5244/dav", username: "", password: "" }); }
                        catch (e) { connErr = String(e?.message || e); }

                        let scanErr = null;
                        try { await scanServerVideos({ id: "s1", name: "S1", baseURL: "http://127.0.0.1:5244/dav", username: "", password: "" }); }
                        catch (e) { scanErr = String(e?.message || e); }

                        return {
                            pctCount: pctParsed.entries.length,
                            pctName: pctParsed.entries[0]?.name || "",
                            htmlGateway,
                            truncatedXml,
                            unescapedAmp,
                            connErr,
                            scanErr
                        };
                    }"""
                )

                self.assertEqual(result["pctCount"], 1)
                self.assertIn("Raw%End.mkv", result["pctName"])
                self.assertTrue(result["htmlGateway"]["threw"], f"HTML gateway should throw: {result['htmlGateway']}")
                self.assertTrue(result["truncatedXml"]["threw"], f"Truncated XML should throw: {result['truncatedXml']}")
                self.assertTrue(result["unescapedAmp"]["threw"], f"Unescaped & should throw: {result['unescapedAmp']}")
                self.assertIsNotNone(result["connErr"], "testWebDAVConnection must reject on 502 HTML page")
                self.assertIsNotNone(result["scanErr"], "scanServerVideos must reject on 502 HTML page")
            finally:
                browser.close()


if __name__ == "__main__":
    unittest.main()
