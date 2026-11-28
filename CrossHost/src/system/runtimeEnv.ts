import fs from "node:fs";

export interface VirtualMachineInfo {
  isVM: boolean;
  vendor: string;
}

const VM_SIGNATURE_RE =
  /vmware|virtualbox|vbox|qemu|kvm|bochs|microsoft corporation|hyper-v|parallels|utm|xen|virtio|bhyve|innotek/i;

let cachedVmInfo: VirtualMachineInfo | null = null;

/**
 * Detect whether CoraOS is running inside a virtual machine (VMware / VirtualBox / QEMU / Hyper-V / Parallels / UTM).
 * Can be explicitly overridden via `CORA_VM_MODE=1` or `CORA_VM_MODE=0`.
 */
export function detectVirtualMachine(): VirtualMachineInfo {
  if (cachedVmInfo) return cachedVmInfo;

  const override = String(process.env.CORA_VM_MODE || "").trim();
  if (override === "1" || override.toLowerCase() === "true") {
    cachedVmInfo = { isVM: true, vendor: "env-override" };
    return cachedVmInfo;
  }
  if (override === "0" || override.toLowerCase() === "false") {
    cachedVmInfo = { isVM: false, vendor: "" };
    return cachedVmInfo;
  }

  if (process.platform === "linux") {
    const dmiFiles = [
      "/sys/class/dmi/id/product_name",
      "/sys/class/dmi/id/sys_vendor",
      "/sys/class/dmi/id/board_vendor",
      "/sys/class/dmi/id/chassis_vendor"
    ];
    for (const file of dmiFiles) {
      try {
        if (!fs.existsSync(file)) continue;
        const text = fs.readFileSync(file, "utf8").trim();
        if (text && VM_SIGNATURE_RE.test(text)) {
          cachedVmInfo = { isVM: true, vendor: text };
          return cachedVmInfo;
        }
      } catch {
        /* ignore unreadable sysfs */
      }
    }

    try {
      const cpuinfo = fs.readFileSync("/proc/cpuinfo", "utf8");
      if (/\bhypervisor\b/i.test(cpuinfo)) {
        cachedVmInfo = { isVM: true, vendor: "hypervisor" };
        return cachedVmInfo;
      }
    } catch {
      /* ignore */
    }
  }

  cachedVmInfo = { isVM: false, vendor: "" };
  return cachedVmInfo;
}

export function isLowFxGraphicsMode(): boolean {
  const override = String(process.env.CORA_LOW_FX || "").trim();
  if (override === "1" || override.toLowerCase() === "true") return true;
  if (override === "0" || override.toLowerCase() === "false") return false;
  return detectVirtualMachine().isVM;
}
