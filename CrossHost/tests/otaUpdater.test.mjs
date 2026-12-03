import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import {
  applyOtaUpdate,
  checkOtaUpdate,
  clearOtaReleaseCache,
  compareSemver,
  detectHostInstallKind,
  selectReleaseAssetForHost
} from "../dist/system/otaUpdater.js";

function sha256Hex(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

describe("Direct GitHub Releases multi-platform OTA updater", () => {
  const payloads = {
    macDmg: Buffer.from("FAKE_MACOS_DMG_BINARY_V310"),
    winSetup: Buffer.from("FAKE_WINDOWS_SETUP_EXE_V310"),
    winPortable: Buffer.from("FAKE_WINDOWS_PORTABLE_EXE_V310"),
    linuxAmd64AppImage: Buffer.from("#!/bin/sh\necho CORAOS_V310_APPIMAGE\n"),
    linuxAmd64Deb: Buffer.from("FAKE_LINUX_AMD64_DEB_V310"),
    linuxArm64AppImage: Buffer.from("#!/bin/sh\necho CORAOS_V310_ARM64_APPIMAGE\n"),
    linuxArm64Deb: Buffer.from("FAKE_LINUX_ARM64_DEB_V310"),
    tvosSlotImg: Buffer.from("FAKE_TVOS_AB_SLOT_IMAGE_XZ"),
    corruptedPayload: Buffer.from("TAMPERED_BINARY_BYTES")
  };

  let server;
  let baseUrl = "";
  let tamperDownload = false;
  let mockReleaseTag = "v3.1.0";
  let mockReleaseBody = "1. 开源仓库直连更新\n2. 全平台安装包自动匹配";

  before(async () => {
    server = http.createServer((req, res) => {
      const url = req.url || "/";
      if (url.startsWith("/repos/xpfyg/coratvos/releases/latest")) {
        const makeAsset = (id, name, buf, key) => ({
          id,
          name,
          size: buf.byteLength,
          digest: `sha256:${sha256Hex(buf)}`,
          browser_download_url: `${baseUrl}/download/${key}`
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            id: 99,
            tag_name: mockReleaseTag,
            name: mockReleaseTag,
            draft: false,
            prerelease: false,
            published_at: "2026-12-02T12:00:00Z",
            html_url: `https://github.com/xpfyg/coratvos/releases/tag/${mockReleaseTag}`,
            body: mockReleaseBody,
            assets: [
              // Raw OS flashers & checksums MUST be ignored by client OTA
              {
                id: 1,
                name: `CoraOS-${mockReleaseTag}-tvos-x86_64.img.xz`,
                size: 900_000_000,
                browser_download_url: `${baseUrl}/download/tvosImg`
              },
              {
                id: 2,
                name: `CoraOS-${mockReleaseTag}-tvos-installer-x86_64.iso`,
                size: 950_000_000,
                browser_download_url: `${baseUrl}/download/tvosIso`
              },
              {
                id: 3,
                name: `CoraOS-${mockReleaseTag}-linux-amd64.deb.sha256`,
                size: 96,
                browser_download_url: `${baseUrl}/download/sha`
              },
              // A/B System Slot payload for major OS upgrades ONLY
              makeAsset(4, "CoraOS-tvos-slot-x86_64.img.xz", payloads.tvosSlotImg, "tvosSlotImg"),
              makeAsset(5, `CoraOS-${mockReleaseTag}-tvos-slot-x86_64.img.xz`, payloads.tvosSlotImg, "tvosSlotImg"),
              // Unversioned aliases listed BEFORE versioned files to verify versioned preference
              makeAsset(10, "CoraOS-macos-universal.dmg", payloads.macDmg, "macDmg"),
              makeAsset(11, `CoraOS-${mockReleaseTag}-macos-universal.dmg`, payloads.macDmg, "macDmg"),
              makeAsset(12, "CoraOS-windows-x64-setup.exe", payloads.winSetup, "winSetup"),
              makeAsset(13, `CoraOS-${mockReleaseTag}-windows-x64-setup.exe`, payloads.winSetup, "winSetup"),
              makeAsset(14, "CoraOS-windows-x64-portable.exe", payloads.winPortable, "winPortable"),
              makeAsset(15, `CoraOS-${mockReleaseTag}-windows-x64-portable.exe`, payloads.winPortable, "winPortable"),
              makeAsset(16, "CoraOS-linux-amd64.AppImage", payloads.linuxAmd64AppImage, "linuxAmd64AppImage"),
              makeAsset(17, `CoraOS-${mockReleaseTag}-linux-amd64.AppImage`, payloads.linuxAmd64AppImage, "linuxAmd64AppImage"),
              makeAsset(18, "CoraOS-linux-amd64.deb", payloads.linuxAmd64Deb, "linuxAmd64Deb"),
              makeAsset(19, `CoraOS-${mockReleaseTag}-linux-amd64.deb`, payloads.linuxAmd64Deb, "linuxAmd64Deb"),
              makeAsset(20, `CoraOS-${mockReleaseTag}-linux-arm64.AppImage`, payloads.linuxArm64AppImage, "linuxArm64AppImage"),
              makeAsset(21, `CoraOS-${mockReleaseTag}-linux-arm64.deb`, payloads.linuxArm64Deb, "linuxArm64Deb")
            ]
          })
        );
        return;
      }

      if (url.startsWith("/download/")) {
        const key = url.slice("/download/".length);
        const buf = tamperDownload ? payloads.corruptedPayload : payloads[key];
        if (!buf) {
          res.writeHead(404);
          res.end("not found");
          return;
        }
        res.writeHead(200, { "Content-Type": "application/octet-stream" });
        res.end(buf);
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(() => {
    clearOtaReleaseCache();
    server?.close();
  });

  it("compares semver strings accurately", () => {
    assert.ok(compareSemver("3.1.0", "3.0.0") > 0);
    assert.equal(compareSemver("v3.0.0", "3.0.0"), 0);
    assert.ok(compareSemver("3.0.0", "3.0.0-beta.1") > 0);
    assert.ok(compareSemver("2.9.9", "3.0.0") < 0);
  });

  it("detects host install kind across macOS, Windows setup/portable, and Linux TVOS/deb/AppImage", () => {
    assert.equal(detectHostInstallKind({ platform: "darwin", arch: "arm64", env: {} }), "macos-dmg");
    assert.equal(detectHostInstallKind({ platform: "win32", arch: "x64", env: {} }), "windows-setup");
    assert.equal(
      detectHostInstallKind({ platform: "win32", arch: "x64", env: { PORTABLE_EXECUTABLE_FILE: "C:\\CoraOS.exe" } }),
      "windows-portable"
    );
    assert.equal(
      detectHostInstallKind({ platform: "linux", arch: "x64", env: { APPIMAGE: "/home/u/CoraOS.AppImage" } }),
      "linux-appimage"
    );
    assert.equal(
      detectHostInstallKind({
        platform: "linux",
        arch: "x64",
        env: { CORA_TVOS: "1" },
        hasCoraosReleaseFile: true,
        hasDpkg: true
      }),
      "linux-tvos"
    );
    assert.equal(
      detectHostInstallKind({
        platform: "linux",
        arch: "arm64",
        env: {},
        execPath: "/opt/CoraOS/coraos",
        hasCoraosReleaseFile: false,
        hasDpkg: true,
        hasDpkgPackageInfo: true
      }),
      "linux-deb"
    );
    // NAS HDMI / Ubuntu desktop running with CORA_TVOS=1 MUST NOT misclassify as standalone linux-tvos
    assert.equal(
      detectHostInstallKind({
        platform: "linux",
        arch: "x64",
        env: { CORA_TVOS: "1" },
        execPath: "/opt/CoraOS/coraos",
        hasCoraosReleaseFile: false,
        hasDpkg: true,
        hasDpkgPackageInfo: true
      }),
      "linux-deb"
    );
  });

  it("selects distinct versioned release assets for every OS, arch, and install flavor while excluding .img.xz/.iso/.sha256", async () => {
    clearOtaReleaseCache();

    const macArm = await checkOtaUpdate({
      githubApiBaseUrl: baseUrl,
      repo: "xpfyg/coratvos",
      currentVersion: "3.0.0",
      platform: "darwin",
      arch: "arm64"
    });
    assert.equal(macArm.source, "github");
    assert.equal(macArm.hasUpdate, true);
    assert.equal(macArm.assetName, "CoraOS-v3.1.0-macos-universal.dmg");

    const winSetup = await checkOtaUpdate({
      githubApiBaseUrl: baseUrl,
      repo: "xpfyg/coratvos",
      currentVersion: "3.0.0",
      platform: "win32",
      arch: "x64",
      installKind: "windows-setup",
      forceRefresh: false
    });
    assert.equal(winSetup.assetName, "CoraOS-v3.1.0-windows-x64-setup.exe");

    const winPortable = await checkOtaUpdate({
      githubApiBaseUrl: baseUrl,
      repo: "xpfyg/coratvos",
      currentVersion: "3.0.0",
      platform: "win32",
      arch: "x64",
      installKind: "windows-portable",
      forceRefresh: false
    });
    assert.equal(winPortable.assetName, "CoraOS-v3.1.0-windows-x64-portable.exe");

    const linuxTvos = await checkOtaUpdate({
      githubApiBaseUrl: baseUrl,
      repo: "xpfyg/coratvos",
      currentVersion: "3.0.0",
      platform: "linux",
      arch: "x64",
      installKind: "linux-tvos",
      hasDpkg: true,
      forceRefresh: false
    });
    assert.equal(linuxTvos.assetName, "CoraOS-v3.1.0-linux-amd64.deb");

    const linuxAppImage = await checkOtaUpdate({
      githubApiBaseUrl: baseUrl,
      repo: "xpfyg/coratvos",
      currentVersion: "3.0.0",
      platform: "linux",
      arch: "x64",
      installKind: "linux-appimage",
      forceRefresh: false
    });
    assert.equal(linuxAppImage.assetName, "CoraOS-v3.1.0-linux-amd64.AppImage");

    const linuxArmDeb = await checkOtaUpdate({
      githubApiBaseUrl: baseUrl,
      repo: "xpfyg/coratvos",
      currentVersion: "3.0.0",
      platform: "linux",
      arch: "arm64",
      installKind: "linux-deb",
      hasDpkg: true,
      forceRefresh: false
    });
    assert.equal(linuxArmDeb.assetName, "CoraOS-v3.1.0-linux-arm64.deb");

    const linuxArmAppImage = await checkOtaUpdate({
      githubApiBaseUrl: baseUrl,
      repo: "xpfyg/coratvos",
      currentVersion: "3.0.0",
      platform: "linux",
      arch: "arm64",
      installKind: "linux-appimage",
      forceRefresh: false
    });
    assert.equal(linuxArmAppImage.assetName, "CoraOS-v3.1.0-linux-arm64.AppImage");

    // Verify Linux never falls back to .img.xz / .iso if only OS images are present
    const onlyTvosImages = selectReleaseAssetForHost(
      [
        { name: "CoraOS-v3.1.0-tvos-x86_64.img.xz", browser_download_url: "https://example.test/a.img.xz" },
        { name: "CoraOS-v3.1.0-tvos-installer-x86_64.iso", browser_download_url: "https://example.test/a.iso" },
        { name: "CoraOS-v3.1.0-linux-amd64.deb.sha256", browser_download_url: "https://example.test/a.sha256" }
      ],
      { platform: "linux", arch: "x64", installKind: "linux-tvos", hasDpkg: true }
    );
    assert.equal(onlyTvosImages, null);
  });

  it("downloads, verifies SHA-256, atomically replaces AppImage, and rejects tampered binaries", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "coraos-ota-test-"));
    try {
      const fakeAppImage = path.join(tmpDir, "CoraOS.AppImage");
      fs.writeFileSync(fakeAppImage, "#!/bin/sh\necho OLD\n", "utf8");

      tamperDownload = false;
      const okRes = await applyOtaUpdate({
        githubApiBaseUrl: baseUrl,
        repo: "xpfyg/coratvos",
        currentVersion: "3.0.0",
        platform: "linux",
        arch: "x64",
        installKind: "linux-appimage",
        appImagePath: fakeAppImage,
        userDataDir: tmpDir,
        openInstaller: async () => ""
      });
      assert.equal(okRes.ok, true);
      assert.equal(fs.readFileSync(fakeAppImage, "utf8"), payloads.linuxAmd64AppImage.toString("utf8"));

      // Tampered payload MUST fail SHA-256 check and leave no .part artifact behind
      tamperDownload = true;
      const badRes = await applyOtaUpdate({
        githubApiBaseUrl: baseUrl,
        repo: "xpfyg/coratvos",
        currentVersion: "3.0.0",
        platform: "darwin",
        arch: "arm64",
        userDataDir: tmpDir,
        openInstaller: async () => ""
      });
      assert.equal(badRes.ok, false);
      assert.match(badRes.message, /SHA-256/);
      const partExists = fs.existsSync(path.join(tmpDir, "updates", "CoraOS-v3.1.0-macos-universal.dmg.part"));
      assert.equal(partExists, false);
    } finally {
      tamperDownload = false;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("uses dual-track A/B OTA: minor updates use .deb hot-overlay, major/tagged/explicit upgrades use tvos-slot .img.xz", async () => {
    try {
      // 1. Minor update (3.0.0 -> 3.1.0) on A/B TVOS uses lightweight .deb, while exposing osSlotAssetName
      mockReleaseTag = "v3.1.0";
      mockReleaseBody = "日常小版本更新";
      clearOtaReleaseCache();
      const minorRes = await checkOtaUpdate({
        githubApiBaseUrl: baseUrl,
        repo: "xpfyg/coratvos",
        currentVersion: "3.0.0",
        baseOsVersion: "3.0.0",
        platform: "linux",
        arch: "x64",
        installKind: "linux-tvos",
        hasDpkg: true,
        hasAbSlots: true
      });
      assert.equal(minorRes.updateTrack, "app");
      assert.equal(minorRes.assetName, "CoraOS-v3.1.0-linux-amd64.deb");
      assert.equal(minorRes.osSlotAssetName, "CoraOS-v3.1.0-tvos-slot-x86_64.img.xz");

      // 2. Explicit os-slot mode selects A/B slot image even on minor version
      const explicitSlotRes = await checkOtaUpdate({
        githubApiBaseUrl: baseUrl,
        repo: "xpfyg/coratvos",
        currentVersion: "3.1.0",
        baseOsVersion: "3.0.0",
        platform: "linux",
        arch: "x64",
        installKind: "linux-tvos",
        hasDpkg: true,
        hasAbSlots: true,
        updateMode: "os-slot",
        forceRefresh: false
      });
      assert.equal(explicitSlotRes.updateTrack, "os-slot");
      assert.equal(explicitSlotRes.hasUpdate, true);
      assert.equal(explicitSlotRes.assetName, "CoraOS-v3.1.0-tvos-slot-x86_64.img.xz");

      // 3. Major version jump (3.x -> 4.0.0) automatically selects A/B full OS slot image on TVOS
      mockReleaseTag = "v4.0.0";
      mockReleaseBody = "Linux 6.18 LTS 跨代大版本";
      clearOtaReleaseCache();
      const majorTvosRes = await checkOtaUpdate({
        githubApiBaseUrl: baseUrl,
        repo: "xpfyg/coratvos",
        currentVersion: "3.2.0",
        baseOsVersion: "3.0.0",
        platform: "linux",
        arch: "x64",
        installKind: "linux-tvos",
        hasDpkg: true,
        hasAbSlots: true
      });
      assert.equal(majorTvosRes.updateTrack, "os-slot");
      assert.equal(majorTvosRes.assetName, "CoraOS-v4.0.0-tvos-slot-x86_64.img.xz");

      // 4. Desktop Linux (.deb) NEVER selects tvos-slot image even on major jump
      const majorDesktopRes = await checkOtaUpdate({
        githubApiBaseUrl: baseUrl,
        repo: "xpfyg/coratvos",
        currentVersion: "3.2.0",
        platform: "linux",
        arch: "x64",
        installKind: "linux-deb",
        hasDpkg: true,
        forceRefresh: false
      });
      assert.equal(majorDesktopRes.updateTrack, "app");
      assert.equal(majorDesktopRes.assetName, "CoraOS-v4.0.0-linux-amd64.deb");

      // 5. Release notes tag [tvos-os-upgrade] forces A/B slot upgrade on minor version
      mockReleaseTag = "v3.2.0";
      mockReleaseBody = "内核驱动重大更新 [tvos-os-upgrade]";
      clearOtaReleaseCache();
      const taggedRes = await checkOtaUpdate({
        githubApiBaseUrl: baseUrl,
        repo: "xpfyg/coratvos",
        currentVersion: "3.1.0",
        baseOsVersion: "3.0.0",
        platform: "linux",
        arch: "x64",
        installKind: "linux-tvos",
        hasDpkg: true,
        hasAbSlots: true
      });
      assert.equal(taggedRes.updateTrack, "os-slot");
      assert.equal(taggedRes.assetName, "CoraOS-v3.2.0-tvos-slot-x86_64.img.xz");
    } finally {
      mockReleaseTag = "v3.1.0";
      mockReleaseBody = "1. 开源仓库直连更新\n2. 全平台安装包自动匹配";
      clearOtaReleaseCache();
    }
  });
});
