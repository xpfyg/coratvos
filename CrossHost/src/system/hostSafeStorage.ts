import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface HostSafeStorageLike {
  isEncryptionAvailable: () => boolean;
  encryptString: (plainText: string) => Buffer;
  decryptString: (encrypted: Buffer) => string;
}

const GCM_MAGIC = Buffer.from("CORAGCM1:", "ascii");
const IV_LEN = 12;
const TAG_LEN = 16;

function readOrCreateDeviceKey(userDataDir: string): Buffer {
  fs.mkdirSync(userDataDir, { recursive: true });
  const keyFile = path.join(userDataDir, ".coraos.keystore");
  let secretHex = "";
  try {
    if (fs.existsSync(keyFile)) {
      secretHex = fs.readFileSync(keyFile, "utf8").trim();
    }
  } catch {
    /* regenerate if unreadable */
  }
  if (secretHex.length < 32) {
    secretHex = crypto.randomBytes(32).toString("hex");
    try {
      fs.writeFileSync(keyFile, `${secretHex}\n`, { encoding: "utf8", mode: 0o600 });
      try {
        fs.chmodSync(keyFile, 0o600);
      } catch {
        /* ignore chmod on non-posix */
      }
    } catch {
      /* keep in-memory secret if filesystem is read-only */
    }
  }

  let machineId = "coraos-appliance";
  for (const p of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
    try {
      if (fs.existsSync(p)) {
        const raw = fs.readFileSync(p, "utf8").trim();
        if (raw) {
          machineId = raw;
          break;
        }
      }
    } catch {
      /* ignore */
    }
  }

  return crypto.scryptSync(`${secretHex}:${machineId}`, "coraos-host-safestorage-v1", 32);
}

/**
 * 统一跨平台凭据加密层：
 * - macOS Keychain / Windows DPAPI / 带桌面 Keyring 的 Linux 优先使用 Electron 原生 `safeStorage`；
 * - 独立 Linux TVOS 裸 Wayland 会话无 gnome-keyring 时，自动降级为基于 `/etc/machine-id` + 0600 本机密钥文件的 AES-256-GCM 加密，
 *   避免云账号 Token 与插件凭据回退为明文落盘。
 */
export function createHostSafeStorage(
  nativeSafeStorage: HostSafeStorageLike | null | undefined,
  userDataDir: string
): HostSafeStorageLike {
  let cachedKey: Buffer | null = null;
  const getKey = () => {
    if (!cachedKey) cachedKey = readOrCreateDeviceKey(userDataDir);
    return cachedKey;
  };

  const nativeAvailable = () => {
    try {
      return Boolean(nativeSafeStorage?.isEncryptionAvailable());
    } catch {
      return false;
    }
  };

  return {
    isEncryptionAvailable: () => true,

    encryptString: (plainText: string): Buffer => {
      if (nativeAvailable() && nativeSafeStorage) {
        try {
          return nativeSafeStorage.encryptString(plainText);
        } catch {
          /* fall through to local AES-256-GCM */
        }
      }
      const key = getKey();
      const iv = crypto.randomBytes(IV_LEN);
      const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
      const enc = Buffer.concat([cipher.update(String(plainText), "utf8"), cipher.final()]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([GCM_MAGIC, iv, tag, enc]);
    },

    decryptString: (encrypted: Buffer): string => {
      const buf = Buffer.isBuffer(encrypted) ? encrypted : Buffer.from(encrypted);
      if (buf.length > GCM_MAGIC.length + IV_LEN + TAG_LEN && buf.subarray(0, GCM_MAGIC.length).equals(GCM_MAGIC)) {
        const offset = GCM_MAGIC.length;
        const iv = buf.subarray(offset, offset + IV_LEN);
        const tag = buf.subarray(offset + IV_LEN, offset + IV_LEN + TAG_LEN);
        const data = buf.subarray(offset + IV_LEN + TAG_LEN);
        const decipher = crypto.createDecipheriv("aes-256-gcm", getKey(), iv);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
      }
      if (nativeAvailable() && nativeSafeStorage) {
        return nativeSafeStorage.decryptString(buf);
      }
      throw new Error("无法解密凭据：原生 Keyring 不可用且密文格式不匹配");
    }
  };
}
