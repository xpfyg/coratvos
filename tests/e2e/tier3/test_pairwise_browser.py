#!/usr/bin/env python3.13
"""Tier 3 Cross-Feature Pairwise Chromium E2E Tests (T3-PW-01..05, 07, 16, 18, 22, 23, 25)."""

from __future__ import annotations

import json
import sys
import time
import unittest
from pathlib import Path

HARNESS_DIR = str(Path(__file__).resolve().parents[1] / "harness")
if HARNESS_DIR not in sys.path:
    sys.path.insert(0, HARNESS_DIR)

from browser_playwright import IsolatedCrossHostServer, PlaywrightSession, APPS_ROOT, launch_home_app


def _seed_nas_storage() -> dict[str, str]:
    payload = {
        "tmdbKey": "test_key",
        "fanartKey": "",
        "servers": [
            {
                "id": "srv-1",
                "name": "TestNAS",
                "baseURL": "http://192.168.2.114:5244/dav",
                "username": "xpfyg",
                "password": "aczJkHx0",
            }
        ],
        "items": [
            {
                "id": "mov-tdk",
                "kind": "movie",
                "title": "蝙蝠侠：黑暗骑士",
                "originalTitle": "The Dark Knight",
                "year": "2008",
                "rating": 9.0,
                "overview": "Batman vs Joker",
                "genres": ["动作"],
                "resolutionBadge": "4K HDR",
                "files": [
                    {
                        "id": "f-tdk",
                        "serverID": "srv-1",
                        "fileName": "The.Dark.Knight.2008.2160p.mkv",
                        "parentFolder": "外语电影",
                        "remoteURL": "http://192.168.2.114:5244/dav/TDK.mkv",
                        "sizeBytes": 4096,
                        "subtitleURLs": [],
                    }
                ],
            },
            {
                "id": "mov-inc",
                "kind": "movie",
                "title": "盗梦空间",
                "originalTitle": "Inception",
                "year": "2010",
                "rating": 8.8,
                "overview": "Dream heist",
                "genres": ["科幻"],
                "resolutionBadge": "4K",
                "files": [
                    {
                        "id": "f-inc",
                        "serverID": "srv-1",
                        "fileName": "Inception.2010.mkv",
                        "parentFolder": "外语电影",
                        "remoteURL": "http://192.168.2.114:5244/dav/Inception.mkv",
                        "sizeBytes": 2048,
                        "subtitleURLs": [],
                    }
                ],
            },
        ],
        "watchHistory": {"f-tdk": {"pos": 320, "dur": 1800}},
        "watchHistoryByProfile": {
            "default": {"f-tdk": {"pos": 320, "dur": 1800}},
            "kids": {"f-inc": {"pos": 100, "dur": 1800}},
        },
        "scrapeCache": {},
        "dirSnapshots": {},
    }
    return {"coraos_react_nas_store_v1": json.dumps(payload)}


class TestPairwiseBrowser(unittest.TestCase):
    def test_t3_pw_01_osk_removal_x_nas_search(self) -> None:
        """[T3-PW-01] [F3] [F15] F3 (OSK Removal) x F15 (NAS Search) across TVWebUI + RemoteWeb."""
        with IsolatedCrossHostServer() as host, PlaywrightSession() as pw:
            tv, tv_errs = pw.open_tv_page(host.base_url, local_storage=_seed_nas_storage())
            remote, rem_errs = pw.open_remote_page(host.base_url)

            launch_home_app(tv, "nas-cinema", "NAS 影院")

            search_tab = tv.locator("text=搜索").first
            if search_tab.count() == 0:
                self.fail("[T3-PW-01] F15 NAS Cinema floating navbar '搜索' tab not rendered (M5 not built)")
            search_tab.click()
            tv.wait_for_timeout(300)

            inp = tv.locator("input").first
            inp.focus()
            tv.wait_for_timeout(200)

            # Assert 4x10 TVOnScreenKeyboard never mounts
            osk_count = tv.locator(".tv-osk-grid, .tv-osk-panel, [data-testid='tv-osk']").count()
            self.assertEqual(osk_count, 0, "[T3-PW-01] 4x10 TVOnScreenKeyboard must NOT mount")

            sync_msgs = tv.evaluate("() => window.__CORA_SPY__.ofType('textInput.sync')")
            self.assertTrue(
                any(m.get("active") is True for m in sync_msgs),
                "[T3-PW-01] textInput.sync(active: true) was not emitted on input focus",
            )
            last_sync = [m for m in sync_msgs if m.get("active") is True][-1]

            # Bridge textInput state to LocalControlServer -> RemoteWeb WS
            host.update_state({"scene": "nas.browse", "textInput": last_sync})
            remote.wait_for_timeout(350)

            sheet_hidden = remote.locator("#search-sheet").evaluate("el => el.classList.contains('hidden')")
            self.assertFalse(sheet_hidden, "[T3-PW-01] RemoteWeb #search-sheet did not auto-open via /ws")

            remote.locator("#search-input").fill("黑暗骑士")
            remote.wait_for_timeout(250)
            cmds = host.get_commands()
            self.assertTrue(
                any(c.get("cmd", {}).get("type") == "text_input" and "黑暗骑士" in str(c.get("cmd", {}).get("text", "")) for c in cmds),
                "[T3-PW-01] RemoteWeb typing did not send text_input over /ws",
            )
            # Deliver command to TV page
            tv.evaluate(
                "() => window.__CORA_SPY__.emitRemote({type: 'text_input', action: 'update', text: '黑暗骑士'})"
            )
            tv.wait_for_timeout(300)
            self.assertIn("蝙蝠侠：黑暗骑士", tv.locator("body").inner_text(), "[T3-PW-01] Search did not keep matching movie")
            self.assertEqual(tv_errs + rem_errs, [], f"[T3-PW-01] console/page errors: {tv_errs + rem_errs}")

    def test_t3_pw_02_osk_removal_x_nas_webdav_password_sync(self) -> None:
        """[T3-PW-02] [F3] [F18] F3 (OSK Removal) x F18 (NAS WebDAV Setup password secure: true)."""
        with IsolatedCrossHostServer() as host, PlaywrightSession() as pw:
            tv, tv_errs = pw.open_tv_page(host.base_url, local_storage=_seed_nas_storage())
            remote, rem_errs = pw.open_remote_page(host.base_url)

            launch_home_app(tv, "nas-cinema", "NAS 影院")
            settings_tab = tv.locator(".nas-capsule-nav >> text=设置").first
            if settings_tab.count() == 0 or not settings_tab.is_visible():
                self.fail("[T3-PW-02] F15/F18 NAS Cinema '设置' tab missing (M5 not built)")
            settings_tab.click(timeout=3000)
            tv.wait_for_timeout(300)

            add_webdav_btn = tv.locator("text=添加 WebDAV 媒体源").first
            if add_webdav_btn.count() == 0:
                add_webdav_btn = tv.locator("text=编辑").first
            if add_webdav_btn.count() == 0:
                self.fail("[T3-PW-02] WebDAV editor trigger not visible in NAS Cinema settings")
            add_webdav_btn.click(timeout=3000)
            tv.wait_for_timeout(300)

            pwd_input = tv.locator("input[type='password']").first
            if pwd_input.count() == 0:
                self.fail("[T3-PW-02] password input not visible in NAS Cinema WebDAV ServerEditorSheet")
            pwd_input.focus()
            tv.wait_for_timeout(200)

            sync_msgs = tv.evaluate("() => window.__CORA_SPY__.ofType('textInput.sync')")
            active_syncs = [m for m in sync_msgs if m.get("active") is True]
            self.assertTrue(
                active_syncs and active_syncs[-1].get("secure") is True,
                f"[T3-PW-02] textInput.sync must set secure: true for password field: {active_syncs}",
            )
            host.update_state({"textInput": active_syncs[-1]})
            remote.wait_for_timeout(300)
            remote_type = remote.locator("#search-input").get_attribute("type")
            self.assertEqual(remote_type, "password", "[T3-PW-02] RemoteWeb #search-input must switch to type=password")
            self.assertEqual(tv_errs + rem_errs, [])

    def test_t3_pw_03_osk_removal_x_bilibili_search(self) -> None:
        """[T3-PW-03] [F3] [F21] F3 (OSK Removal) x F21 (Bilibili Search)."""
        bili_bundle = APPS_ROOT / "coratvos-bilibili" / "dist" / "bundle.js"
        if not bili_bundle.exists():
            self.fail("[T3-PW-03] coratvos-bilibili/dist/bundle.js missing (M6 not built)")

        with IsolatedCrossHostServer(copy_apps=["coratvos-bilibili"]) as host, PlaywrightSession() as pw:
            tv, tv_errs = pw.open_tv_page(host.base_url)
            remote, rem_errs = pw.open_remote_page(host.base_url)

            tv.route(
                "**/api/app-rpc/bilibili",
                lambda r: r.fulfill(
                    status=200,
                    content_type="application/json",
                    body=json.dumps(
                        {
                            "ok": True,
                            "items": [
                                {"bvid": "BV1PW03", "title": "电影级画质测试", "cover": "", "author": "UP"}
                            ],
                        }
                    ),
                ),
            )
            tv.locator("text=哔哩哔哩").first.click()
            tv.wait_for_timeout(500)
            tv.locator("text=搜索").first.click()
            tv.wait_for_timeout(300)

            inp = tv.locator("input").first
            inp.focus()
            tv.wait_for_timeout(200)
            self.assertEqual(tv.locator(".tv-osk-grid, [data-testid='tv-osk']").count(), 0, "[T3-PW-03] OSK must not open")
            syncs = tv.evaluate("() => window.__CORA_SPY__.ofType('textInput.sync')")
            active = [m for m in syncs if m.get("active") is True]
            self.assertTrue(len(active) > 0, "[T3-PW-03] Bilibili search focus must emit textInput.sync")
            host.update_state({"textInput": active[-1]})
            remote.wait_for_timeout(300)
            remote.locator("#search-input").fill("电影")
            remote.locator("#btn-search-submit").click()
            remote.wait_for_timeout(250)
            self.assertTrue(
                any(c.get("cmd", {}).get("type") in ("search", "text_input") for c in host.get_commands()),
                "[T3-PW-03] RemoteWeb submit did not dispatch command",
            )
            self.assertEqual(tv_errs + rem_errs, [])

    def test_t3_pw_04_unified_gestures_x_player_controller(self) -> None:
        """[T3-PW-04] [F6] [F12] F6 (Unified Gestures: Home 1x/2x, Back long) x F12 (<TVPlayerViewController />)."""
        with IsolatedCrossHostServer() as host, PlaywrightSession() as pw:
            tv, errs = pw.open_tv_page(host.base_url, local_storage=_seed_nas_storage())
            has_tvp = tv.evaluate("() => typeof globalThis.__CORA_RUNTIME__?.CoraSDK?.TVPlayerViewController === 'function'")
            if not has_tvp:
                self.fail("[T3-PW-04] TVPlayerViewController not exposed in __CORA_RUNTIME__.CoraSDK (M2 not built)")

            # Launch NAS Cinema and start playback to actively mount <TVPlayerViewController />
            launch_home_app(tv, "nas-cinema", "NAS 影院")
            resume_poster = tv.locator("[data-focus-group='nas-resume'] >> text=蝙蝠侠：黑暗骑士").first
            resume_poster.wait_for(timeout=4000)
            resume_poster.click()
            tv.locator(".tv-pvc-stage").first.wait_for(timeout=4000)

            # Test Home 2x (real {type: 'home'} double-tap < 450ms) opens AppSwitcher
            tv.evaluate("""() => {
              window.__CORA_SPY__.emitRemote({type: 'home'});
              window.__CORA_SPY__.emitRemote({type: 'home'});
            }""")
            tv.wait_for_timeout(350)
            switcher_visible = tv.locator(".app-switcher-backdrop, .app-switcher, [data-testid='app-switcher']").count() > 0
            self.assertTrue(switcher_visible, "[T3-PW-04] Home double-tap ({type: 'home'} x2) did not open AppSwitcher")

            # Close AppSwitcher, re-enter NAS Cinema playback, and test real Escape hold (>= 580ms) -> straight to desktop
            tv.evaluate("() => window.__CORA_SPY__.emitRemote({type: 'multitask', action: 'close'})")
            tv.wait_for_timeout(250)
            launch_home_app(tv, "nas-cinema", "NAS 影院")
            tv.locator(".tv-pvc-stage").first.wait_for(timeout=4000)
            tv.keyboard.down("Escape")
            tv.wait_for_timeout(650)
            tv.keyboard.up("Escape")
            tv.wait_for_timeout(350)
            self.assertTrue(tv.locator(".home-grid-items >> text=NAS 影院").first.is_visible(), "[T3-PW-04] Back long (Escape hold >= 650ms) did not return straight to HomeScreen")
            self.assertEqual(errs, [])

    def test_t3_pw_05_right_edge_volume_hud_x_player_controller(self) -> None:
        """[T3-PW-05] [F6] [F12] F6 (Right-Edge 1.5s Volume HUD) x F12 (<TVPlayerViewController />)."""
        with IsolatedCrossHostServer() as host, PlaywrightSession() as pw:
            tv, errs = pw.open_tv_page(host.base_url, local_storage=_seed_nas_storage())
            launch_home_app(tv, "nas-cinema", "NAS 影院")
            resume_poster = tv.locator("[data-focus-group='nas-resume'] >> text=蝙蝠侠：黑暗骑士").first
            resume_poster.wait_for(timeout=4000)
            resume_poster.click()
            tv.locator(".tv-pvc-stage").first.wait_for(timeout=4000)

            tv.keyboard.press("AudioVolumeDown")
            t_press = time.monotonic()
            tv.wait_for_timeout(150)
            hud = tv.locator("[data-testid='volume-hud']").first
            if hud.count() == 0:
                self.fail("[T3-PW-05] Right-edge thin glass vertical volume HUD not implemented (M3 not built)")
            self.assertTrue(hud.is_visible(), "[T3-PW-05] Volume HUD must appear immediately on AudioVolumeDown")
            hud.wait_for(state="hidden", timeout=3500)
            elapsed = time.monotonic() - t_press
            self.assertGreaterEqual(elapsed, 1.3, f"[T3-PW-05] Volume HUD dismissed too early ({elapsed:.2f}s < 1.3s)")
            self.assertFalse(hud.is_visible(), "[T3-PW-05] Volume HUD must auto-hide after ~1.5s")
            self.assertEqual(errs, [])

    def test_t3_pw_07_single_user_subtraction_x_nas_store(self) -> None:
        """[T3-PW-07] [F2] [F16] [F18] F2 (Single-User UI Subtraction) x F16/F18 (NAS Cinema .default store)."""
        with IsolatedCrossHostServer() as host, PlaywrightSession() as pw:
            tv, errs = pw.open_tv_page(host.base_url, local_storage=_seed_nas_storage())
            body = tv.locator("body").inner_text()
            for forbidden in ["儿童模式", "切换成员", "家长控制", "Kids Mode"]:
                self.assertNotIn(forbidden, body, f"[T3-PW-07] F2 violation: found removed multi-user/kids text '{forbidden}'")

            # Open ControlCenter and verify no profile switcher
            tv.evaluate("() => window.__CORA_SPY__.emitRemote({type: 'control_center', action: 'open'})")
            tv.wait_for_timeout(300)
            self.assertGreater(tv.locator(".cc-panel").count(), 0, "[T3-PW-07] ControlCenter did not open")
            cc_body = tv.locator("body").inner_text()
            for forbidden in ["儿童模式", "切换成员", "成员管理"]:
                self.assertNotIn(forbidden, cc_body, f"[T3-PW-07] ControlCenter still renders '{forbidden}'")

            # Launch NAS Cinema and verify .default watch progress is preserved
            tv.keyboard.press("Escape")
            tv.locator(".cc-backdrop").wait_for(state="detached", timeout=3000)
            launch_home_app(tv, "nas-cinema", "NAS 影院")
            nas_body = tv.locator("body").inner_text()
            self.assertIn("继续观看", nas_body, "[T3-PW-07] NAS Cinema failed to read watchHistoryByProfile.default")
            self.assertEqual(errs, [])

    def test_t3_pw_16_homescreen_folders_x_bilibili_cora_react(self) -> None:
        """[T3-PW-16] [F7] [F19] F7 (HomeScreen Folders & Context Menu) x F19 (Bilibili cora-react App)."""
        bili_bundle = APPS_ROOT / "coratvos-bilibili" / "dist" / "bundle.js"
        if not bili_bundle.exists():
            self.fail("[T3-PW-16] coratvos-bilibili/dist/bundle.js missing (M6 not built)")

        with IsolatedCrossHostServer(copy_apps=["coratvos-bilibili"]) as host, PlaywrightSession() as pw:
            tv, errs = pw.open_tv_page(host.base_url)
            bili_icon = tv.locator(".home-grid-items >> text=哔哩哔哩").first
            bili_icon.wait_for(timeout=6000)
            bili_icon.scroll_into_view_if_needed()
            # Trigger context menu via right-click (onContextMenu)
            bili_icon.click(button="right")
            tv.wait_for_timeout(250)

            menu = tv.locator("[data-testid='home-context-menu']").first
            txt = menu.inner_text() if menu.count() > 0 else tv.locator("body").inner_text()
            if "新建文件夹" not in txt and "移入文件夹" not in txt:
                self.fail("[T3-PW-16] F7 HomeScreen folder context menu not rendered on long-press (M3 not built)")
            tv.locator("[data-testid='home-context-menu'] >> text=/新建文件夹|移入文件夹/").first.click()
            tv.wait_for_timeout(300)
            self.assertGreater(
                tv.locator(".app-folder-icon, .app-folder-grid").count(),
                0,
                "[T3-PW-16] 5:3 folder tile not created",
            )
            self.assertEqual(errs, [])

    def test_t3_pw_18_cinema_noir_glass_guardrail_x_nas_and_bilibili(self) -> None:
        """[T3-PW-18] [F1] [F15] [F21] F1 (Cinema Noir Glass <=3 backdrop-filter layers, no SVG Liquid Glass) x F15/F21."""
        glass_audit_js = """() => {
          const svgFilters = document.querySelectorAll('feDisplacementMap, feTurbulence');
          const els = Array.from(document.querySelectorAll('*'));
          let maxGlassDepth = 0;
          for (const el of els) {
            const st = getComputedStyle(el);
            const bf = st.backdropFilter || st.webkitBackdropFilter || '';
            if (!bf || bf === 'none') continue;
            let depth = 1;
            let cur = el.parentElement;
            while (cur) {
              const pst = getComputedStyle(cur);
              const pbf = pst.backdropFilter || pst.webkitBackdropFilter || '';
              if (pbf && pbf !== 'none') depth++;
              cur = cur.parentElement;
            }
            if (depth > maxGlassDepth) maxGlassDepth = depth;
          }
          return { svgLiquidGlassCount: svgFilters.length, maxGlassDepth };
        }"""
        with IsolatedCrossHostServer(copy_apps=["coratvos-bilibili"]) as host, PlaywrightSession() as pw:
            tv, errs = pw.open_tv_page(host.base_url, local_storage=_seed_nas_storage())
            launch_home_app(tv, "nas-cinema", "NAS 影院")

            audit_nas = tv.evaluate(glass_audit_js)
            self.assertEqual(audit_nas["svgLiquidGlassCount"], 0, "[T3-PW-18] F1 violation in NAS Cinema: Liquid Glass SVG refraction filter found")
            self.assertLessEqual(audit_nas["maxGlassDepth"], 3, f"[T3-PW-18] F1 violation in NAS Cinema: >3 stacked backdrop-filter glass layers ({audit_nas['maxGlassDepth']})")

            # Return home and launch coratvos-bilibili to audit it as well
            tv.evaluate("() => window.__CORA_SPY__.emitRemote({type: 'home', action: 'force_quit'})")
            tv.wait_for_timeout(300)
            tv.route(
                "**/api/app-rpc/bilibili",
                lambda r: r.fulfill(
                    status=200,
                    content_type="application/json",
                    body=json.dumps({
                        "ok": True,
                        "items": [
                            {"bvid": "BV1PW18", "title": "电影级画质", "cover": "", "author": "UP"}
                        ],
                    }),
                ),
            )
            launch_home_app(tv, "bilibili", "哔哩哔哩")
            tv.wait_for_timeout(500)
            audit_bili = tv.evaluate(glass_audit_js)
            self.assertEqual(audit_bili["svgLiquidGlassCount"], 0, "[T3-PW-18] F1 violation in Bilibili: Liquid Glass SVG refraction filter found")
            self.assertLessEqual(audit_bili["maxGlassDepth"], 3, f"[T3-PW-18] F1 violation in Bilibili: >3 stacked backdrop-filter glass layers ({audit_bili['maxGlassDepth']})")
            self.assertEqual(errs, [])

    def test_t3_pw_22_aerial_screensaver_x_gestures_and_compact_fallback(self) -> None:
        """[T3-PW-22] [F8] [F6] [F1] F8 (4K Aerial Screensaver) x F6 (Gestures) & F1 (Compact Fallback)."""
        with IsolatedCrossHostServer(memory_tier="compact") as host, PlaywrightSession() as pw:
            tv, errs = pw.open_tv_page(host.base_url)
            status_code, status_json = host.fetch_json("/api/system/status")
            self.assertEqual(status_code, 200)
            if "memoryTier" not in status_json:
                self.fail("[T3-PW-22] /api/system/status missing memoryTier (M1 not built)")

            tv.evaluate("() => window.__CORA_SPY__.emitRemote({type: 'control_center', action: 'open'})")
            tv.wait_for_timeout(250)
            tv.locator(".cc-tile:has-text('屏保'), .cc-tile:has-text('Screensaver')").first.click()
            tv.wait_for_timeout(400)
            ss = tv.locator(".tv-screensaver, .screensaver-overlay, [data-testid='screensaver']").first
            self.assertGreater(ss.count(), 0, "[T3-PW-22] screensaver failed to activate from ControlCenter in compact tier")
            video_count = tv.locator(".tv-screensaver video, .screensaver-overlay video, [data-testid='screensaver'] video").count()
            self.assertEqual(video_count, 0, "[T3-PW-22] compact memoryTier must fall back to lightweight illustration screensaver (no <video>)")
            self.assertEqual(errs, [])

        with IsolatedCrossHostServer(memory_tier="standard") as host, PlaywrightSession() as pw:
            tv, errs = pw.open_tv_page(host.base_url)
            tv.evaluate("() => window.__CORA_SPY__.emitRemote({type: 'control_center', action: 'open'})")
            tv.wait_for_timeout(250)
            tv.locator(".cc-tile:has-text('屏保'), .cc-tile:has-text('Screensaver')").first.click()
            tv.wait_for_timeout(400)
            ss = tv.locator(".tv-screensaver, .screensaver-overlay, [data-testid='screensaver']").first
            self.assertGreater(ss.count(), 0, "[T3-PW-22] screensaver failed to activate from ControlCenter")
            has_aerial_video = tv.locator(".tv-screensaver video, .screensaver-overlay video, [data-testid='screensaver'] video").count() > 0
            if not has_aerial_video:
                self.fail("[T3-PW-22] F8 4K aerial video screensaver not mounted in standard memoryTier (M4 not built)")
            self.assertEqual(errs, [])

    def test_t3_pw_23_oobe_wizard_x_audio_output_and_phone_sync(self) -> None:
        """[T3-PW-23] [F9] [F5] [F3] F9 (Fullscreen OOBE Wizard) x F5 (Audio Output) & F3 (Phone Sync)."""
        with IsolatedCrossHostServer() as host, PlaywrightSession() as pw:
            tv, errs = pw.open_tv_page(
                host.base_url,
                local_storage={"coraos_system_prefs_v1": json.dumps({"language": "zh-CN"})},
                oobe_completed=False,
            )
            body = tv.locator("body").inner_text()
            if "English" not in body and "简体中文" not in body:
                self.fail("[T3-PW-23] F9 fullscreen OOBE language step not rendered on fresh boot (M3 not built)")

            # Step 1 -> Step 2: verify QR SVG renders (wait past AnimatePresence mode="wait" exit)
            tv.locator("[data-focus-group='oobe-step1-actions'] button").first.click()
            qr_svg = tv.locator("[data-oobe-step='2'] .oobe-qr-svg").first
            qr_svg.wait_for(timeout=3000)
            self.assertGreater(
                tv.locator("[data-oobe-step='2'] .oobe-qr-svg").count(),
                0,
                "[T3-PW-23] OOBE Step 2 QR sync SVG not rendered",
            )

            # Step 2 -> Step 3: verify audio output devices & 4K HDR detection render
            tv.locator("[data-focus-group='oobe-step2-next'] button").first.click()
            av_grid = tv.locator("[data-oobe-step='3'] .oobe-av-grid").first
            av_grid.wait_for(timeout=3000)
            step3_text = tv.locator("[data-oobe-step='3']").inner_text()
            self.assertIn("HDMI TV Audio", step3_text, "[T3-PW-23] OOBE Step 3 missing audio output device")
            self.assertTrue(
                "3840" in step3_text or "HDR" in step3_text,
                f"[T3-PW-23] OOBE Step 3 missing 4K/HDR display detection: {step3_text}",
            )
            self.assertEqual(errs, [])

    def test_t3_pw_25_no_bt_auto_reconnect_popup_x_control_center(self) -> None:
        """[T3-PW-25] [F4] [F5] F4 (Red Line: No BT Auto-Reconnect Popup) x F5 (Control Center)."""
        with IsolatedCrossHostServer() as host, PlaywrightSession() as pw:
            host.update_system_status(
                {"bluetooth": {"supported": True, "powered": True, "devices": [{"mac": "AA:BB:CC:DD:EE:FF", "name": "AirPods Pro", "connected": True}]}}
            )
            tv, errs = pw.open_tv_page(host.base_url)
            tv.wait_for_timeout(800)
            body = tv.locator("body").inner_text()
            for forbidden in ["已自动重连", "蓝牙耳机已连接", "点击切换蓝牙音频"]:
                self.assertNotIn(forbidden, body, f"[T3-PW-25] F4 Red Line violation: unsolicited BT reconnect popup '{forbidden}'")

            tv.evaluate("() => window.__CORA_SPY__.emitRemote({type: 'control_center', action: 'open'})")
            cc_panel = tv.locator(".cc-panel").first
            cc_panel.wait_for(timeout=3000)
            self.assertTrue(cc_panel.is_visible(), "[T3-PW-25] ControlCenter .cc-panel did not render")
            cc_body = tv.locator("body").inner_text()
            for forbidden in ["已自动重连", "蓝牙耳机已连接", "点击切换蓝牙音频"]:
                self.assertNotIn(forbidden, cc_body, f"[T3-PW-25] F4 Red Line violation inside ControlCenter: '{forbidden}'")
            self.assertEqual(errs, [])


if __name__ == "__main__":
    unittest.main()
