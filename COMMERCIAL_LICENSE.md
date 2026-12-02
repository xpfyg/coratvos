# CoraOS Commercial & Open-Core Licensing Guide

CoraOS follows an **Open-Core + Dual-Licensing** model designed to keep the personal living-room TV experience open and free while enabling sustainable long-term development, cloud services, and OEM hardware partnerships.

---

## 1. Community Edition (Open-Core — AGPL-3.0-or-later)

- **Covered Modules**: `CrossHost/`, `TVWebUI/`, `RemoteWeb/`, `LinuxTVOS/`, `Adapters/`, and `@cora/sdk`.
- **Price**: Free forever for personal, home-theater (HTPC), and non-commercial community use.
- **Requirements**: Any public redistribution, hardware pre-installation, or networked/modified fork under the Community License must remain open-source under **GNU AGPL-3.0** (`LICENSE`).
- **Companion Native iOS App**: The standalone native iOS Remote App is maintained in a separate closed-source repository; the built-in WebSocket PWA remote (`RemoteWeb/`) is fully open-source under AGPL-3.0.

---

## 2. CoraOS Pro & iOS Native Remote Pro (Value-Added Features)

End users can unlock **CoraOS Pro** via an annual/lifetime license key (`CORA-PRO-XXXX-XXXX-XXXX`), a **14-day free trial**, or via In-App Purchase in the native **iOS Remote App**:

- **iOS Pro Game Controller**: Visual custom shooter touch HUD editor, per-game local touch/gyro profiles saved on device, and 60Hz CoreMotion gyroscope aim-assist tuning.
- **4K Deep Cosmos Screensaver**: Exclusive animated multi-layer deep-space nebula idle theme (`cosmos`).
- **Cora Cloud Slot & Priority Store Perks**: Zero-config managed LLM/TTS presets, accelerated artwork metadata, and multi-device sync slots (optional cloud add-on).
- **App Store Signed Builds**: Signed/notarized Mac App Store and Microsoft Store binary releases with automatic updates.

---

## 3. OEM / Hardware Pre-Installation Commercial License

If you are a **Mini-PC manufacturer, TV box vendor, hotel/hospitality integrator, or enterprise distributor** wishing to:
- Pre-install CoraOS as a factory OS or default launcher on commercial hardware;
- Customize branding, boot screens, or store catalogs without open-sourcing proprietary changes;
- Receive dedicated board-level CEC, audio passthrough, and QA support;

you must acquire a **CoraOS Commercial OEM License** (`CORA-PRO-OEM0-...`).

---

## 4. Third-Party Media & Binary Isolation Policy

1. **Out-of-Process GPL Media Engine Isolation**: `mpv` and `ffmpeg` are discovered on the host system and orchestrated strictly as external child processes over IPC/JSON sockets—never statically linked into proprietary binaries.
2. **Content Neutrality**: CoraOS and CoraOS Pro provide purely local playback, WebDAV NAS management, remote controller input, and standard web browser navigation (`Adapters/`). No copyrighted media streams are bundled or sold.
