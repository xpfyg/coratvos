#!/usr/bin/env python3.13
"""Tier 5 Real Chromium Two-Screen Regression Tests (Findings 1 & 2 from Iter 10)."""

from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

HARNESS_DIR = str(Path(__file__).resolve().parents[1] / "harness")
if HARNESS_DIR not in sys.path:
    sys.path.insert(0, HARNESS_DIR)

from browser_playwright import (
    IsolatedCrossHostServer,
    PlaywrightSession,
    launch_home_app,
)


class TestTier5OverlayAndRemoteBrowser(unittest.TestCase):
    def test_t5_adv_26_system_overlay_isolation_chromium(self) -> None:
        """[T5-ADV-26] [F5] [F6] [F10] [F12] System overlays (ControlCenter, CoraAgentHUD) isolate nav/Back/passthrough over CastingPlayerOverlay, GameStage, and InstalledAppStage."""
        with IsolatedCrossHostServer() as host, PlaywrightSession() as pw:
            # Install a minimal genuine web app in host.extra_apps_root for InstalledAppStage verification
            assert host.extra_apps_root is not None
            inst_dir = host.extra_apps_root / "t5-demo-installed"
            inst_dir.mkdir(parents=True, exist_ok=True)
            (inst_dir / "app.json").write_text(
                json.dumps(
                    {
                        "id": "t5-demo-installed",
                        "name": "DemoInstalled",
                        "version": "1.0.0",
                        "runtime": "web",
                        "entry": "index.html",
                    }
                ),
                encoding="utf-8",
            )
            (inst_dir / "index.html").write_text(
                "<!doctype html><html><body><button id='inst-btn-1'>InstBtn1</button><button id='inst-btn-2'>InstBtn2</button></body></html>",
                encoding="utf-8",
            )

            tv, errs = pw.open_tv_page(host.base_url)

            # 1) CastingPlayerOverlay (TVPlayerViewController) + ControlCenter + CoraAgentHUD
            tv.evaluate(
                """() => window.__CORA_SPY__.emitRemote({
                  type: 'cast',
                  action: 'open',
                  sessionId: 't5-cast-1',
                  url: 'https://example.invalid/cast.mp4',
                  title: 'Cast Test Movie'
                })"""
            )
            tv.locator(".cora-casting-overlay .tv-pvc-stage").wait_for(timeout=4000)
            tv.evaluate("() => window.__CORA_SPY__.clear()")

            tv.keyboard.press("F8")
            tv.locator(".cc-panel").wait_for(timeout=3000)

            before_focus = tv.locator(".cc-panel .is-focused").first.inner_text()
            tv.keyboard.press("ArrowRight")
            tv.wait_for_timeout(120)
            after_focus = tv.locator(".cc-panel .is-focused").first.inner_text()
            self.assertNotEqual(
                before_focus.strip(),
                after_focus.strip(),
                f"[T5-ADV-26] ArrowRight inside ControlCenter over CastingPlayerOverlay did not move focus (still {before_focus!r})",
            )

            # Verify no seekDelta / togglePlay / drawer leaked to CastingPlayerOverlay
            leaked_msgs = tv.evaluate(
                "() => window.__CORA_SPY__.messages.filter(m => m && (m.type === 'nativePlayer.seekDelta' || m.type === 'nativePlayer.togglePlay'))"
            )
            self.assertEqual(leaked_msgs, [], f"[T5-ADV-26] Player commands leaked while ControlCenter open: {leaked_msgs}")
            self.assertEqual(tv.locator(".tv-pvc-drawer").count(), 0)

            # Move back to first tile (Cora AI) and press Enter -> opens CoraAgentHUD
            tv.keyboard.press("ArrowLeft")
            tv.wait_for_timeout(80)
            tv.keyboard.press("Enter")
            tv.locator(".cora-edge").wait_for(timeout=3000)
            tv.locator(".cc-panel").wait_for(state="detached", timeout=3000)

            # ArrowDown inside CoraAgentHUD must NOT open TVPlayerViewController drawer behind it
            tv.keyboard.press("ArrowDown")
            tv.wait_for_timeout(150)
            self.assertEqual(tv.locator(".tv-pvc-drawer").count(), 0, "[T5-ADV-26] TVPlayerViewController drawer opened behind CoraAgentHUD")

            # Dismiss CoraAgentHUD and close CastingPlayerOverlay
            tv.evaluate("() => window.__CORA_SPY__.emitRemote({ type: 'nav', key: 'back' })")
            tv.locator(".cora-edge").wait_for(state="detached", timeout=3000)
            tv.evaluate("() => window.__CORA_SPY__.emitRemote({ type: 'cast', action: 'stop', sessionId: 't5-cast-1' })")
            tv.locator(".cora-casting-overlay").wait_for(state="detached", timeout=3000)

            # 2) GameStage (passthroughMode=true) + ControlCenter
            launch_home_app(tv, "ai-arcade", "游戏工坊")
            tv.locator(".arcade-scroll").wait_for(timeout=4000)
            tv.locator("[data-focus-group='arcade-hero-actions'] button").first.click()
            tv.locator(".arcade-stage iframe.arcade-iframe").wait_for(timeout=4000)
            tv.wait_for_timeout(200)

            tv.keyboard.press("F8")
            tv.locator(".cc-panel").wait_for(timeout=3000)
            g_before = tv.locator(".cc-panel .is-focused").first.inner_text()
            tv.keyboard.press("ArrowDown")
            tv.wait_for_timeout(120)
            g_after = tv.locator(".cc-panel .is-focused").first.inner_text()
            self.assertNotEqual(
                g_before.strip(),
                g_after.strip(),
                f"[T5-ADV-26] ArrowDown inside ControlCenter over GameStage passthrough did not move focus (still {g_before!r})",
            )

            # Escape closes ControlCenter and restores GameStage
            tv.keyboard.press("Escape")
            tv.locator(".cc-panel").wait_for(state="detached", timeout=3000)
            tv.evaluate("() => window.__CORA_SPY__.emitRemote({ type: 'home', action: 'force_quit' })")
            tv.locator(".home-grid-items >> text=DemoInstalled").first.wait_for(timeout=4000)

            # 3) InstalledAppStage + ControlCenter + remote nav:back
            launch_home_app(tv, "t5-demo-installed", "DemoInstalled")
            tv.locator("iframe[title='DemoInstalled']").wait_for(timeout=4000)

            tv.keyboard.press("F8")
            tv.locator(".cc-panel").wait_for(timeout=3000)
            tv.evaluate("() => window.__CORA_SPY__.emitRemote({ type: 'nav', key: 'back' })")
            tv.locator(".cc-panel").wait_for(state="detached", timeout=3000)
            self.assertGreater(
                tv.locator("iframe[title='DemoInstalled']").count(),
                0,
                "[T5-ADV-26] Remote nav:back over ControlCenter exited InstalledAppStage instead of closing ControlCenter",
            )

            # Subsequent remote nav:back (now without ControlCenter) exits InstalledAppStage cleanly (suspends to keepAlive / hidden)
            tv.evaluate("() => window.__CORA_SPY__.emitRemote({ type: 'nav', key: 'back' })")
            tv.locator("iframe[title='DemoInstalled']").wait_for(state="hidden", timeout=3000)
            self.assertEqual(errs, [], f"[T5-ADV-26] Unexpected TV console/page errors: {errs}")

    def test_t5_adv_27_remoteweb_nas_play_smart_deck_chromium(self) -> None:
        """[T5-ADV-27] [F3] [F12] [F15] [F21] RemoteWeb renders #live-seek-slider, #live-video-title, #live-seek-time, and [data-media='drawer'] for state.scene === 'nas.play' and dispatches seekTo / media.drawer."""
        with IsolatedCrossHostServer() as host, PlaywrightSession() as pw:
            remote, rem_errs = pw.open_remote_page(host.base_url)
            remote.wait_for_timeout(400)

            host.update_state(
                {
                    "scene": "nas.play",
                    "activeAppName": "NAS 影院",
                    "player": {
                        "title": "沙丘2 · 4K HDR",
                        "duration": 600,
                        "currentTime": 120,
                        "paused": False,
                        "subtitlesEnabled": True,
                    },
                }
            )

            remote.locator("#live-seek-slider").wait_for(timeout=4000)
            self.assertEqual(remote.locator("#live-video-title").inner_text().strip(), "沙丘2 · 4K HDR")
            self.assertEqual(remote.locator("#live-seek-time").inner_text().strip(), "02:00 / 10:00")
            self.assertGreater(remote.locator("[data-media='drawer']").count(), 0)

            # Dispatch media.drawer
            before_n = len(host.get_commands())
            remote.locator("[data-media='drawer']").first.click()
            remote.wait_for_timeout(200)
            cmds = host.get_commands(since=before_n)
            self.assertTrue(
                any(c.get("cmd", {}).get("type") == "media" and c.get("cmd", {}).get("action") == "drawer" for c in cmds),
                f"[T5-ADV-27] Clicking [data-media='drawer'] under nas.play did not dispatch media.drawer: {cmds}",
            )

            # Dispatch seekTo via #live-seek-slider
            before_n = len(host.get_commands())
            remote.locator("#live-seek-slider").evaluate(
                """(el) => {
                  el.value = '240';
                  el.dispatchEvent(new Event('input', { bubbles: true }));
                  el.dispatchEvent(new Event('change', { bubbles: true }));
                }"""
            )
            remote.wait_for_timeout(200)
            cmds = host.get_commands(since=before_n)
            self.assertTrue(
                any(
                    c.get("cmd", {}).get("type") == "player"
                    and c.get("cmd", {}).get("action") == "seekTo"
                    and c.get("cmd", {}).get("value") == 240
                    for c in cmds
                ),
                f"[T5-ADV-27] Changing #live-seek-slider under nas.play did not dispatch player.seekTo(240): {cmds}",
            )
            self.assertEqual(rem_errs, [], f"[T5-ADV-27] Unexpected RemoteWeb page errors: {rem_errs}")

    def test_t5_adv_28_casting_app_switcher_and_launch_teardown_chromium(self) -> None:
        """[T5-ADV-28] [F5] [F6] [F10] [F12] Active DLNA cast renders AppSwitcher (F9) on top, and launching an app (ControlCenter -> 系统设置) terminates DLNA cast cleanly."""
        with IsolatedCrossHostServer() as host, PlaywrightSession() as pw:
            tv, errs = pw.open_tv_page(host.base_url)

            # Start active DLNA cast
            tv.evaluate(
                """() => window.__CORA_SPY__.emitRemote({
                  type: 'cast',
                  action: 'open',
                  sessionId: 't5-cast-bug1',
                  url: 'https://example.invalid/bug1.mp4',
                  title: 'Cast Bug1 Movie'
                })"""
            )
            tv.locator(".cora-casting-overlay .tv-pvc-stage").wait_for(timeout=4000)

            # 1) F9 opens AppSwitcher visibly ON TOP of CastingPlayerOverlay
            tv.keyboard.press("F9")
            tv.locator(".app-switcher-backdrop").wait_for(timeout=3000)
            hit_info = tv.evaluate(
                """() => {
                  const sw = document.querySelector('.app-switcher-backdrop');
                  const cast = document.querySelector('.cora-casting-overlay');
                  const hit = document.elementFromPoint(960, 540);
                  return {
                    swZ: sw ? Number(getComputedStyle(sw).zIndex) : -1,
                    castZ: cast ? Number(getComputedStyle(cast).zIndex) : -1,
                    insideSwitcher: Boolean(sw && hit && sw.contains(hit)),
                    insideCast: Boolean(cast && hit && cast.contains(hit))
                  };
                }"""
            )
            self.assertGreater(
                hit_info["swZ"],
                hit_info["castZ"],
                f"[T5-ADV-28] AppSwitcher z-index must exceed CastingPlayerOverlay: {hit_info}",
            )
            self.assertTrue(hit_info["insideSwitcher"], f"[T5-ADV-28] elementFromPoint(960, 540) did not hit AppSwitcher: {hit_info}")
            self.assertFalse(hit_info["insideCast"], f"[T5-ADV-28] CastingPlayerOverlay occluded AppSwitcher: {hit_info}")

            # Escape closes AppSwitcher back to CastingPlayerOverlay
            tv.keyboard.press("Escape")
            tv.locator(".app-switcher-backdrop").wait_for(state="detached", timeout=3000)
            tv.locator(".cora-casting-overlay .tv-pvc-stage").wait_for(timeout=3000)

            # 2) F8 -> ControlCenter -> System Settings terminates DLNA cast & renders .app-host on top
            tv.evaluate("() => window.__CORA_SPY__.clear()")
            tv.keyboard.press("F8")
            tv.locator(".cc-panel").wait_for(timeout=3000)
            settings_tile = tv.locator(".cc-panel .cc-tile", has_text="系统设置").first
            settings_tile.wait_for(timeout=3000)
            settings_tile.click()

            tv.locator(".cora-casting-overlay").wait_for(state="detached", timeout=4000)
            tv.locator(".cc-backdrop").wait_for(state="detached", timeout=3000)
            tv.locator(".app-host .app-host-card").first.wait_for(timeout=4000)
            tv.wait_for_function(
                "() => { const h = document.querySelector('.app-host'); const hit = document.elementFromPoint(960, 540); return Boolean(h && hit && h.contains(hit)); }",
                timeout=3000,
            )

            launch_info = tv.evaluate(
                """() => {
                  const hostEl = document.querySelector('.app-host');
                  const hit = document.elementFromPoint(960, 540);
                  return {
                    castingDataset: document.documentElement.dataset.coraCastingActive || null,
                    castCount: document.querySelectorAll('.cora-casting-overlay').length,
                    appHostCount: document.querySelectorAll('.app-host').length,
                    hitInsideHost: Boolean(hostEl && hit && hostEl.contains(hit)),
                    hitClass: hit ? hit.className : null,
                    stopMsgs: window.__CORA_SPY__.messages.filter(m => m && m.type === 'nativePlayer.stop').length
                  };
                }"""
            )
            self.assertIsNone(launch_info["castingDataset"], f"[T5-ADV-28] dataset.coraCastingActive remained set: {launch_info}")
            self.assertEqual(launch_info["castCount"], 0, f"[T5-ADV-28] CastingPlayerOverlay stayed mounted: {launch_info}")
            self.assertTrue(launch_info["hitInsideHost"], f"[T5-ADV-28] .app-host was not visibly on top: {launch_info}")
            self.assertGreater(launch_info["stopMsgs"], 0, f"[T5-ADV-28] Expected nativePlayer.stop on cast teardown: {launch_info}")
            self.assertEqual(errs, [], f"[T5-ADV-28] Unexpected TV console/page errors (check tv-settings wifi?. guard): {errs}")

    def test_t5_adv_29_cross_modal_gating_screensaver_and_player_isolation_chromium(self) -> None:
        """[T5-ADV-29] [F5] [F6] [F8] [F9] [F12] Gates F8/F9 behind OobeSetupOverlay/CoraAgentHUD/ScreensaverOverlay, isolates Screensaver remote home/cc, and isolates occluded player media.drawer/togglePlay."""
        with IsolatedCrossHostServer() as host, PlaywrightSession() as pw:
            # 1) OobeSetupOverlay + F8/F9 must not mount ControlCenter/AppSwitcher or steal Back
            tv_oobe, oobe_errs = pw.open_tv_page(host.base_url, oobe_completed=False)
            tv_oobe.goto(f"{host.base_url}/tv/?oobe=1", wait_until="domcontentloaded")
            tv_oobe.locator("[data-cora-oobe-fullscreen='true']").wait_for(timeout=4000)
            tv_oobe.locator("[data-focus-group='oobe-step1-actions'] button").first.wait_for(timeout=4000)
            tv_oobe.locator("[data-focus-group='oobe-step1-actions'] button").first.click()
            tv_oobe.locator("[data-oobe-step='2']").wait_for(timeout=3000)

            tv_oobe.keyboard.press("F8")
            tv_oobe.wait_for_timeout(120)
            self.assertEqual(tv_oobe.locator(".cc-panel").count(), 0, "[T5-ADV-29] F8 mounted ControlCenter behind OobeSetupOverlay")

            tv_oobe.keyboard.press("F9")
            tv_oobe.wait_for_timeout(120)
            self.assertEqual(tv_oobe.locator(".app-switcher-backdrop").count(), 0, "[T5-ADV-29] F9 mounted AppSwitcher behind OobeSetupOverlay")

            tv_oobe.evaluate("() => window.__CORA_SPY__.emitRemote({ type: 'nav', key: 'back' })")
            tv_oobe.locator("[data-oobe-step='1']").wait_for(timeout=3000)
            self.assertEqual(oobe_errs, [], f"[T5-ADV-29] Unexpected OOBE page errors: {oobe_errs}")

            # 2) CoraAgentHUD + F8/F9 must not mount ControlCenter/AppSwitcher or steal Back
            tv, errs = pw.open_tv_page(host.base_url)
            tv.keyboard.press("Tab")
            tv.locator(".cora-edge").wait_for(timeout=3000)

            tv.keyboard.press("F8")
            tv.wait_for_timeout(120)
            self.assertEqual(tv.locator(".cc-panel").count(), 0, "[T5-ADV-29] F8 mounted ControlCenter behind CoraAgentHUD")

            tv.keyboard.press("F9")
            tv.wait_for_timeout(120)
            self.assertEqual(tv.locator(".app-switcher-backdrop").count(), 0, "[T5-ADV-29] F9 mounted AppSwitcher behind CoraAgentHUD")

            tv.evaluate("() => window.__CORA_SPY__.emitRemote({ type: 'nav', key: 'back' })")
            tv.locator(".cora-edge").wait_for(state="detached", timeout=3000)

            # 3) ScreensaverOverlay over foreground app (nas-cinema) + remote nav:right / control_center / home
            launch_home_app(tv, "nas-cinema", "NAS 影院")
            tv.locator(".app-host .app-host-card").first.wait_for(timeout=4000)

            # Trigger Screensaver via ControlCenter tile
            tv.keyboard.press("F8")
            tv.locator(".cc-panel").wait_for(timeout=3000)
            tv.locator(".cc-panel .cc-tile", has_text="立即屏保").first.click()
            tv.locator(".tv-screensaver").wait_for(timeout=3000)
            tv.locator(".cc-panel").wait_for(state="detached", timeout=3000)

            # Remote nav:right switches scene while keeping screensaver active
            title_before = tv.locator(".tv-ss-loc-title").inner_text()
            tv.evaluate("() => window.__CORA_SPY__.emitRemote({ type: 'nav', key: 'right' })")
            tv.wait_for_timeout(150)
            title_after = tv.locator(".tv-ss-loc-title").inner_text()
            self.assertNotEqual(title_before, title_after, "[T5-ADV-29] Remote nav:right did not switch Screensaver scene")
            self.assertEqual(tv.locator(".tv-screensaver").count(), 1)

            # Remote control_center only wakes screensaver (does NOT open ControlCenter)
            tv.evaluate("() => window.__CORA_SPY__.emitRemote({ type: 'control_center', action: 'toggle' })")
            tv.locator(".tv-screensaver").wait_for(state="detached", timeout=3000)
            tv.wait_for_timeout(120)
            self.assertEqual(tv.locator(".cc-panel").count(), 0, "[T5-ADV-29] Remote control_center leaked through ScreensaverOverlay")
            self.assertGreater(tv.locator(".app-host .app-host-card").count(), 0, "[T5-ADV-29] Foreground app exited on wake")

            # Re-open Screensaver, then remote home only wakes screensaver (does NOT exit foreground app)
            tv.keyboard.press("F8")
            tv.locator(".cc-panel").wait_for(timeout=3000)
            tv.locator(".cc-panel .cc-tile", has_text="立即屏保").first.click()
            tv.locator(".tv-screensaver").wait_for(timeout=3000)
            tv.locator(".cc-panel").wait_for(state="detached", timeout=3000)

            tv.evaluate("() => window.__CORA_SPY__.emitRemote({ type: 'home' })")
            tv.locator(".tv-screensaver").wait_for(state="detached", timeout=3000)
            tv.wait_for_timeout(200)
            self.assertTrue(
                tv.locator(".app-host .app-host-card").first.is_visible(),
                "[T5-ADV-29] Remote home while Screensaver active exited foreground nas-cinema app",
            )

            # 4) ControlCenter over TVPlayerViewController + remote media.drawer & player.togglePlay must be ignored
            tv.evaluate(
                """() => window.__CORA_SPY__.emitRemote({
                  type: 'cast',
                  action: 'open',
                  sessionId: 't5-cast-bug2',
                  url: 'https://example.invalid/bug2.mp4',
                  title: 'Cast Bug2 Movie'
                })"""
            )
            tv.locator(".cora-casting-overlay .tv-pvc-stage").wait_for(timeout=4000)
            tv.keyboard.press("F8")
            tv.locator(".cc-panel").wait_for(timeout=3000)
            tv.evaluate("() => window.__CORA_SPY__.clear()")

            tv.evaluate("() => window.__CORA_SPY__.emitRemote({ type: 'media', action: 'drawer' })")
            tv.evaluate("() => window.__CORA_SPY__.emitRemote({ type: 'player', action: 'togglePlay' })")
            tv.wait_for_timeout(150)

            self.assertEqual(tv.locator(".tv-pvc-drawer").count(), 0, "[T5-ADV-29] media.drawer operated occluded TVPlayerViewController")
            toggle_msgs = tv.evaluate(
                "() => window.__CORA_SPY__.messages.filter(m => m && m.type === 'nativePlayer.togglePlay')"
            )
            self.assertEqual(toggle_msgs, [], f"[T5-ADV-29] player.togglePlay operated occluded TVPlayerViewController: {toggle_msgs}")
            self.assertEqual(errs, [], f"[T5-ADV-29] Unexpected TV console/page errors: {errs}")

    def test_t5_adv_31_dlna_cast_home_force_quit_and_double_tap_teardown_chromium(self) -> None:
        """[T5-ADV-31] [F6] [F10] [F12] Active DLNA cast tears down cleanly on single Home, force_quit, and double-tap Home, clearing dataset.coraCastingActive, stopping nativePlayer/DLNA, never leaving .cora-casting-overlay behind AppSwitcher, and restoring RemoteWeb to launcher."""
        with IsolatedCrossHostServer() as host, PlaywrightSession() as pw:
            tv, errs = pw.open_tv_page(host.base_url)
            remote, rem_errs = pw.open_remote_page(host.base_url)
            remote.wait_for_timeout(300)

            stop_dlna_calls: list[str] = []

            def handle_stop_dlna(route) -> None:
                stop_dlna_calls.append(route.request.url)
                route.fulfill(
                    status=200,
                    content_type="application/json",
                    body=json.dumps({"ok": True}),
                )

            tv.route("**/api/casting/dlna/stop", handle_stop_dlna)

            def start_cast(session_id: str) -> None:
                tv.evaluate(
                    f"""() => {{
                      window.__CORA_SPY__.clear();
                      window.__CORA_SPY__.emitRemote({{
                        type: 'cast',
                        action: 'open',
                        sessionId: '{session_id}',
                        url: 'https://example.invalid/{session_id}.mp4',
                        title: 'Cast {session_id}'
                      }});
                    }}"""
                )
                tv.locator(".cora-casting-overlay .tv-pvc-stage").wait_for(timeout=4000)
                tv.wait_for_function(
                    "() => document.documentElement.dataset.coraCastingActive === '1'",
                    timeout=3000,
                )

            # 1) Single-tap Home tears down cast & restores launcher remote sync
            stop_dlna_calls.clear()
            start_cast("t5-cast-home-1")
            host.update_state({"scene": "nas.play", "activeAppName": "DLNA 投屏", "player": {"title": "Cast t5-cast-home-1", "duration": 120, "currentTime": 10}})
            remote.locator("#live-seek-slider").wait_for(timeout=3000)

            tv.evaluate("() => window.__CORA_SPY__.emitRemote({ type: 'home' })")
            tv.locator(".cora-casting-overlay").wait_for(state="detached", timeout=4000)
            tv.wait_for_function(
                "() => !document.documentElement.dataset.coraCastingActive",
                timeout=3000,
            )
            diag1 = tv.evaluate(
                """() => ({
                  castCount: document.querySelectorAll('.cora-casting-overlay').length,
                  switcherCount: document.querySelectorAll('.app-switcher-backdrop').length,
                  castingDataset: document.documentElement.dataset.coraCastingActive || null,
                  stopMsgs: window.__CORA_SPY__.ofType('nativePlayer.stop').length,
                  syncStates: window.__CORA_SPY__.ofType('syncState')
                })"""
            )
            self.assertEqual(diag1["castCount"], 0, f"[T5-ADV-31] Single Home left .cora-casting-overlay mounted: {diag1}")
            self.assertEqual(diag1["switcherCount"], 0, f"[T5-ADV-31] Single Home opened AppSwitcher: {diag1}")
            self.assertIsNone(diag1["castingDataset"], f"[T5-ADV-31] Single Home left dataset.coraCastingActive: {diag1}")
            self.assertGreater(diag1["stopMsgs"], 0, f"[T5-ADV-31] Single Home did not call nativePlayer.stop: {diag1}")
            self.assertGreater(len(stop_dlna_calls), 0, "[T5-ADV-31] Single Home did not call /api/casting/dlna/stop")
            self.assertTrue(
                diag1["syncStates"] and diag1["syncStates"][-1].get("scene") == "launcher",
                f"[T5-ADV-31] Expected final syncState scene==='launcher', got {diag1['syncStates']}",
            )
            # Propagate launcher sync to CrossHost and verify RemoteWeb exits nas.play live-seek deck
            launcher_patch = {k: v for k, v in diag1["syncStates"][-1].items() if k != "type"}
            host.update_state(launcher_patch)
            remote.locator("#live-seek-slider").wait_for(state="hidden", timeout=3000)

            # 2) force_quit tears down cast cleanly
            tv.wait_for_timeout(500)  # clear 450ms double-tap window
            stop_dlna_calls.clear()
            start_cast("t5-cast-force-2")
            tv.evaluate("() => window.__CORA_SPY__.emitRemote({ type: 'home', action: 'force_quit' })")
            tv.locator(".cora-casting-overlay").wait_for(state="detached", timeout=4000)
            tv.wait_for_function(
                "() => !document.documentElement.dataset.coraCastingActive",
                timeout=3000,
            )
            diag2 = tv.evaluate(
                """() => ({
                  castCount: document.querySelectorAll('.cora-casting-overlay').length,
                  castingDataset: document.documentElement.dataset.coraCastingActive || null,
                  stopMsgs: window.__CORA_SPY__.ofType('nativePlayer.stop').length,
                  syncStates: window.__CORA_SPY__.ofType('syncState')
                })"""
            )
            self.assertEqual(diag2["castCount"], 0, f"[T5-ADV-31] force_quit left .cora-casting-overlay mounted: {diag2}")
            self.assertIsNone(diag2["castingDataset"], f"[T5-ADV-31] force_quit left dataset.coraCastingActive: {diag2}")
            self.assertGreater(diag2["stopMsgs"], 0, f"[T5-ADV-31] force_quit did not call nativePlayer.stop: {diag2}")
            self.assertGreater(len(stop_dlna_calls), 0, "[T5-ADV-31] force_quit did not call /api/casting/dlna/stop")
            self.assertTrue(
                diag2["syncStates"] and diag2["syncStates"][-1].get("scene") == "launcher",
                f"[T5-ADV-31] Expected final syncState scene==='launcher' on force_quit, got {diag2['syncStates']}",
            )

            # 3) Double-tap Home never leaves .cora-casting-overlay mounted over Home or behind AppSwitcher
            tv.wait_for_timeout(500)
            stop_dlna_calls.clear()
            start_cast("t5-cast-dbl-3")
            tv.evaluate(
                """() => {
                  window.__CORA_SPY__.emitRemote({ type: 'home' });
                  setTimeout(() => window.__CORA_SPY__.emitRemote({ type: 'home' }), 80);
                }"""
            )
            tv.locator(".cora-casting-overlay").wait_for(state="detached", timeout=4000)
            tv.locator(".app-switcher-backdrop").wait_for(timeout=3000)
            diag3 = tv.evaluate(
                """() => ({
                  castCount: document.querySelectorAll('.cora-casting-overlay').length,
                  switcherCount: document.querySelectorAll('.app-switcher-backdrop').length,
                  castingDataset: document.documentElement.dataset.coraCastingActive || null,
                  stopMsgs: window.__CORA_SPY__.ofType('nativePlayer.stop').length
                })"""
            )
            self.assertEqual(diag3["castCount"], 0, f"[T5-ADV-31] Double-tap Home left .cora-casting-overlay behind AppSwitcher: {diag3}")
            self.assertIsNone(diag3["castingDataset"], f"[T5-ADV-31] Double-tap Home left dataset.coraCastingActive: {diag3}")
            self.assertGreater(diag3["stopMsgs"], 0, f"[T5-ADV-31] Double-tap Home did not call nativePlayer.stop: {diag3}")
            self.assertGreater(len(stop_dlna_calls), 0, "[T5-ADV-31] Double-tap Home did not call /api/casting/dlna/stop")

            self.assertEqual(errs, [], f"[T5-ADV-31] Unexpected TV errors: {errs}")
            self.assertEqual(rem_errs, [], f"[T5-ADV-31] Unexpected RemoteWeb errors: {rem_errs}")

    def test_t5_adv_32_control_center_sheets_dismiss_on_cast_open_chromium(self) -> None:
        """[T5-ADV-32] [F5] [F10] [F12] Open ControlCenter child <Sheet> (pairOpen / audioSheetOpen) dismisses immediately on incoming DLNA cast:open, leaving .cora-casting-overlay unobstructed and responsive to Space."""
        with IsolatedCrossHostServer() as host, PlaywrightSession() as pw:
            tv, errs = pw.open_tv_page(host.base_url)

            # 1) Quick Remote Pairing sheet (pairOpen) + cast:open
            tv.keyboard.press("F8")
            tv.locator(".cc-panel").wait_for(timeout=3000)
            tv.locator(".cc-panel .cc-tile", has_text="手机遥控").first.click()
            tv.locator(".tv-sheet").wait_for(timeout=3000)
            tv.locator(".cc-panel").wait_for(state="detached", timeout=3000)

            tv.evaluate(
                """() => {
                  window.__CORA_SPY__.clear();
                  window.__CORA_SPY__.emitRemote({
                    type: 'cast',
                    action: 'open',
                    sessionId: 't5-cast-sheet-pair',
                    url: 'https://example.invalid/pair-cast.mp4',
                    title: 'Cast Over Pair Sheet'
                  });
                }"""
            )
            tv.locator(".cora-casting-overlay .tv-pvc-stage").wait_for(timeout=4000)
            tv.locator(".tv-sheet").wait_for(state="detached", timeout=3000)
            tv.locator(".tv-sheet-backdrop").wait_for(state="detached", timeout=3000)

            pair_diag = tv.evaluate(
                """() => {
                  const cast = document.querySelector('.cora-casting-overlay');
                  const hit = document.elementFromPoint(960, 540);
                  return {
                    sheetCount: document.querySelectorAll('.tv-sheet').length,
                    backdropCount: document.querySelectorAll('.tv-sheet-backdrop').length,
                    castCount: document.querySelectorAll('.cora-casting-overlay').length,
                    hitInsideCast: Boolean(cast && hit && cast.contains(hit))
                  };
                }"""
            )
            self.assertEqual(pair_diag["sheetCount"], 0, f"[T5-ADV-32] pairOpen .tv-sheet stayed mounted on cast:open: {pair_diag}")
            self.assertEqual(pair_diag["backdropCount"], 0, f"[T5-ADV-32] pairOpen .tv-sheet-backdrop stayed mounted: {pair_diag}")
            self.assertTrue(pair_diag["hitInsideCast"], f"[T5-ADV-32] .cora-casting-overlay occluded after pairOpen: {pair_diag}")

            tv.evaluate("() => window.__CORA_SPY__.clear()")
            tv.keyboard.press("Space")
            tv.wait_for_timeout(120)
            toggle_after_pair = tv.evaluate("() => window.__CORA_SPY__.ofType('nativePlayer.togglePlay').length")
            self.assertGreater(toggle_after_pair, 0, "[T5-ADV-32] Space did not dispatch nativePlayer.togglePlay after pairOpen dismissal")

            # Stop cast before audioSheetOpen case
            tv.evaluate("() => window.__CORA_SPY__.emitRemote({ type: 'cast', action: 'stop', sessionId: 't5-cast-sheet-pair' })")
            tv.locator(".cora-casting-overlay").wait_for(state="detached", timeout=3000)

            # 2) Audio Output sheet (audioSheetOpen) + cast:open
            tv.keyboard.press("F8")
            tv.locator(".cc-panel").wait_for(timeout=3000)
            tv.locator(".cc-panel .cc-tile", has_text="音频输出设备").first.click()
            tv.locator(".tv-sheet").wait_for(timeout=3000)
            tv.locator(".cc-panel").wait_for(state="detached", timeout=3000)

            tv.evaluate(
                """() => {
                  window.__CORA_SPY__.clear();
                  window.__CORA_SPY__.emitRemote({
                    type: 'cast',
                    action: 'open',
                    sessionId: 't5-cast-sheet-audio',
                    url: 'https://example.invalid/audio-cast.mp4',
                    title: 'Cast Over Audio Sheet'
                  });
                }"""
            )
            tv.locator(".cora-casting-overlay .tv-pvc-stage").wait_for(timeout=4000)
            tv.locator(".tv-sheet").wait_for(state="detached", timeout=3000)
            tv.locator(".tv-sheet-backdrop").wait_for(state="detached", timeout=3000)

            audio_diag = tv.evaluate(
                """() => {
                  const cast = document.querySelector('.cora-casting-overlay');
                  const hit = document.elementFromPoint(960, 540);
                  return {
                    sheetCount: document.querySelectorAll('.tv-sheet').length,
                    backdropCount: document.querySelectorAll('.tv-sheet-backdrop').length,
                    castCount: document.querySelectorAll('.cora-casting-overlay').length,
                    hitInsideCast: Boolean(cast && hit && cast.contains(hit))
                  };
                }"""
            )
            self.assertEqual(audio_diag["sheetCount"], 0, f"[T5-ADV-32] audioSheetOpen .tv-sheet stayed mounted on cast:open: {audio_diag}")
            self.assertEqual(audio_diag["backdropCount"], 0, f"[T5-ADV-32] audioSheetOpen .tv-sheet-backdrop stayed mounted: {audio_diag}")
            self.assertTrue(audio_diag["hitInsideCast"], f"[T5-ADV-32] .cora-casting-overlay occluded after audioSheetOpen: {audio_diag}")

            tv.evaluate("() => window.__CORA_SPY__.clear()")
            tv.keyboard.press("Space")
            tv.wait_for_timeout(120)
            toggle_after_audio = tv.evaluate("() => window.__CORA_SPY__.ofType('nativePlayer.togglePlay').length")
            self.assertGreater(toggle_after_audio, 0, "[T5-ADV-32] Space did not dispatch nativePlayer.togglePlay after audioSheetOpen dismissal")
            self.assertEqual(errs, [], f"[T5-ADV-32] Unexpected TV errors: {errs}")

    def test_t5_adv_33_tv_settings_partial_system_status_chromium(self) -> None:
        """[T5-ADV-33] [F2] [F5] TVSettingsApp renders all tabs cleanly without crashing into AppHost ErrorBoundary when /api/system/status omits bluetooth, wifi, audioDevices, and players."""
        with IsolatedCrossHostServer() as host, PlaywrightSession() as pw:
            tv, errs = pw.open_tv_page(host.base_url)

            minimal_status = {
                "ok": True,
                "platform": "linux",
                "arch": "x64",
                "systemVersion": "3.1.6",
                "memoryTier": "standard",
                "hdrSupported": True,
                "audioPassthroughSupported": True,
                "connectedClients": 0,
                "hostname": "coraos-minimal",
                "airplay": {"available": True, "running": False, "name": "CoraOS"},
                "dlna": {"running": True, "friendlyName": "CoraOS"},
            }
            tv.route(
                "**/api/system/status*",
                lambda route: route.fulfill(
                    status=200,
                    content_type="application/json",
                    body=json.dumps(minimal_status),
                ),
            )

            launch_home_app(tv, "tv-settings", "系统设置")
            tv.locator(".settings-sidebar").wait_for(timeout=4000)
            tv.wait_for_timeout(250)

            nav_items = tv.locator(".settings-nav-list > *")
            tab_count = nav_items.count()
            self.assertGreaterEqual(tab_count, 6, f"[T5-ADV-33] Expected >= 6 settings tabs, found {tab_count}")

            for idx in range(tab_count):
                nav_items.nth(idx).click()
                tv.wait_for_timeout(100)
                host_text = tv.locator(".app-host").inner_text()
                self.assertNotIn(
                    "遇到了一点问题",
                    host_text,
                    f"[T5-ADV-33] TVSettingsApp crashed into ErrorBoundary on tab index {idx}: {host_text}",
                )

            self.assertEqual(errs, [], f"[T5-ADV-33] Unexpected console/page errors on partial /api/system/status: {errs}")

    def test_t5_adv_34_quit_all_apps_during_active_dlna_cast_chromium(self) -> None:
        """[T5-ADV-34] [F10] [F11] Clicking AppSwitcher '全部退出' (.app-switcher-clear-btn) during active DLNA cast tears down CastingPlayerOverlay, clears dataset.coraCastingActive, stops nativePlayer & DLNA, and restores RemoteWeb to launcher."""
        with IsolatedCrossHostServer() as host, PlaywrightSession() as pw:
            tv, errs = pw.open_tv_page(host.base_url)
            remote, rem_errs = pw.open_remote_page(host.base_url)
            remote.wait_for_timeout(300)

            stop_dlna_calls: list[str] = []

            def handle_stop_dlna(route) -> None:
                stop_dlna_calls.append(route.request.url)
                route.fulfill(
                    status=200,
                    content_type="application/json",
                    body=json.dumps({"ok": True}),
                )

            tv.route("**/api/casting/dlna/stop", handle_stop_dlna)

            # Seed recentEntries via launching tv-settings so AppSwitcher has a card and renders .app-switcher-clear-btn
            launch_home_app(tv, "tv-settings", "系统设置")
            tv.locator(".settings-sidebar").wait_for(timeout=4000)

            # Start active DLNA cast
            tv.evaluate(
                """() => {
                  window.__CORA_SPY__.clear();
                  window.__CORA_SPY__.emitRemote({
                    type: 'cast',
                    action: 'open',
                    sessionId: 't5-cast-quitall-1',
                    url: 'https://example.invalid/quitall.mp4',
                    title: 'Cast QuitAll Movie'
                  });
                }"""
            )
            tv.locator(".cora-casting-overlay .tv-pvc-stage").wait_for(timeout=4000)
            tv.wait_for_function(
                "() => document.documentElement.dataset.coraCastingActive === '1'",
                timeout=3000,
            )

            host.update_state(
                {
                    "scene": "nas.play",
                    "activeAppName": "DLNA 投屏",
                    "player": {"title": "Cast QuitAll Movie", "duration": 180, "currentTime": 25},
                }
            )
            remote.locator("#live-seek-slider").wait_for(timeout=3000)

            # Open AppSwitcher via F9 and click "全部退出"
            tv.evaluate("() => window.__CORA_SPY__.clear()")
            stop_dlna_calls.clear()
            tv.keyboard.press("F9")
            tv.locator(".app-switcher-backdrop").wait_for(timeout=3000)
            clear_btn = tv.locator(".app-switcher-clear-btn").first
            clear_btn.wait_for(timeout=3000)
            clear_btn.click()

            tv.locator(".cora-casting-overlay").wait_for(state="detached", timeout=4000)
            tv.locator(".app-switcher-backdrop").wait_for(state="detached", timeout=3000)
            tv.wait_for_function(
                "() => !document.documentElement.dataset.coraCastingActive",
                timeout=3000,
            )

            diag = tv.evaluate(
                """() => ({
                  castCount: document.querySelectorAll('.cora-casting-overlay').length,
                  switcherCount: document.querySelectorAll('.app-switcher-backdrop').length,
                  castingDataset: document.documentElement.dataset.coraCastingActive || null,
                  stopMsgs: window.__CORA_SPY__.ofType('nativePlayer.stop').length,
                  syncStates: window.__CORA_SPY__.ofType('syncState')
                })"""
            )
            self.assertEqual(diag["castCount"], 0, f"[T5-ADV-34] .cora-casting-overlay stayed mounted after 全部退出: {diag}")
            self.assertEqual(diag["switcherCount"], 0, f"[T5-ADV-34] .app-switcher-backdrop stayed mounted: {diag}")
            self.assertIsNone(diag["castingDataset"], f"[T5-ADV-34] dataset.coraCastingActive remained set: {diag}")
            self.assertGreater(diag["stopMsgs"], 0, f"[T5-ADV-34] Expected nativePlayer.stop on 全部退出: {diag}")
            self.assertGreater(len(stop_dlna_calls), 0, "[T5-ADV-34] Expected /api/casting/dlna/stop call on 全部退出")
            self.assertTrue(
                diag["syncStates"] and diag["syncStates"][-1].get("scene") == "launcher",
                f"[T5-ADV-34] Expected final syncState scene==='launcher', got {diag['syncStates']}",
            )

            launcher_patch = {k: v for k, v in diag["syncStates"][-1].items() if k != "type"}
            host.update_state(launcher_patch)
            remote.locator("#live-seek-slider").wait_for(state="hidden", timeout=3000)
            self.assertEqual(errs, [], f"[T5-ADV-34] Unexpected TV errors: {errs}")
            self.assertEqual(rem_errs, [], f"[T5-ADV-34] Unexpected RemoteWeb errors: {rem_errs}")

    def test_t5_adv_35_installed_app_stage_real_keyboard_navigation_and_escape_chromium(self) -> None:
        """[T5-ADV-35] [F5] [F6] InstalledAppStage relays real keyboard ArrowRight/Enter/Escape from focused iframe elements and escapes editable <input>/<select> without trapping."""
        with IsolatedCrossHostServer() as host, PlaywrightSession() as pw:
            assert host.extra_apps_root is not None
            inst_dir = host.extra_apps_root / "t5-inst-keys"
            inst_dir.mkdir(parents=True, exist_ok=True)
            (inst_dir / "app.json").write_text(
                json.dumps(
                    {
                        "id": "t5-inst-keys",
                        "name": "InstKeys",
                        "version": "1.0.0",
                        "runtime": "web",
                        "entry": "index.html",
                    }
                ),
                encoding="utf-8",
            )
            (inst_dir / "index.html").write_text(
                """<!doctype html>
<html>
  <body style="display:grid;grid-template-columns:repeat(4,160px);gap:48px;padding:48px;">
    <button id="b1" onclick="window.__b1Clicks=(window.__b1Clicks||0)+1">Button 1</button>
    <button id="b2" onclick="window.__b2Clicks=(window.__b2Clicks||0)+1">Button 2</button>
    <input id="txt" type="text" placeholder="Type here" />
    <select id="sel" data-cora-focusable="true">
      <option value="a">Option A</option>
      <option value="b">Option B</option>
    </select>
    <div></div>
    <div></div>
    <button id="b3" onclick="window.__b3Clicks=(window.__b3Clicks||0)+1">Button 3</button>
    <div></div>
  </body>
</html>""",
                encoding="utf-8",
            )

            def read_iframe_state() -> dict:
                return tv.evaluate(
                    """() => {
                      const ifr = document.querySelector("iframe[title='InstKeys']");
                      const doc = ifr ? ifr.contentDocument : null;
                      const win = ifr ? ifr.contentWindow : null;
                      const txt = doc ? doc.getElementById('txt') : null;
                      return {
                        activeId: doc && doc.activeElement ? doc.activeElement.id : null,
                        activeTag: doc && doc.activeElement ? doc.activeElement.tagName : null,
                        txtVal: txt ? txt.value : null,
                        b1: (win && win.__b1Clicks) || 0,
                        b2: (win && win.__b2Clicks) || 0,
                        b3: (win && win.__b3Clicks) || 0
                      };
                    }"""
                )

            tv, errs = pw.open_tv_page(host.base_url)
            launch_home_app(tv, "t5-inst-keys", "InstKeys")
            iframe_loc = tv.locator("iframe[title='InstKeys']")
            iframe_loc.wait_for(timeout=4000)

            frame = tv.frame_locator("iframe[title='InstKeys']")
            frame.locator("#b1[data-cora-active='true']").wait_for(timeout=4000)

            # Real keyboard ArrowRight moves focus from #b1 to #b2 (no synthetic emitRemote)
            tv.keyboard.press("ArrowRight")
            frame.locator("#b2[data-cora-active='true']").wait_for(timeout=3000)
            self.assertEqual(read_iframe_state()["activeId"], "b2", "[T5-ADV-35] ArrowRight did not move iframe focus to #b2")

            # Real keyboard Enter executes #b2 click exactly once (no duplicate native + handler double click)
            tv.keyboard.press("Enter")
            tv.wait_for_timeout(120)
            st = read_iframe_state()
            self.assertEqual({"b1": st["b1"], "b2": st["b2"]}, {"b1": 0, "b2": 1}, f"[T5-ADV-35] Unexpected click counts on Enter: {st}")

            # Navigate onto #txt with ArrowRight, type "hello", Backspace -> "hell"
            tv.keyboard.press("ArrowRight")
            frame.locator("#txt[data-cora-active='true']").wait_for(timeout=3000)
            tv.keyboard.type("hello")
            tv.keyboard.press("Backspace")
            st = read_iframe_state()
            self.assertEqual(st["txtVal"], "hell", f"[T5-ADV-35] Editable input inside iframe broke typing/Backspace: {st}")
            self.assertTrue(iframe_loc.is_visible(), "[T5-ADV-35] Backspace inside editable <input> exited InstalledAppStage")

            # Real ArrowDown blurs #txt and relays navigation to neighboring #b3 (no focus trap!)
            tv.keyboard.press("ArrowDown")
            frame.locator("#b3[data-cora-active='true']").wait_for(timeout=3000)
            self.assertEqual(read_iframe_state()["activeId"], "b3", "[T5-ADV-35] ArrowDown from #txt did not move spatial focus to #b3")

            # ArrowUp returns to #txt, then first Escape blurs #txt without exiting InstalledAppStage
            tv.keyboard.press("ArrowUp")
            frame.locator("#txt[data-cora-active='true']").wait_for(timeout=3000)
            self.assertEqual(read_iframe_state()["activeId"], "txt")
            tv.keyboard.press("Escape")
            tv.wait_for_timeout(100)
            self.assertNotEqual(read_iframe_state()["activeId"], "txt", "[T5-ADV-35] First Escape failed to blur #txt")
            self.assertTrue(iframe_loc.is_visible(), "[T5-ADV-35] First Escape from #txt exited InstalledAppStage instead of blurring")

            # ArrowRight onto <select id="sel">, then first Escape blurs #sel cleanly without exiting
            tv.keyboard.press("ArrowRight")
            frame.locator("#sel[data-cora-active='true']").wait_for(timeout=3000)
            self.assertEqual(read_iframe_state()["activeId"], "sel")
            tv.keyboard.press("Escape")
            tv.wait_for_timeout(100)
            self.assertNotEqual(read_iframe_state()["activeId"], "sel", "[T5-ADV-35] First Escape failed to blur #sel")
            self.assertTrue(iframe_loc.is_visible(), "[T5-ADV-35] First Escape from #sel exited InstalledAppStage instead of blurring")

            # Second Escape (now no editable element is focused) exits InstalledAppStage cleanly
            tv.keyboard.press("Escape")
            iframe_loc.wait_for(state="hidden", timeout=3000)
            self.assertEqual(errs, [], f"[T5-ADV-35] Unexpected TV console/page errors: {errs}")


if __name__ == "__main__":
    unittest.main()
