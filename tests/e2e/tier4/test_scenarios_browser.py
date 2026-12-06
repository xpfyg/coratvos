#!/usr/bin/env python3.13
"""Tier 4 Real-World Chromium E2E Application Scenarios (T4-E2E-01 .. T4-E2E-06)."""

from __future__ import annotations

import base64
import json
import os
import sys
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

HARNESS_DIR = str(Path(__file__).resolve().parents[1] / "harness")
if HARNESS_DIR not in sys.path:
    sys.path.insert(0, HARNESS_DIR)

from browser_playwright import (
    APPS_ROOT,
    IsolatedCrossHostServer,
    MockExternalServices,
    PlaywrightSession,
    create_minimal_mp4_bytes,
    launch_home_app,
)

IS_LIVE = os.environ.get("RUN_LIVE_E2E") == "1" or "--live" in sys.argv


def _make_mock_services() -> MockExternalServices:
    mp4 = create_minimal_mp4_bytes()
    tree = {
        "/dav/外语电影/The.Dark.Knight.2008.2160p.HDR.mkv": mp4,
        "/dav/外语电影/The.Dark.Knight.2008.2160p.HDR.nfo": "<movie><title>黑暗骑士 NFO</title><rating>9.0</rating><year>2008</year><tmdbid>155</tmdbid></movie>",
        "/dav/外语电影/The.Dark.Knight.2008.2160p.HDR.srt": "1\n00:00:01,000 --> 00:00:04,000\n蝙蝠侠台词\n",
        "/dav/剧集/幕府将军/S01E01.mkv": mp4,
        "/dav/剧集/幕府将军/S01E02.mkv": mp4,
        "/dav/剧集/幕府将军/S02E01.mkv": mp4,
        "/dav/杂项/@朝@云&暮@雨（2024）.mp4": mp4,
        "/dav/杂项/DSC_9001.mp4": mp4,
        "/dav/杂项/archive.7z.001": b"7z-part",
        "/aerial/sample.mp4": mp4,
    }
    svc = MockExternalServices(tree=tree, auth=("xpfyg", "aczJkHx0"))

    def tmdb_handler(method: str, parsed: urllib.parse.ParseResult) -> tuple[int, object]:
        qs = urllib.parse.parse_qs(parsed.query)
        q = (qs.get("query") or [""])[0]
        if "/search/movie" in parsed.path:
            if "朝" in q or "DSC" in q:
                return 200, {"results": []}
            return 200, {
                "results": [
                    {
                        "id": 155,
                        "title": "蝙蝠侠：黑暗骑士",
                        "original_title": "The Dark Knight",
                        "release_date": "2008-07-18",
                        "vote_average": 9.0,
                        "overview": "哥谭守卫战",
                        "poster_path": "/tdk-poster.jpg",
                        "backdrop_path": "/tdk-bg.jpg",
                        "genre_ids": [28],
                    }
                ]
            }
        if "/search/tv" in parsed.path:
            return 200, {
                "results": [
                    {
                        "id": 126308,
                        "name": "幕府将军",
                        "original_name": "Shogun",
                        "first_air_date": "2024-02-27",
                        "vote_average": 8.7,
                        "overview": "战国史诗",
                        "poster_path": "/shogun.jpg",
                        "backdrop_path": "/shogun-bg.jpg",
                        "genre_ids": [18],
                    }
                ]
            }
        if "/movie/155" in parsed.path:
            return 200, {
                "id": 155,
                "title": "蝙蝠侠：黑暗骑士",
                "original_title": "The Dark Knight",
                "release_date": "2008-07-18",
                "vote_average": 9.0,
                "runtime": 152,
                "overview": "哥谭守卫战",
                "poster_path": "/tdk-poster.jpg",
                "backdrop_path": "/tdk-bg.jpg",
                "genres": [{"id": 28, "name": "动作"}],
                "credits": {"cast": [{"id": 1, "name": "克里斯蒂安·贝尔", "character": "Bruce Wayne", "profile_path": "/bale.jpg"}]},
                "images": {"logos": [{"file_path": "/tdk-logo.png", "iso_639_1": "en"}]},
                "recommendations": {"results": []},
            }
        if "/tv/126308/season/" in parsed.path:
            return 200, {
                "episodes": [
                    {"episode_number": 1, "name": "第一集", "overview": "初入日本", "still_path": "/ep1.jpg"},
                    {"episode_number": 2, "name": "第二集", "overview": "暗流涌动", "still_path": "/ep2.jpg"},
                ]
            }
        if "/tv/126308" in parsed.path:
            return 200, {
                "id": 126308,
                "name": "幕府将军",
                "original_name": "Shogun",
                "first_air_date": "2024-02-27",
                "vote_average": 8.7,
                "overview": "战国史诗",
                "poster_path": "/shogun.jpg",
                "backdrop_path": "/shogun-bg.jpg",
                "genres": [{"id": 18, "name": "剧情"}],
                "credits": {"cast": [{"id": 2, "name": "真田广之", "character": "Toranaga", "profile_path": "/sanada.jpg"}]},
                "images": {"logos": [{"file_path": "/shogun-logo.png", "iso_639_1": "zh"}]},
                "recommendations": {"results": []},
            }
        return 200, {"results": []}

    def opensub_handler(method: str, path: str, body: bytes) -> tuple[int, object]:
        if path.endswith("/subtitles"):
            return 200, {
                "data": [
                    {
                        "attributes": {
                            "language": "zh-cn",
                            "download_count": 5000,
                            "ratings": 9.5,
                            "release": "TDK.2160p",
                            "files": [{"file_id": 9001, "file_name": "TDK.zh-cn.srt"}],
                        }
                    }
                ]
            }
        return 200, {"link": f"{svc.base_url}/dav/外语电影/The.Dark.Knight.2008.2160p.HDR.srt", "file_name": "TDK.zh-cn.srt"}

    svc.tmdb_handler = tmdb_handler
    svc.opensub_handler = opensub_handler
    return svc


_TRANSPARENT_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="
)


def _install_webdav_and_tmdb_routes(tv, svc: MockExternalServices) -> None:
    def handle_proxy(route) -> None:
        spec = json.loads(route.request.post_data or "{}")
        target_url = str(spec.get("url") or "")
        if not target_url.startswith(svc.base_url):
            route.continue_()
            return
        method = str(spec.get("method") or "GET").upper()
        headers = spec.get("headers") or {}
        body_raw = spec.get("body")
        data = body_raw.encode("utf-8") if isinstance(body_raw, str) else None
        req = urllib.request.Request(target_url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                text = resp.read().decode("utf-8", errors="replace")
                route.fulfill(
                    status=200,
                    content_type="application/json",
                    body=json.dumps({"ok": 200 <= resp.status < 300, "status": resp.status, "body": text}),
                )
        except urllib.error.HTTPError as exc:
            text = exc.read().decode("utf-8", errors="replace")
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({"ok": False, "status": exc.code, "body": text}),
            )

    def handle_tmdb(route) -> None:
        parsed = urllib.parse.urlparse(route.request.url)
        assert svc.tmdb_handler is not None
        code, payload = svc.tmdb_handler(route.request.method, parsed)
        route.fulfill(
            status=code,
            headers={"Access-Control-Allow-Origin": "*"},
            content_type="application/json",
            body=json.dumps(payload),
        )

    tv.route("**/api/proxy", handle_proxy)
    tv.route("https://api.themoviedb.org/3/**", handle_tmdb)
    tv.route(
        "**/api/img-cache*",
        lambda r: r.fulfill(status=200, content_type="image/png", body=_TRANSPARENT_PNG),
    )
    tv.route(
        "https://image.tmdb.org/**",
        lambda r: r.fulfill(status=200, content_type="image/png", body=_TRANSPARENT_PNG),
    )


class TestScenariosBrowser(unittest.TestCase):
    def test_t4_e2e_01_nas_discovery_hybrid_scrape_detail_player_opensubtitles(self) -> None:
        """[T4-E2E-01] [F13] [F14] [F15] [F16] [F17] [F18] [F12] NAS Cinema Discovery -> Hybrid Scrape -> MediaDetail -> TVPlayerViewController + OpenSubtitles."""
        seed = {
            "coraos_react_nas_store_v1": json.dumps(
                {
                    "tmdbKey": "mock_tmdb_key",
                    "fanartKey": "",
                    "servers": [],
                    "items": [],
                    "watchHistory": {},
                    "watchHistoryByProfile": {"default": {}},
                    "scrapeCache": {},
                    "dirSnapshots": {},
                    "settings": {"autoScanOnLaunch": False, "preferLocalNfo": True},
                }
            )
        }
        with IsolatedCrossHostServer() as host, _make_mock_services() as svc, PlaywrightSession() as pw:
            tv, errs = pw.open_tv_page(host.base_url, local_storage=seed)
            remote, rem_errs = pw.open_remote_page(host.base_url)

            sub_calls: list[str] = []
            _install_webdav_and_tmdb_routes(tv, svc)

            tv.route(
                "**/api/nas/discover-webdav",
                lambda r: r.fulfill(
                    status=200,
                    content_type="application/json",
                    body=json.dumps(
                        {
                            "ok": True,
                            "services": [
                                {
                                    "name": "MockAList",
                                    "host": "127.0.0.1",
                                    "port": svc.port,
                                    "path": "/dav",
                                    "url": f"{svc.base_url}/dav",
                                    "protocol": "http",
                                    "source": "probe",
                                }
                            ],
                        }
                    ),
                ),
            )

            def handle_sub_search(route) -> None:
                sub_calls.append("search")
                route.fulfill(
                    status=200,
                    content_type="application/json",
                    body=json.dumps(
                        {
                            "ok": True,
                            "items": [
                                {
                                    "fileId": 9001,
                                    "fileName": "TDK.zh-cn.srt",
                                    "language": "zh-cn",
                                    "downloadCount": 5000,
                                    "ratings": 9.5,
                                }
                            ],
                        }
                    ),
                )

            def handle_sub_download(route) -> None:
                sub_calls.append("download")
                route.fulfill(
                    status=200,
                    content_type="application/json",
                    body=json.dumps(
                        {
                            "ok": True,
                            "localPath": "/tmp/TDK.zh-cn.srt",
                            "fileName": "TDK.zh-cn.srt",
                            "format": "srt",
                            "content": "1\n00:00:01,000 --> 00:00:04,000\n蝙蝠侠台词\n",
                        }
                    ),
                )

            tv.route("**/api/subtitles/search*", handle_sub_search)
            tv.route("**/api/subtitles/download", handle_sub_download)

            launch_home_app(tv, "nas-cinema", "NAS 影院")
            tv.locator("[data-focus-group='nas-welcome'] >> text=/添加 WebDAV/").first.click()

            chip = tv.locator("[data-focus-group='nas-discovered-list'] >> text=127.0.0.1").first
            chip.wait_for(timeout=5000)
            chip.click()

            form_inputs = tv.locator("[data-focus-group='nas-editor-form'] input")
            form_inputs.nth(2).fill("xpfyg")
            form_inputs.nth(3).fill("aczJkHx0")
            tv.locator("[data-focus-group='nas-editor-actions'] >> text=保存并扫描").first.click()

            # Verify NFO + TMDB hybrid scrape populates library
            tdk_card = tv.locator("[data-focus-group='nas-movies'] >> text=/黑暗骑士|蝙蝠侠/").first
            tdk_card.wait_for(timeout=10000)
            tdk_card.click()

            # Verify MediaDetail badges, cast, ClearLogo, and play
            tv.locator("[data-focus-group='detail-actions']").wait_for(timeout=5000)
            detail_body = tv.locator("body").inner_text()
            self.assertIn("4K", detail_body, "[T4-E2E-01] MediaDetail missing 4K badge")
            self.assertIn("HDR", detail_body, "[T4-E2E-01] MediaDetail missing HDR badge")
            self.assertIn("克里斯蒂安·贝尔", detail_body, "[T4-E2E-01] MediaDetail missing TMDB cast")
            self.assertGreater(tv.locator("img.nas-detail-logo").count(), 0, "[T4-E2E-01] MediaDetail missing ClearLogo")

            tv.locator("[data-focus-group='detail-actions'] >> text=/播放|继续播放/").first.click()
            tv.locator(".tv-pvc-stage").first.wait_for(timeout=5000)
            open_msgs = tv.evaluate("() => window.__CORA_SPY__.ofType('nativePlayer.open')")
            self.assertGreater(len(open_msgs), 0, "[T4-E2E-01] TVPlayerViewController did not open native player")
            self.assertIn("The.Dark.Knight", str(open_msgs[-1].get("url", "")))
            self.assertTrue(str(open_msgs[-1].get("authHeader", "")).startswith("Basic "))

            # Open drawer -> Subtitles tab -> OpenSubtitles live search & mount
            tv.keyboard.press("ArrowDown")
            tv.locator(".tv-pvc-drawer").wait_for(timeout=4000)
            tv.locator(".tv-pvc-drawer >> text=字幕").first.click()
            tv.locator("[data-focus-group='nas-opensub-bar'] >> text=搜索字幕").first.click()
            sub_row = tv.locator("[data-focus-group='nas-opensub-results'] >> text=TDK.zh-cn.srt").first
            sub_row.wait_for(timeout=5000)
            sub_row.click()
            tv.wait_for_timeout(400)

            self.assertIn("search", sub_calls, "[T4-E2E-01] /api/subtitles/search was not invoked")
            self.assertIn("download", sub_calls, "[T4-E2E-01] /api/subtitles/download was not invoked")
            add_subs = tv.evaluate("() => window.__CORA_SPY__.ofType('nativePlayer.addSubtitle')")
            self.assertTrue(
                any("TDK.zh-cn.srt" in str(m.get("title", "")) or "TDK.zh-cn.srt" in str(m.get("path", "")) for m in add_subs),
                f"[T4-E2E-01] Downloaded OpenSubtitle was not mounted via nativePlayer.addSubtitle: {add_subs}",
            )
            self.assertEqual(errs + rem_errs, [])

    def test_t4_e2e_02_nas_tv_series_binge_flow(self) -> None:
        """[T4-E2E-02] [F16] [F12] [F11] [F18] NAS Cinema TV Series Binge Flow (Season Switch, Scrubbing, Rewind Auto-Sub 15s, 15s Next Episode)."""
        seed = {
            "coraos_react_nas_store_v1": json.dumps(
                {
                    "tmdbKey": "k",
                    "fanartKey": "",
                    "servers": [{"id": "s1", "name": "NAS", "baseURL": "http://192.168.2.114:5244/dav", "username": "", "password": ""}],
                    "items": [
                        {
                            "id": "tv-shogun",
                            "kind": "tvSeries",
                            "title": "幕府将军",
                            "originalTitle": "Shogun",
                            "year": "2024",
                            "rating": 8.7,
                            "overview": "战国史诗",
                            "genres": ["剧情"],
                            "resolutionBadge": "4K DV",
                            "files": [
                                {"id": "e1", "serverID": "s1", "fileName": "Shogun.S01E01.mkv", "parentFolder": "S01", "remoteURL": "http://192.168.2.114:5244/dav/s1e1.mkv", "sizeBytes": 1000, "seasonNumber": 1, "episodeNumber": 1, "subtitleURLs": ["http://192.168.2.114:5244/dav/s1e1.srt"]},
                                {"id": "e2", "serverID": "s1", "fileName": "Shogun.S01E02.mkv", "parentFolder": "S01", "remoteURL": "http://192.168.2.114:5244/dav/s1e2.mkv", "sizeBytes": 1000, "seasonNumber": 1, "episodeNumber": 2, "subtitleURLs": []},
                                {"id": "e3", "serverID": "s1", "fileName": "Shogun.S02E01.mkv", "parentFolder": "S02", "remoteURL": "http://192.168.2.114:5244/dav/s2e1.mkv", "sizeBytes": 1000, "seasonNumber": 2, "episodeNumber": 1, "subtitleURLs": []},
                            ],
                        }
                    ],
                    "watchHistory": {"e1": {"pos": 120, "dur": 1800}},
                    "watchHistoryByProfile": {"default": {"e1": {"pos": 120, "dur": 1800}}},
                    "scrapeCache": {},
                    "dirSnapshots": {},
                    "settings": {"autoScanOnLaunch": False, "autoPlayNextEpisode": True},
                }
            )
        }
        with IsolatedCrossHostServer() as host, PlaywrightSession() as pw:
            tv, errs = pw.open_tv_page(host.base_url, local_storage=seed)
            launch_home_app(tv, "nas-cinema", "NAS 影院")

            has_tvp = tv.evaluate("() => typeof globalThis.__CORA_RUNTIME__?.CoraSDK?.TVPlayerViewController === 'function'")
            self.assertTrue(has_tvp, "[T4-E2E-02] TVPlayerViewController not exported on __CORA_RUNTIME__")

            # 1) Continue Watching click resumes directly at startSeconds=120
            resume_card = tv.locator("[data-focus-group='nas-resume'] >> text=幕府将军").first
            resume_card.wait_for(timeout=5000)
            resume_card.click()
            tv.locator(".tv-pvc-stage").first.wait_for(timeout=4000)
            open_msgs = tv.evaluate("() => window.__CORA_SPY__.ofType('nativePlayer.open')")
            self.assertGreater(len(open_msgs), 0, "[T4-E2E-02] Continue Watching click did not resume directly")
            self.assertEqual(open_msgs[-1].get("startSeconds"), 120, "[T4-E2E-02] Resume did not pass startSeconds=120")

            # 2) Exit player, long-press (right-click) Continue Watching -> opens MediaDetail (NOT player)
            tv.keyboard.press("Escape")
            tv.locator(".tv-pvc-stage").wait_for(state="hidden", timeout=4000)
            open_count_before_longpress = len(tv.evaluate("() => window.__CORA_SPY__.ofType('nativePlayer.open')"))
            tv.locator("[data-focus-group='nas-resume'] >> text=幕府将军").first.click(button="right")
            tv.locator("[data-focus-group='detail-seasons']").wait_for(timeout=4000)
            self.assertEqual(
                len(tv.evaluate("() => window.__CORA_SPY__.ofType('nativePlayer.open')")),
                open_count_before_longpress,
                "[T4-E2E-02] Long-press on Continue Watching should open MediaDetail instead of playing",
            )

            # 3) Season switch to Season 2 and back to Season 1, then play S01E02 (subtitles initially off)
            tv.locator("[data-focus-group='detail-seasons'] >> text=第 2 季").first.click()
            self.assertIn("Shogun.S02E01.mkv", tv.locator("[data-focus-group='detail-episodes']").inner_text())
            tv.locator("[data-focus-group='detail-seasons'] >> text=第 1 季").first.click()
            tv.locator("[data-focus-group='detail-episodes'] >> text=Shogun.S01E02.mkv").first.click()
            tv.locator(".tv-pvc-stage").first.wait_for(timeout=4000)

            # 4) Rewind -15s when subtitles are off -> seekDelta(-15) + temporary 15s subtitles
            tv.evaluate("""() => {
              window.__CORA_SPY__.emitPlayerTick({
                isActive: true,
                isPlaying: true,
                isBuffering: false,
                paused: false,
                currentTime: 120,
                duration: 1800,
                playbackRate: 1,
                subtitleTracks: [{ id: 1, type: 'sub', title: 'zh.srt', lang: 'zh', selected: false }],
                selectedSubtitleTrack: 'no',
                audioTracks: [{ id: 1, label: 'Default' }],
                selectedAudioTrack: 1
              });
            }""")
            tv.wait_for_timeout(150)
            sub_track_calls_before = len(tv.evaluate("() => window.__CORA_SPY__.ofType('nativePlayer.setSubtitleTrack')"))
            tv.keyboard.press("ArrowLeft")
            tv.wait_for_timeout(200)
            seek_deltas = tv.evaluate("() => window.__CORA_SPY__.ofType('nativePlayer.seekDelta')")
            self.assertTrue(any(m.get("delta") == -15 for m in seek_deltas), f"[T4-E2E-02] Rewind did not emit seekDelta(-15): {seek_deltas}")
            sub_track_calls = tv.evaluate("() => window.__CORA_SPY__.ofType('nativePlayer.setSubtitleTrack')")[sub_track_calls_before:]
            self.assertTrue(any(m.get("trackId") == 1 for m in sub_track_calls), f"[T4-E2E-02] Rewind did not temporarily enable subtitle track: {sub_track_calls}")
            self.assertGreater(tv.locator(".tv-pvc-status-pill").count(), 0, "[T4-E2E-02] Temporary 15s subtitle pill did not appear")

            # 5) Pause -> Scrubbing cursor preview -> Escape cancel -> Scrub again -> Enter commit
            tv.keyboard.press("Enter")
            tv.evaluate("""() => {
              window.__CORA_SPY__.emitPlayerTick({
                isActive: true, isPlaying: false, isBuffering: false, paused: true,
                currentTime: 105, duration: 1800, playbackRate: 1
              });
            }""")
            tv.wait_for_timeout(150)
            seeks_before_scrub = len(tv.evaluate("() => window.__CORA_SPY__.ofType('nativePlayer.seek')"))
            tv.keyboard.press("ArrowRight")
            tv.locator(".tv-pvc-scrub-bubble").wait_for(timeout=3000)
            self.assertEqual(
                len(tv.evaluate("() => window.__CORA_SPY__.ofType('nativePlayer.seek')")),
                seeks_before_scrub,
                "[T4-E2E-02] Scrubbing arrow press must preview without immediate seek",
            )
            tv.keyboard.press("Escape")
            tv.locator(".tv-pvc-scrub-bubble").wait_for(state="hidden", timeout=3000)
            self.assertEqual(
                len(tv.evaluate("() => window.__CORA_SPY__.ofType('nativePlayer.seek')")),
                seeks_before_scrub,
                "[T4-E2E-02] Escape during scrubbing must cancel without seeking",
            )

            tv.keyboard.press("ArrowRight")
            tv.locator(".tv-pvc-scrub-bubble").wait_for(timeout=3000)
            tv.keyboard.press("Enter")
            tv.wait_for_timeout(200)
            seeks_after_commit = tv.evaluate("() => window.__CORA_SPY__.ofType('nativePlayer.seek')")
            self.assertGreater(len(seeks_after_commit), seeks_before_scrub, "[T4-E2E-02] Enter during scrubbing did not commit seek")

            # 6) Resume and trigger <=15s Next Episode countdown capsule -> play next (S02E01)
            tv.keyboard.press("Enter")
            tv.evaluate("""() => {
              window.__CORA_SPY__.emitPlayerTick({
                isActive: true, isPlaying: true, isBuffering: false, paused: false,
                currentTime: 1790, duration: 1800, playbackRate: 1
              });
            }""")
            next_capsule = tv.locator(".tv-pvc-next-capsule")
            next_capsule.wait_for(timeout=3000)
            tv.keyboard.press("ArrowUp")
            tv.wait_for_timeout(150)
            next_capsule.locator("button").first.click()
            tv.wait_for_timeout(300)
            open_msgs_end = tv.evaluate("() => window.__CORA_SPY__.ofType('nativePlayer.open')")
            self.assertIn("s2e1.mkv", str(open_msgs_end[-1].get("url", "")), "[T4-E2E-02] Next episode capsule did not switch to S02E01")
            self.assertEqual(errs, [])

    def test_t4_e2e_03_nas_unrecognized_other_raw_files_manual_rematch(self) -> None:
        """[T4-E2E-03] [F17] [F16] [F15] [F18] NAS Cinema Noisy Filenames -> 其他 -> 文件直览 -> Manual TMDB Rematch."""
        with IsolatedCrossHostServer() as host, _make_mock_services() as svc, PlaywrightSession() as pw:
            seed = {
                "coraos_react_nas_store_v1": json.dumps(
                    {
                        "tmdbKey": "mock_tmdb_key",
                        "fanartKey": "",
                        "servers": [{"id": "s1", "name": "NAS", "baseURL": f"{svc.base_url}/dav", "username": "xpfyg", "password": "aczJkHx0"}],
                        "items": [
                            {
                                "id": "other-1",
                                "kind": "other",
                                "title": "@朝@云&暮@雨（2024）",
                                "originalTitle": "",
                                "year": "2024",
                                "rating": 0,
                                "overview": "",
                                "genres": [],
                                "resolutionBadge": "4K",
                                "files": [
                                    {"id": "f-other", "serverID": "s1", "fileName": "@朝@云&暮@雨（2024）.mp4", "parentFolder": "杂项", "remoteURL": f"{svc.base_url}/dav/杂项/@朝@云&暮@雨（2024）.mp4", "sizeBytes": 1000, "subtitleURLs": []}
                                ],
                            }
                        ],
                        "watchHistory": {},
                        "watchHistoryByProfile": {"default": {}},
                        "scrapeCache": {},
                        "dirSnapshots": {},
                        "settings": {"autoScanOnLaunch": False},
                    }
                )
            }
            tv, errs = pw.open_tv_page(host.base_url, local_storage=seed)
            _install_webdav_and_tmdb_routes(tv, svc)

            launch_home_app(tv, "nas-cinema", "NAS 影院")
            body = tv.locator("body").inner_text()
            self.assertIn("文件直览", body)
            self.assertIn("其他", body)

            # Click unrecognized item in "其他" shelf -> MediaDetail -> Manual TMDB Rematch
            tv.locator("[data-focus-group='nas-other'] >> text=@朝@云&暮@雨").first.click()
            tv.locator("[data-focus-group='detail-actions'] >> text=修正匹配").wait_for(timeout=4000)
            tv.locator("[data-focus-group='detail-actions'] >> text=修正匹配").first.click()

            tv.locator(".tv-sheet").wait_for(timeout=4000)
            tv.locator("[data-focus-group='nas-match-search-bar'] input").first.fill("The Dark Knight")
            tv.locator("[data-focus-group='nas-match-search-bar'] >> text=搜索匹配").first.click()
            match_cand = tv.locator("[data-focus-group='nas-match-results'] >> text=蝙蝠侠：黑暗骑士").first
            match_cand.wait_for(timeout=5000)
            match_cand.click()
            tv.wait_for_timeout(400)
            self.assertIn("蝙蝠侠：黑暗骑士", tv.locator("body").inner_text(), "[T4-E2E-03] Manual rematch did not update title")

            # Back to Library -> 文件直览 -> 杂项 -> verify DSC_9001.mp4 visible & archive.7z.001 hidden -> play raw file
            tv.locator("[data-focus-group='detail-back'] button").first.click()
            tv.locator(".nas-capsule-nav >> text=文件直览").first.click()
            misc_dir = tv.locator("[data-focus-group='nas-files-entries'] >> text=杂项").first
            misc_dir.wait_for(timeout=5000)
            misc_dir.click()

            dsc_entry = tv.locator("[data-focus-group='nas-files-entries'] >> text=DSC_9001.mp4").first
            dsc_entry.wait_for(timeout=5000)
            files_text = tv.locator("[data-focus-group='nas-files-entries']").inner_text()
            self.assertNotIn("archive.7z.001", files_text, "[T4-E2E-03] Non-video archive.7z.001 leaked into 文件直览")
            dsc_entry.click()
            tv.locator(".tv-pvc-stage").first.wait_for(timeout=4000)
            open_msgs = tv.evaluate("() => window.__CORA_SPY__.ofType('nativePlayer.open')")
            self.assertIn("DSC_9001.mp4", str(open_msgs[-1].get("url", "")))
            self.assertEqual(errs, [])

    def test_t4_e2e_04_bilibili_native_cora_react_full_flow(self) -> None:
        """[T4-E2E-04] [F19] [F20] [F21] [F11] [F12] [F3] Bilibili Native cora-react Full Flow (Browse -> Phone Search -> QR Login -> Detail -> DASH Player)."""
        bili_bundle = APPS_ROOT / "coratvos-bilibili" / "dist" / "bundle.js"
        if not bili_bundle.exists():
            self.fail("[T4-E2E-04] coratvos-bilibili/dist/bundle.js missing (M6 not built)")

        with IsolatedCrossHostServer(copy_apps=["coratvos-bilibili"]) as host, PlaywrightSession() as pw:
            tv, errs = pw.open_tv_page(host.base_url)
            remote, rem_errs = pw.open_remote_page(host.base_url)

            rpc_log: list[str] = []
            logged_in_state = {"loggedIn": False}

            def on_rpc(route):
                body = json.loads(route.request.post_data or "{}")
                op = body.get("operation", "")
                rpc_log.append(op)
                if op == "qrPoll":
                    logged_in_state["loggedIn"] = True
                data = {
                    "userProfile": (
                        {"ok": True, "loggedIn": True, "name": "测试大会员", "mid": 12345, "vipLabel": "年度大会员"}
                        if logged_in_state["loggedIn"]
                        else {"ok": True, "loggedIn": False}
                    ),
                    "qrGenerate": {
                        "ok": True,
                        "url": "https://passport.bilibili.com/h5-app/passport/login/scan?qrcode_key=mockqr",
                        "qrcodeKey": "mockqr",
                    },
                    "qrPoll": {
                        "ok": True,
                        "code": 0,
                        "profile": {"ok": True, "loggedIn": True, "name": "测试大会员", "mid": 12345, "vipLabel": "年度大会员"},
                    },
                    "homeFeed": {
                        "ok": True,
                        "heroItems": [],
                        "shelves": [
                            {
                                "id": "rcmd",
                                "title": "为你推荐",
                                "cardAspect": "16:9",
                                "items": [
                                    {
                                        "id": "BV1Full01",
                                        "bvid": "BV1Full01",
                                        "aid": 1,
                                        "cid": 2,
                                        "url": "https://www.bilibili.com/video/BV1Full01",
                                        "title": "B站原生全流程测试",
                                        "cover": "",
                                        "backdrop": "",
                                        "author": "影视飓风",
                                        "mid": 888,
                                        "duration": "05:00",
                                    }
                                ],
                            }
                        ],
                    },
                    "popularFeed": {"ok": True, "items": [{"id": "BV1Pop", "bvid": "BV1Pop", "aid": 2, "cid": 3, "url": "https://www.bilibili.com/video/BV1Pop", "title": "热门榜单", "cover": "", "backdrop": "", "author": "UP", "mid": 1, "duration": "03:00"}]},
                    "searchVideos": {"ok": True, "numPages": 1, "items": [{"id": "BV1Src", "bvid": "BV1Src", "aid": 3, "cid": 4, "url": "https://www.bilibili.com/video/BV1Src", "title": "搜索直达视频", "cover": "", "backdrop": "", "author": "UP", "mid": 1, "duration": "04:00"}]},
                    "videoDetail": {
                        "ok": True,
                        "kind": "ugc",
                        "loggedIn": logged_in_state["loggedIn"],
                        "video": {
                            "bvid": "BV1Full01",
                            "aid": 1,
                            "cid": 2,
                            "url": "https://www.bilibili.com/video/BV1Full01",
                            "title": "B站原生全流程测试",
                            "desc": "全流程详情",
                            "cover": "",
                            "backdrop": "",
                            "pubdate": 1700000000,
                            "duration": "05:00",
                            "tname": "科技",
                            "tags": ["4K", "评测"],
                            "stat": {"view": 12000, "danmaku": 300, "reply": 20, "favorite": 500, "coin": 200, "share": 50, "like": 1000},
                        },
                        "owner": {"mid": 888, "name": "影视飓风", "avatar": "", "sign": "", "fans": 100000, "archiveCount": 100, "likeNum": 500000, "following": False},
                        "relation": {"liked": False, "coinCount": 0, "favorited": False, "following": False},
                        "episodes": [
                            {"id": "p1", "bvid": "BV1Full01", "aid": 1, "cid": 2, "page": 1, "title": "P1 开箱", "url": "https://www.bilibili.com/video/BV1Full01?p=1"},
                            {"id": "p2", "bvid": "BV1Full01", "aid": 1, "cid": 9, "page": 2, "title": "P2 实测", "url": "https://www.bilibili.com/video/BV1Full01?p=2"},
                        ],
                        "related": [],
                        "comments": [],
                    },
                    "playUrl": {
                        "ok": True,
                        "mode": "dash",
                        "videoUrl": "https://upos.bilivideo.com/4k.m4s",
                        "audioUrl": "https://upos.bilivideo.com/a.m4s",
                        "headers": {"Referer": "https://www.bilibili.com/", "User-Agent": "CoraOS"},
                        "qualities": [{"qn": 120, "label": "4K", "hdr": True}, {"qn": 80, "label": "1080P"}],
                        "currentQn": 120,
                        "duration": 300,
                        "cid": 2,
                        "aid": 1,
                        "bvid": "BV1Full01",
                    },
                    "danmaku": {"ok": True, "items": [{"id": "dm1", "timeSec": 2.0, "mode": 1, "fontSize": 25, "colorHex": "#FFFFFF", "text": "全流程弹幕"}]},
                    "tripleVideo": {"ok": True, "like": True, "coin": True, "fav": True},
                    "reportProgress": {"ok": True},
                }.get(op, {"ok": True})
                route.fulfill(status=200, content_type="application/json", body=json.dumps(data))

            tv.route("**/api/app-rpc/bilibili", on_rpc)
            launch_home_app(tv, "bilibili", "哔哩哔哩")

            # 1) Browse home feed
            tv.locator("text=B站原生全流程测试").first.wait_for(timeout=6000)

            # 2) Phone Search (OSK-free + textInput.sync -> RemoteWeb #search-sheet -> searchVideos RPC)
            tv.locator(".bili-header-tools >> text=搜索").first.click()
            tv.locator(".tv-sheet input").first.wait_for(timeout=4000)
            tv.locator(".tv-sheet input").first.focus()
            tv.wait_for_timeout(200)
            self.assertEqual(tv.locator(".tv-osk-grid, [data-testid='tv-osk']").count(), 0)
            syncs = [m for m in tv.evaluate("() => window.__CORA_SPY__.ofType('textInput.sync')") if m.get("active")]
            self.assertTrue(syncs, "[T4-E2E-04] Bilibili search focus did not emit textInput.sync")
            host.update_state({"textInput": syncs[-1]})
            remote.wait_for_timeout(300)
            self.assertFalse(remote.locator("#search-sheet").evaluate("el => el.classList.contains('hidden')"))
            remote.locator("#search-input").fill("影视飓风")
            remote.locator("#btn-search-submit").click()
            remote.wait_for_timeout(200)
            tv.evaluate("() => window.__CORA_SPY__.emitRemote({type: 'text_input', action: 'submit', text: '影视飓风'})")
            tv.locator("[data-focus-group='bili-search-grid'] >> text=搜索直达视频").first.wait_for(timeout=4000)
            self.assertIn("searchVideos", rpc_log)
            tv.keyboard.press("Escape")
            tv.locator(".tv-sheet").wait_for(state="hidden", timeout=3000)

            # 3) QR Login flow
            tv.locator(".bili-header-tools >> text=登录").first.click()
            tv.locator(".tv-sheet svg").first.wait_for(timeout=4000)
            tv.locator(".bili-header-tools >> text=测试大会员").first.wait_for(timeout=5000)
            self.assertIn("qrGenerate", rpc_log)
            self.assertIn("qrPoll", rpc_log)

            # 4) Open VideoDetail -> verify UP & episodes -> launch DASH player
            tv.locator("text=B站原生全流程测试").first.click()
            tv.locator("[data-focus-group='bili-detail-cta']").wait_for(timeout=4000)
            detail_text = tv.locator("body").inner_text()
            self.assertIn("影视飓风", detail_text)
            self.assertIn("P2 实测", detail_text)
            tv.locator("[data-focus-group='bili-detail-cta'] >> text=立即播放").first.click()
            tv.locator(".tv-pvc-stage").first.wait_for(timeout=4000)

            open_msgs = tv.evaluate("() => window.__CORA_SPY__.ofType('nativePlayer.open')")
            self.assertGreater(len(open_msgs), 0, "[T4-E2E-04] DASH player failed to open")
            self.assertIn("a.m4s", str(open_msgs[-1].get("audioUrl", "")), "[T4-E2E-04] DASH audioUrl missing")
            self.assertEqual(open_msgs[-1].get("headers", {}).get("Referer"), "https://www.bilibili.com/")

            # 5) Danmaku overlay + quickActions (half-screen & tripleVideo) + extraTabs (画质/互动三连) + reportProgress
            tv.evaluate("""() => {
              window.__CORA_SPY__.emitPlayerTick({
                isActive: true, isPlaying: true, isBuffering: false, paused: false,
                currentTime: 2.1, duration: 300, playbackRate: 1
              });
            }""")
            tv.locator(".bili-dm-stage >> text=全流程弹幕").wait_for(timeout=4000)
            self.assertIn("danmaku", rpc_log)

            tv.locator("button[aria-label='半屏防挡弹幕']").first.click()
            self.assertEqual(tv.locator(".bili-dm-stage").get_attribute("data-danmaku-mode"), "half")

            tv.locator("button[aria-label='一键三连']").first.click()
            tv.wait_for_timeout(250)
            self.assertIn("tripleVideo", rpc_log)

            tv.keyboard.press("ArrowDown")
            tv.locator(".tv-pvc-drawer").wait_for(timeout=3000)
            drawer_text = tv.locator(".tv-pvc-drawer").inner_text()
            self.assertIn("画质", drawer_text)
            self.assertIn("互动三连", drawer_text)

            # Exit player -> flushProgress calls reportProgress RPC
            tv.keyboard.press("Escape")
            tv.wait_for_timeout(200)
            tv.keyboard.press("Escape")
            tv.wait_for_timeout(300)
            self.assertIn("reportProgress", rpc_log, "[T4-E2E-04] Exiting player did not trigger reportProgress RPC")
            self.assertEqual(errs + rem_errs, [])

    def test_t4_e2e_05_remoteweb_two_screen_sync_journey(self) -> None:
        """[T4-E2E-05] [F3] [F6] [F15] [F18] RemoteWeb Companion Two-Screen Synchronization Journey over /ws."""
        with IsolatedCrossHostServer() as host, PlaywrightSession() as pw:
            tv, errs = pw.open_tv_page(host.base_url)
            remote, rem_errs = pw.open_remote_page(host.base_url)

            remote.wait_for_timeout(500)
            self.assertTrue(
                remote.locator("#conn-dot").evaluate("el => el.classList.contains('online')"),
                "[T4-E2E-05] RemoteWeb failed to connect to LocalControlServer /ws",
            )

            # 1) Home 1x click from RemoteWeb exits app to HomeScreen
            launch_home_app(tv, "nas-cinema", "NAS 影院")
            before_n = len(host.get_commands())
            remote.locator(".hw-btn[data-cmd='home']").click()
            remote.wait_for_timeout(420)
            cmds = host.get_commands(since=before_n)
            self.assertTrue(any(c.get("cmd", {}).get("type") == "home" for c in cmds))
            tv.evaluate("() => window.__CORA_SPY__.emitRemote({type: 'home'})")
            tv.locator(".home-grid-items >> text=NAS 影院").first.wait_for(timeout=3000)

            # 2) Home 2x (<380ms) from RemoteWeb opens AppSwitcher
            before_n = len(host.get_commands())
            home_btn = remote.locator(".hw-btn[data-cmd='home']")
            home_btn.click()
            remote.wait_for_timeout(120)
            home_btn.click()
            remote.wait_for_timeout(200)
            cmds = host.get_commands(since=before_n)
            self.assertTrue(
                any(c.get("cmd", {}).get("type") == "multitask" and c.get("cmd", {}).get("action") == "toggle" for c in cmds),
                f"[T4-E2E-05] RemoteWeb double-tap Home did not send multitask toggle: {cmds}",
            )
            tv.evaluate("() => window.__CORA_SPY__.emitRemote({type: 'multitask', action: 'toggle'})")
            tv.locator(".app-switcher-backdrop, .app-switcher").first.wait_for(timeout=3000)
            tv.keyboard.press("Escape")
            tv.locator(".app-switcher-backdrop").wait_for(state="detached", timeout=3000)

            # 3) Home long-press (>=500ms) from RemoteWeb opens ControlCenter
            before_n = len(host.get_commands())
            box = home_btn.bounding_box()
            assert box is not None
            remote.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
            remote.mouse.down()
            remote.wait_for_timeout(600)
            remote.mouse.up()
            remote.wait_for_timeout(150)
            cmds = host.get_commands(since=before_n)
            self.assertTrue(
                any(c.get("cmd", {}).get("type") == "control_center" and c.get("cmd", {}).get("action") == "toggle" for c in cmds),
                f"[T4-E2E-05] RemoteWeb Home long-press did not send control_center toggle: {cmds}",
            )
            tv.evaluate("() => window.__CORA_SPY__.emitRemote({type: 'control_center', action: 'toggle'})")
            tv.locator(".cc-panel").first.wait_for(timeout=3000)
            tv.keyboard.press("Escape")
            tv.locator(".cc-backdrop").wait_for(state="detached", timeout=3000)
            tv.locator(".cc-panel").wait_for(state="detached", timeout=3000)

            # 4) Back long-press (>=500ms) from RemoteWeb force-quits active app to HomeScreen
            launch_home_app(tv, "nas-cinema", "NAS 影院")
            before_n = len(host.get_commands())
            back_btn = remote.locator(".hw-btn[data-cmd='back']")
            bbox = back_btn.bounding_box()
            assert bbox is not None
            remote.mouse.move(bbox["x"] + bbox["width"] / 2, bbox["y"] + bbox["height"] / 2)
            remote.mouse.down()
            remote.wait_for_timeout(600)
            remote.mouse.up()
            remote.wait_for_timeout(150)
            cmds = host.get_commands(since=before_n)
            self.assertTrue(
                any(c.get("cmd", {}).get("type") == "home" and c.get("cmd", {}).get("action") == "force_quit" for c in cmds),
                f"[T4-E2E-05] RemoteWeb Back long-press did not send force_quit: {cmds}",
            )
            tv.evaluate("() => window.__CORA_SPY__.emitRemote({type: 'home', action: 'force_quit'})")
            tv.locator(".home-grid-items >> text=NAS 影院").first.wait_for(timeout=3000)

            # 5) Volume down from RemoteWeb updates CrossHost systemStatus.volume and triggers 1.5s TV VolumeHUD
            before_n = len(host.get_commands())
            remote.locator("[data-cmd='volume_down']").first.click()
            remote.wait_for_timeout(250)
            cmds = host.get_commands(since=before_n)
            self.assertTrue(
                any(
                    (c.get("cmd", {}).get("type") == "audio" and c.get("cmd", {}).get("action") == "volume_down")
                    or (c.get("cmd", {}).get("type") == "volume" and c.get("cmd", {}).get("action") == "down")
                    for c in cmds
                ),
                "[T4-E2E-05] RemoteWeb volume_down command not received by CrossHost",
            )
            st_code, st_body = host.fetch_json("/api/system/status")
            self.assertEqual(st_code, 200)
            self.assertEqual(st_body.get("volume"), 45, f"[T4-E2E-05] Expected isolated host volume=45, got {st_body}")

            tv.evaluate("() => window.__CORA_SPY__.emitRemote({type: 'audio', action: 'volume_down', value: 45})")
            t_hud = time.monotonic()
            tv.wait_for_timeout(150)
            hud = tv.locator("[data-testid='volume-hud']").first
            self.assertGreater(hud.count(), 0, "[T4-E2E-05] Right-edge 1.5s glass volume HUD missing on TV")
            self.assertTrue(hud.is_visible(), "[T4-E2E-05] Volume HUD did not appear on TV")
            self.assertIn("45%", hud.inner_text())
            hud.wait_for(state="hidden", timeout=3500)
            self.assertGreaterEqual(time.monotonic() - t_hud, 1.3, "[T4-E2E-05] Volume HUD dismissed too early (<1.3s)")

            # 6) Phone #search-sheet two-screen input sync into TV input without 4x10 OSK
            launch_home_app(tv, "nas-cinema", "NAS 影院")
            tv.locator("text=搜索").first.click()
            tv.wait_for_timeout(250)
            tv.locator("input").first.focus()
            tv.wait_for_timeout(200)
            self.assertEqual(tv.locator(".tv-osk-grid, [data-testid='tv-osk']").count(), 0)
            active_syncs = [m for m in tv.evaluate("() => window.__CORA_SPY__.ofType('textInput.sync')") if m.get("active")]
            self.assertTrue(active_syncs)
            host.update_state({"scene": "nas.browse", "textInput": active_syncs[-1]})
            remote.wait_for_timeout(300)
            self.assertFalse(remote.locator("#search-sheet").evaluate("el => el.classList.contains('hidden')"))
            remote.locator("#search-input").fill("星际穿越")
            remote.wait_for_timeout(200)
            tv.evaluate("() => window.__CORA_SPY__.emitRemote({type: 'text_input', action: 'update', text: '星际穿越'})")
            tv.wait_for_timeout(200)
            self.assertEqual(tv.locator("input").first.input_value(), "星际穿越")
            self.assertEqual(errs + rem_errs, [])

    def test_t4_e2e_06_oobe_audio_switcher_aerial_screensaver_compact_fallback(self) -> None:
        """[T4-E2E-06] [F9] [F5] [F8] [F1] First-Boot OOBE -> Audio Output Switcher -> 4K Aerial Screensaver -> Compact Fallback."""
        with IsolatedCrossHostServer(memory_tier="standard") as host, _make_mock_services() as svc, PlaywrightSession() as pw:
            tv, errs = pw.open_tv_page(
                host.base_url,
                local_storage={"coraos_system_prefs_v1": json.dumps({"language": "zh-CN"})},
                oobe_completed=False,
            )

            tv.route(
                "**/api/screensaver/aerials",
                lambda r: r.fulfill(
                    status=200,
                    content_type="application/json",
                    body=json.dumps(
                        {
                            "ok": True,
                            "memoryTier": "standard",
                            "networkOnline": True,
                            "lowBandwidthHint": False,
                            "items": [
                                {
                                    "id": "iceland-fjord",
                                    "kicker": "AERIAL · ICELAND",
                                    "title": "冰岛极光峡湾",
                                    "subtitle": "64°56'N 23°18'W",
                                    "videoUrl": f"{svc.base_url}/aerial/sample.mp4",
                                    "cached": True,
                                    "ready": True,
                                    "source": "builtin-cache",
                                },
                                {
                                    "id": "dolomites-dawn",
                                    "kicker": "AERIAL · ITALY",
                                    "title": "多洛米蒂云海",
                                    "subtitle": "46°37'N 12°18'E",
                                    "videoUrl": f"{svc.base_url}/aerial/sample.mp4",
                                    "cached": True,
                                    "ready": True,
                                    "source": "builtin-cache",
                                },
                            ],
                        }
                    ),
                ),
            )

            # 1) Fullscreen OOBE Steps 1 -> 2 -> 3 -> 4 -> Enter Desktop
            tv.locator("[data-focus-group='oobe-step1-actions'] button").first.wait_for(timeout=4000)
            tv.locator("[data-focus-group='oobe-step1-actions'] button").first.click()
            tv.locator("[data-oobe-step='2']").wait_for(timeout=3000)
            tv.locator("[data-focus-group='oobe-step2-next'] button").first.click()
            tv.locator("[data-oobe-step='3']").wait_for(timeout=3000)
            tv.locator("[data-focus-group='oobe-step3-next'] button").first.click()
            tv.locator("[data-oobe-step='4']").wait_for(timeout=3000)
            tv.locator("[data-focus-group='oobe-step4-done'] button").first.click()
            tv.locator("[data-cora-oobe-fullscreen='true']").wait_for(state="hidden", timeout=4000)
            self.assertEqual(tv.evaluate("() => localStorage.getItem('coraos.oobe.done')"), "1")

            # 2) ControlCenter Audio Output Switcher -> select Denon AVR Optical
            tv.evaluate("() => window.__CORA_SPY__.emitRemote({type: 'control_center', action: 'open'})")
            tv.locator(".cc-tile.is-wide").first.wait_for(timeout=3000)
            tv.locator(".cc-tile.is-wide").first.click()
            tv.locator("[data-focus-group='cc-audio-devices']").wait_for(timeout=3000)
            tv.locator("[data-focus-group='cc-audio-devices'] >> text=Denon AVR Optical").first.click()
            tv.wait_for_timeout(300)
            calls = host.get_system_calls()
            self.assertTrue(
                any(c.get("op") == "selectAudioDevice" and c.get("id") == "avr-1" for c in calls),
                f"[T4-E2E-06] selectAudioDevice(avr-1) not recorded: {calls}",
            )

            # 3) Standard-tier 4K Aerial Video Screensaver + ArrowRight scene switch
            tv.evaluate("() => window.__CORA_SPY__.emitRemote({type: 'control_center', action: 'open'})")
            tv.locator(".cc-panel >> text=立即屏保").first.click()
            tv.locator(".tv-screensaver").wait_for(timeout=4000)
            tv.locator(".tv-screensaver video").first.wait_for(timeout=4000)
            first_title = tv.locator(".tv-ss-loc-title").inner_text()
            tv.keyboard.press("ArrowRight")
            tv.wait_for_timeout(250)
            second_title = tv.locator(".tv-ss-loc-title").inner_text()
            self.assertNotEqual(first_title, second_title, "[T4-E2E-06] ArrowRight did not switch Aerial screensaver scene")
            self.assertEqual(errs, [])

        # 4) Compact tier fallback: no <video>, lightweight illustration renders
        with IsolatedCrossHostServer(memory_tier="compact") as compact_host, PlaywrightSession() as pw:
            tv_c, errs_c = pw.open_tv_page(compact_host.base_url)
            tv_c.evaluate("() => window.__CORA_SPY__.emitRemote({type: 'control_center', action: 'open'})")
            tv_c.locator(".cc-panel >> text=立即屏保").first.click()
            tv_c.locator(".tv-screensaver").wait_for(timeout=4000)
            tv_c.wait_for_timeout(300)
            self.assertEqual(tv_c.locator(".tv-screensaver video").count(), 0, "[T4-E2E-06] Compact tier must NOT render <video> in screensaver")
            self.assertGreater(tv_c.locator(".tv-screensaver img.tv-ss-backdrop-media").count(), 0, "[T4-E2E-06] Compact tier missing illustration fallback")
            self.assertEqual(errs_c, [])


if __name__ == "__main__":
    unittest.main()
