import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createHostSafeStorage } from "../dist/system/hostSafeStorage.js";
import { parseWlrRandrOutput } from "../dist/system/displayBridge.js";
import {
  detectCoraHostRole,
  isDistinctMountPoint,
  isProtectedSystemMountPath,
  isValidIpv4,
  parseDnsList
} from "../dist/system/osBridge.js";

describe("Standalone Linux TVOS system layer", () => {
  it("encrypts and decrypts credentials via AES-256-GCM when Linux Keyring is unavailable", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "coraos-keystore-test-"));
    try {
      const noKeyring = {
        isEncryptionAvailable: () => false,
        encryptString: () => {
          throw new Error("should not call unavailable native safeStorage");
        },
        decryptString: () => {
          throw new Error("should not call unavailable native safeStorage");
        }
      };

      const store1 = createHostSafeStorage(noKeyring, tmpDir);
      assert.equal(store1.isEncryptionAvailable(), true);

      const secret = "cora_tok_super_secret_tvos_token_12345";
      const cipherBuf = store1.encryptString(secret);
      assert.equal(cipherBuf.subarray(0, 9).toString("ascii"), "CORAGCM1:");
      assert.equal(cipherBuf.toString("utf8").includes(secret), false);

      // Fresh instance with same userDataDir decrypts cleanly
      const store2 = createHostSafeStorage(noKeyring, tmpDir);
      assert.equal(store2.decryptString(cipherBuf), secret);

      // Tampering a ciphertext byte MUST fail GCM authentication
      const tampered = Buffer.from(cipherBuf);
      tampered[tampered.length - 1] ^= 0xff;
      assert.throws(() => store2.decryptString(tampered));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("parses connected output name and 4K/24p modes from wlr-randr output", () => {
    const sample = [
      'HDMI-A-1 "LG Electronics LG TV SSCR2 (HDMI-A-1)"',
      "  Enabled: yes",
      "  Modes:",
      "    3840x2160 px, 60.000000 Hz (preferred, current)",
      "    3840x2160 px, 23.976000 Hz",
      "    1920x1080 px, 120.000000 Hz",
      "    800x600 px, 60.000000 Hz",
      'DP-1 "Secondary Monitor"',
      "  Modes:",
      "    2560x1440 px, 60.000000 Hz (current)"
    ].join("\n");

    const parsed = parseWlrRandrOutput(sample);
    assert.equal(parsed.outputName, "HDMI-A-1");
    assert.equal(parsed.modes.length, 3);
    assert.equal(parsed.modes[0].id, "3840x2160@60.00");
    assert.equal(parsed.modes[0].active, true);
    assert.equal(parsed.modes[1].id, "3840x2160@23.98");
    assert.equal(parsed.modes[1].active, false);
    assert.equal(parsed.modes[2].id, "1920x1080@120.00");
  });

  it("validates IPv4 addresses and parses multi-separator DNS server lists", () => {
    assert.equal(isValidIpv4("192.168.1.50"), true);
    assert.equal(isValidIpv4("223.5.5.5"), true);
    assert.equal(isValidIpv4("999.1.1.1"), false);
    assert.equal(isValidIpv4("192.168.1"), false);
    assert.equal(isValidIpv4("abc.def.0.1"), false);

    assert.deepEqual(parseDnsList("223.5.5.5, 119.29.29.29; 223.5.5.5 invalid"), ["223.5.5.5", "119.29.29.29"]);
    assert.deepEqual(parseDnsList("   "), []);
  });

  it("distinguishes standalone-os, nas-overlay, and desktop-host roles accurately", () => {
    const standalone = detectCoraHostRole({
      platform: "linux",
      env: { CORA_TVOS: "1" },
      hasCoraosRelease: true,
      hasNasMarker: false,
      cmdline: "BOOT_IMAGE=/vmlinuz root=LABEL=CORAOS_SYS_B coraos.slot=b quiet"
    });
    assert.deepEqual(standalone, {
      isStandaloneOs: true,
      hostRole: "standalone-os",
      isKioskSession: true,
      activeSlot: "b"
    });

    const nasOverlay = detectCoraHostRole({
      platform: "linux",
      env: { CORA_TVOS: "1" },
      hasCoraosRelease: false,
      hasNasMarker: true
    });
    assert.deepEqual(nasOverlay, {
      isStandaloneOs: false,
      hostRole: "nas-overlay",
      isKioskSession: true,
      activeSlot: null
    });

    const ubuntuDesktop = detectCoraHostRole({
      platform: "linux",
      env: { CORA_TVOS: "1" },
      hasCoraosRelease: false,
      hasNasMarker: false
    });
    assert.deepEqual(ubuntuDesktop, {
      isStandaloneOs: false,
      hostRole: "desktop-host",
      isKioskSession: true,
      activeSlot: null
    });

    const macHost = detectCoraHostRole({
      platform: "darwin",
      env: { CORA_TVOS: "1" },
      hasCoraosRelease: false,
      hasNasMarker: false
    });
    assert.deepEqual(macHost, {
      isStandaloneOs: false,
      hostRole: "desktop-host",
      isKioskSession: false,
      activeSlot: null
    });
  });

  it("guards system roots while allowing Windows USB drives and detects distinct Linux mountpoints", () => {
    assert.equal(isProtectedSystemMountPath("/", "linux"), true);
    assert.equal(isProtectedSystemMountPath("/data", "linux"), true);
    assert.equal(isProtectedSystemMountPath("/media/tvos/USB", "linux"), false);
    assert.equal(isProtectedSystemMountPath("/mnt/coraos-smb/nas_media", "linux"), false);

    assert.equal(isProtectedSystemMountPath("C:\\", "win32", "C:"), true);
    assert.equal(isProtectedSystemMountPath("c:", "win32", "C:"), true);
    assert.equal(isProtectedSystemMountPath("E:\\", "win32", "C:"), false);
    assert.equal(isProtectedSystemMountPath("D:", "win32", "C:"), false);

    const sampleMounts = [
      "/dev/nvme0n1p2 / ext4 rw,relatime 0 0",
      "/dev/sdb1 /media/tvos/My\\040Movies exfat rw 0 0",
      "//192.168.1.10/Media /mnt/coraos-smb/192.168.1.10_Media cifs rw 0 0"
    ].join("\n");

    assert.equal(isDistinctMountPoint("/mnt/coraos-smb", "/mnt", sampleMounts), false);
    assert.equal(isDistinctMountPoint("/mnt/coraos-smb/192.168.1.10_Media", "/mnt/coraos-smb", sampleMounts), true);
    assert.equal(isDistinctMountPoint("/media/tvos/My Movies", "/media/tvos", sampleMounts), true);
    assert.equal(isDistinctMountPoint("/media/tvos/EmptyDir", "/media/tvos", sampleMounts), false);
  });
});
