(function () {
  let ws = null;
  let reconnectTimer = null;
  let myPlayerIndex = 0;
  let autoSwitchedToGamepad = false;
  let serverState = {
    scene: "launcher",
    activeAppName: "CoraOS 桌面",
    volume: 50,
    isMuted: false,
    player: {},
    channels: [],
    apps: []
  };
  let isScrubbingSeek = false;
  let lastRenderedDeckSignature = "";

  // =========================================================================
  // 1. Tactile Haptic Engine (iOS 18+ Taptic Switch + Vibration API Fallback)
  // =========================================================================
  const hapticLabel = document.getElementById("ios-haptic-label");
  let lastHapticTime = 0;

  function triggerHaptic(minIntervalMs = 28) {
    const now = performance.now();
    if (now - lastHapticTime < minIntervalMs) return;
    lastHapticTime = now;

    if (navigator.vibrate) {
      navigator.vibrate(10);
    } else if (hapticLabel) {
      try {
        hapticLabel.click();
      } catch (_) {}
    }
  }

  // Keep iPhone screen awake while sitting on couch
  async function requestWakeLock() {
    if ("wakeLock" in navigator) {
      try {
        await navigator.wakeLock.request("screen");
      } catch (_) {}
    }
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      requestWakeLock();
      void checkConnectionAlive();
    }
  });
  requestWakeLock();

  // =========================================================================
  // 2. Dynamic TV Discovery, .local Upgrade & Sub-Second WebSocket Reconnect
  // =========================================================================
  const REGISTRY_KEY = "coraos.remote.registry.v2";
  const DEFAULT_PORT = location.port || "8765";
  const isStandalone =
    window.matchMedia?.("(display-mode: standalone)").matches || window.navigator.standalone === true;
  const isFreshQRScan = new URLSearchParams(location.search).has("p");

  const connDot = document.getElementById("conn-dot");
  const sceneLabel = document.getElementById("active-scene-label");

  function isIPv4Host(host) {
    return /^\d{1,3}(\.\d{1,3}){3}$/.test(String(host || ""));
  }

  function loadRegistry() {
    try {
      const raw = localStorage.getItem(REGISTRY_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") return parsed;
      }
    } catch (_) {}
    return {
      deviceId: "",
      hostName: "CoraOS",
      activeOrigin: location.origin,
      port: DEFAULT_PORT,
      mdnsAliases: ["coraos.local"],
      knownIPs: []
    };
  }

  let registry = loadRegistry();
  let activeOrigin = isFreshQRScan ? location.origin : registry.activeOrigin || location.origin;
  let wsConnectWatchdog = null;

  const rt = (k, fallback) => (window.CoraRemoteI18n ? window.CoraRemoteI18n.t(k) : fallback);
  document.getElementById("btn-lang-cycle")?.addEventListener("click", () => {
    triggerHaptic();
    window.CoraRemoteI18n?.cycleLanguage();
    if (serverState && serverState.type === "state") applyServerState(serverState);
  });
  let consecutiveWsFailures = 0;
  let discoveryPromise = null;
  let mdnsUpgradeTried = false;
  let lastPingInfo = null;
  let lastPingRtt = null;

  function saveRegistry(patch = {}) {
    registry = { ...registry, ...patch };
    try {
      localStorage.setItem(REGISTRY_KEY, JSON.stringify(registry));
    } catch (_) {}
  }

  function apiURL(path) {
    return `${activeOrigin}${path}`;
  }

  function apiFetch(path, init) {
    return fetch(apiURL(path), init);
  }

  function wsURLForOrigin(origin) {
    const u = new URL(origin);
    const proto = u.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${u.host}/ws`;
  }

  async function probeOrigin(origin, timeoutMs = 750, externalSignal) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const onAbort = () => ctrl.abort();
    externalSignal?.addEventListener("abort", onAbort, { once: true });
    const t0 = performance.now();
    try {
      const res = await fetch(`${origin}/api/ping`, {
        signal: ctrl.signal,
        cache: "no-store"
      });
      if (!res.ok) return null;
      const data = await res.json();
      if (!data || data.ok !== true || data.service !== "coraos") return null;
      return { origin, data, rtt: Math.max(1, Math.round(performance.now() - t0)) };
    } catch (_) {
      return null;
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener("abort", onAbort);
    }
  }

  function recordPingSuccess(origin, data, rtt) {
    lastPingInfo = data;
    lastPingRtt = rtt;
    const aliases = Array.from(
      new Set([...(Array.isArray(data.mdnsAliases) ? data.mdnsAliases : []), ...(registry.mdnsAliases || []), "coraos.local"])
    ).filter(Boolean);
    const ips = Array.from(
      new Set([...(Array.isArray(data.lanIPs) ? data.lanIPs : []), data.ip, ...(registry.knownIPs || [])])
    )
      .filter((ip) => isIPv4Host(ip))
      .slice(0, 10);

    saveRegistry({
      deviceId: data.deviceId || registry.deviceId,
      hostName: data.hostName || registry.hostName,
      activeOrigin: origin,
      port: String(data.port || DEFAULT_PORT),
      mdnsAliases: aliases,
      knownIPs: ips
    });
    updateDeviceCardUI();
  }

  async function tryAutoUpgradeToMdns(pingData) {
    if (mdnsUpgradeTried || isStandalone || !isIPv4Host(location.hostname)) return;
    mdnsUpgradeTried = true;
    const port = String(pingData.port || DEFAULT_PORT);
    const candidates = Array.from(
      new Set([
        `http://${pingData.mdnsHost || "coraos.local"}:${port}`,
        ...(Array.isArray(pingData.mdnsAliases) ? pingData.mdnsAliases.map((h) => `http://${h}:${port}`) : [])
      ])
    );
    const probes = await Promise.all(candidates.map((o) => probeOrigin(o, 750)));
    const matched = probes.find((p) => p && (!pingData.deviceId || p.data.deviceId === pingData.deviceId));
    if (matched && matched.origin !== location.origin) {
      recordPingSuccess(matched.origin, matched.data, matched.rtt);
      window.location.replace(`${matched.origin}/`);
    }
  }

  async function gatherWebRTCSuggestedSubnets() {
    if (typeof RTCPeerConnection === "undefined") return [];
    return new Promise((resolve) => {
      const subnets = new Set();
      let pc = null;
      const done = () => {
        try { pc?.close(); } catch (_) {}
        resolve(Array.from(subnets));
      };
      const timer = setTimeout(done, 220);
      try {
        pc = new RTCPeerConnection({ iceServers: [] });
        pc.createDataChannel("p");
        pc.onicecandidate = (ev) => {
          const cand = ev.candidate?.candidate || "";
          const m = cand.match(/\b(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}\b/);
          if (m && !m[1].startsWith("127.") && !m[1].startsWith("169.254.")) {
            subnets.add(m[1]);
          }
          if (!ev.candidate) {
            clearTimeout(timer);
            done();
          }
        };
        pc.createOffer().then((o) => pc.setLocalDescription(o)).catch(() => {
          clearTimeout(timer);
          done();
        });
      } catch (_) {
        clearTimeout(timer);
        done();
      }
    });
  }

  function buildDhcpHostOrder(prefix) {
    if (prefix === "172.20.10") {
      // iPhone personal hotspot assigns .1 .. .14
      return Array.from({ length: 14 }, (_, i) => i + 1);
    }
    const hosts = [];
    for (let i = 2; i <= 65; i++) hosts.push(i);
    for (let i = 100; i <= 160; i++) hosts.push(i);
    for (let i = 66; i <= 99; i++) hosts.push(i);
    for (let i = 161; i <= 254; i++) hosts.push(i);
    hosts.push(1);
    return hosts;
  }

  function switchToFoundTV(found) {
    activeOrigin = found.origin;
    consecutiveWsFailures = 0;
    recordPingSuccess(found.origin, found.data, found.rtt);
    try { ws?.close(); } catch (_) {}
    ws = null;
    ensureSocketConnected();
    apiFetch("/api/state")
      .then((r) => r.json())
      .then((st) => {
        if (st && st.type === "state") applyServerState(st);
      })
      .catch(() => {});
    if (!isStandalone && found.origin !== location.origin) {
      window.location.replace(`${found.origin}/`);
    }
  }

  async function discoverAndSwitchTV({ manual = false, onProgress } = {}) {
    if (discoveryPromise) return discoveryPromise;
    discoveryPromise = (async () => {
      const port = String(registry.port || DEFAULT_PORT);
      const pairedId = registry.deviceId || "";
      sceneLabel.textContent = "正在搜寻新网络中的电视…";

      // Tier 1: Parallel fast probe (mDNS aliases + known IPs + current origin)
      const tier1Set = new Set([location.origin, activeOrigin]);
      for (const alias of registry.mdnsAliases || ["coraos.local"]) {
        tier1Set.add(`http://${alias}:${port}`);
      }
      tier1Set.add(`http://coraos.local:${port}`);
      for (const ip of registry.knownIPs || []) {
        if (isIPv4Host(ip)) tier1Set.add(`http://${ip}:${port}`);
      }

      onProgress?.(12, "正在尝试域名与历史地址直连…");
      const tier1Results = (await Promise.all(Array.from(tier1Set).map((o) => probeOrigin(o, 750)))).filter(Boolean);
      if (!manual && tier1Results.length > 0) {
        const preferred = (pairedId && tier1Results.find((r) => r.data.deviceId === pairedId)) || tier1Results[0];
        switchToFoundTV(preferred);
        onProgress?.(100, `已闪连 ${preferred.data.hostName}`);
        return [preferred];
      }

      // Tier 2: High-speed /24 subnet radar scan (64 concurrent probes per wave)
      const rtcSubnets = await gatherWebRTCSuggestedSubnets();
      const subnetSet = new Set(rtcSubnets);
      if (isIPv4Host(location.hostname)) {
        subnetSet.add(location.hostname.split(".").slice(0, 3).join("."));
      }
      for (const ip of registry.knownIPs || []) {
        if (isIPv4Host(ip)) subnetSet.add(ip.split(".").slice(0, 3).join("."));
      }
      [
        "172.20.10",
        "192.168.31",
        "192.168.1",
        "192.168.0",
        "192.168.3",
        "192.168.50",
        "192.168.2",
        "192.168.5",
        "192.168.123",
        "192.168.10",
        "10.0.0"
      ].forEach((s) => subnetSet.add(s));

      const targets = [];
      for (const prefix of subnetSet) {
        for (const host of buildDhcpHostOrder(prefix)) {
          const origin = `http://${prefix}.${host}:${port}`;
          if (!tier1Set.has(origin)) targets.push(origin);
        }
      }

      const foundMap = new Map(tier1Results.map((r) => [r.data.deviceId || r.origin, r]));
      const radarAbort = new AbortController();
      const WAVE_SIZE = 64;
      let scanned = 0;

      for (let i = 0; i < targets.length; i += WAVE_SIZE) {
        if (radarAbort.signal.aborted) break;
        const wave = targets.slice(i, i + WAVE_SIZE);
        const resList = await Promise.all(wave.map((o) => probeOrigin(o, 500, radarAbort.signal)));
        scanned += wave.length;
        const pct = Math.min(96, 15 + Math.round((scanned / Math.min(targets.length, 1600)) * 80));
        onProgress?.(pct, `雷达扫描中 (${scanned} IP)…`);

        for (const hit of resList) {
          if (!hit) continue;
          foundMap.set(hit.data.deviceId || hit.origin, hit);
          if (!manual && (!pairedId || hit.data.deviceId === pairedId)) {
            radarAbort.abort();
            switchToFoundTV(hit);
            onProgress?.(100, `已发现并切换至 ${hit.data.hostName}`);
            return Array.from(foundMap.values());
          }
        }
        if (scanned >= 1600 && foundMap.size > 0) break;
      }

      const allFound = Array.from(foundMap.values());
      if (!manual && allFound.length > 0) {
        switchToFoundTV(allFound[0]);
      }
      onProgress?.(100, allFound.length > 0 ? `发现 ${allFound.length} 台电视` : "未在当前 Wi-Fi 发现电视");
      return allFound;
    })().finally(() => {
      discoveryPromise = null;
    });
    return discoveryPromise;
  }

  async function checkConnectionAlive() {
    const hit = await probeOrigin(activeOrigin, 900);
    if (hit) {
      recordPingSuccess(hit.origin, hit.data, hit.rtt);
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        ensureSocketConnected();
      }
      return true;
    }
    try { ws?.close(); } catch (_) {}
    ws = null;
    void discoverAndSwitchTV();
    return false;
  }

  function ensureSocketConnected() {
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    const targetOrigin = activeOrigin;
    clearTimeout(wsConnectWatchdog);
    const socket = new WebSocket(wsURLForOrigin(targetOrigin));
    ws = socket;

    wsConnectWatchdog = setTimeout(() => {
      if (ws === socket && socket.readyState !== WebSocket.OPEN) {
        consecutiveWsFailures += 1;
        try { socket.close(); } catch (_) {}
        ws = null;
        void discoverAndSwitchTV();
      }
    }, 1400);

    socket.onopen = () => {
      if (ws !== socket) return;
      clearTimeout(wsConnectWatchdog);
      consecutiveWsFailures = 0;
      connDot.classList.add("online");
      sceneLabel.textContent = serverState.activeAppName || "已连接 CoraOS";
      void probeOrigin(targetOrigin, 800).then((hit) => {
        if (hit) {
          recordPingSuccess(hit.origin, hit.data, hit.rtt);
          void tryAutoUpgradeToMdns(hit.data);
        }
      });
    };

    socket.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === "welcome") {
          myPlayerIndex = typeof msg.playerIndex === "number" ? msg.playerIndex : 0;
          const badge = document.getElementById("gp-player-badge");
          if (badge) badge.textContent = `P${myPlayerIndex + 1} 手柄`;
        } else if (msg.type === "state") {
          applyServerState(msg);
        } else if (msg.type === "ai_event" && msg.event) {
          handleAIStreamEvent(msg.event);
        }
      } catch (_) {}
    };

    socket.onclose = () => {
      if (ws !== socket) return;
      clearTimeout(wsConnectWatchdog);
      ws = null;
      connDot.classList.remove("online");
      sceneLabel.textContent = "断线重连中…";
      consecutiveWsFailures += 1;
      clearTimeout(reconnectTimer);
      if (consecutiveWsFailures >= 2) {
        void discoverAndSwitchTV();
      } else {
        reconnectTimer = setTimeout(ensureSocketConnected, 700);
      }
    };

    socket.onerror = () => {
      try { socket.close(); } catch (_) {}
    };
  }

  function sendCmd(payload) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    } else {
      // Seamless HTTP fallback so control always works even before WS upgrades or under strict proxies
      apiFetch("/api/cmd", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      }).catch(() => {});
    }
  }

  window.addEventListener("online", () => void checkConnectionAlive());
  setInterval(() => {
    if (document.visibilityState === "visible") {
      void checkConnectionAlive();
    }
  }, 6000);

  // Initial HTTP ping + state fetch so UI populates immediately in <50ms
  probeOrigin(activeOrigin, 800).then((hit) => {
    if (hit) {
      recordPingSuccess(hit.origin, hit.data, hit.rtt);
      void tryAutoUpgradeToMdns(hit.data);
    } else {
      void discoverAndSwitchTV();
    }
  });

  apiFetch("/api/state")
    .then((r) => r.json())
    .then((st) => {
      if (st && st.type === "state") applyServerState(st);
    })
    .catch(() => {});

  ensureSocketConnected();

  // =========================================================================
  // 3. State Sync & Context-Morphing Smart Deck
  // =========================================================================
  function formatTime(sec) {
    if (!sec || !isFinite(sec)) return "00:00";
    const s = Math.floor(sec);
    const m = Math.floor(s / 60);
    const h = Math.floor(m / 60);
    const pad = (n) => String(n).padStart(2, "0");
    return h > 0 ? `${h}:${pad(m % 60)}:${pad(s % 60)}` : `${pad(m)}:${pad(s % 60)}`;
  }

  function applyServerState(state) {
    serverState = state;
    connDot.classList.add("online");
    if (state.locale && window.CoraRemoteI18n?.setHostLocale) {
      window.CoraRemoteI18n.setHostLocale(state.locale);
    }

    const p = state.player || {};
    if (state.screenLocked) {
      sceneLabel.textContent = rt("top.locked", "🔒 主机已锁屏");
    } else if ((state.scene === "media.play" || state.scene === "nas.play") && p.title) {
      sceneLabel.textContent = `${state.activeAppName || "Media"} · ${p.title}`;
    } else {
      sceneLabel.textContent = state.activeAppName || rt("top.desktop", "CoraOS 桌面");
    }

    const lockBanner = document.getElementById("btn-unlock-banner");
    if (lockBanner) {
      lockBanner.classList.toggle("hidden", !state.screenLocked);
    }

    document.getElementById("vol-percent").textContent = state.isMuted ? rt("remote.muted", "静音") : `${state.volume ?? 50}%`;
    document.getElementById("mute-label").textContent = state.isMuted ? rt("remote.muted", "已静音") : rt("remote.mute", "静音");

    const padHint = document.getElementById("pad-hint");
    if (state.scene === "media.play" || state.scene === "nas.play") {
      padHint.textContent = rt("remote.padHintMedia", "下滑呼出选集推荐 · 左右快进 · 长按2×倍速");
    } else {
      padHint.textContent = rt("remote.padHint", "轻扫移动焦点 · 单击确认");
    }

    renderContextDeck(state);
    renderAppsAndChannels(state);
    syncLinkedTextInput(state.textInput);

    if (window.CoraGameController?.onServerState) {
      window.CoraGameController.onServerState(state);
    }

    if (state.scene === "game.play") {
      if (!document.getElementById("view-gamepad")?.classList.contains("active")) {
        autoSwitchedToGamepad = true;
        switchMode("gamepad", true);
      }
    } else if (autoSwitchedToGamepad && state.scene === "launcher") {
      autoSwitchedToGamepad = false;
      switchMode("remote", true);
    }
  }

  function renderContextDeck(state) {
    const deck = document.getElementById("context-deck");
    const p = state.player || {};

    // Update live progress bar values in-place if already rendered in media.play / nas.play mode
    const existingSlider = document.getElementById("live-seek-slider");
    const existingTime = document.getElementById("live-seek-time");
    const existingTitle = document.getElementById("live-video-title");
    const existingPlayBtn = document.getElementById("nas-play-toggle");
    if (existingTitle && p.title) {
      existingTitle.textContent = p.title;
    }
    if (existingPlayBtn) {
      existingPlayBtn.textContent = p.paused ? "▶ 继续" : "⏸ 暂停";
    }
    if (existingSlider && !isScrubbingSeek && p.duration > 0) {
      existingSlider.max = String(Math.floor(p.duration));
      existingSlider.value = String(Math.floor(p.currentTime || 0));
      if (existingTime) {
        existingTime.textContent = `${formatTime(p.currentTime)} / ${formatTime(p.duration)}`;
      }
    }

    const sig = [
      state.scene,
      p.danmakuEnabled,
      p.danmakuHalfScreen,
      p.qualityText,
      p.liked,
      p.activeTab,
      (p.duration || 0) > 0 ? "hasDur" : "noDur"
    ].join("|");

    if (sig === lastRenderedDeckSignature) return;
    lastRenderedDeckSignature = sig;

    if (state.scene === "media.play") {
      deck.innerHTML = `
        <div class="player-mini-bar">
          <div class="player-mini-title">
            <strong id="live-video-title">${escapeHTML(p.title || "正在播放")}</strong>
            <span class="player-mini-time" id="live-seek-time">${formatTime(p.currentTime)} / ${formatTime(p.duration)}</span>
          </div>
          <input type="range" class="seek-slider" id="live-seek-slider" min="0" max="${Math.max(1, Math.floor(p.duration || 100))}" value="${Math.floor(p.currentTime || 0)}" />
        </div>
        <div class="deck-chips">
          <button class="chip-btn" data-media="drawer">
            📑 选集/推荐
          </button>
          <button class="chip-btn ${p.danmakuEnabled !== false ? "chip-on" : ""}" data-media="subtitle.toggle">
            ${p.danmakuEnabled !== false ? "💬 弹幕/字幕开" : "🚫 弹幕/字幕关"}
          </button>
          <button class="chip-btn ${p.danmakuHalfScreen ? "chip-on" : ""}" data-media="subtitle.secondary">
            📺 半屏防挡
          </button>
          <button class="chip-btn" id="btn-pick-quality">
            🎞️ ${escapeHTML(p.qualityText || "画质")}
          </button>
          <button class="chip-btn ${p.liked ? "chip-on" : ""}" data-media="like">
            👍 点赞
          </button>
          <button class="chip-btn" data-media="triple">
            🔥 三连
          </button>
        </div>
      `;
      bindSeekSlider();
      const qBtn = document.getElementById("btn-pick-quality");
      if (qBtn) qBtn.addEventListener("click", openQualitySheet);
    } else if (state.scene === "nas.play") {
      deck.innerHTML = `
        <div class="player-mini-bar">
          <div class="player-mini-title">
            <strong id="live-video-title">${escapeHTML(p.title || state.activeAppName || "正在播放")}</strong>
            <span class="player-mini-time" id="live-seek-time">${formatTime(p.currentTime)} / ${formatTime(p.duration)}</span>
          </div>
          <input type="range" class="seek-slider" id="live-seek-slider" min="0" max="${Math.max(1, Math.floor(p.duration || 100))}" value="${Math.floor(p.currentTime || 0)}" />
        </div>
        <div class="deck-chips">
          <button class="chip-btn" data-media="drawer">
            📑 选集/设置
          </button>
          <button class="chip-btn" data-seek="-15">⏪ -15秒</button>
          <button class="chip-btn" data-seek="15">⏩ +15秒</button>
          <button class="chip-btn" id="nas-play-toggle" data-player="togglePlay">
            ${p.paused ? "▶ 继续" : "⏸ 暂停"}
          </button>
        </div>
      `;
      bindSeekSlider();
    } else if (state.scene === "media.browse") {
      const tab = p.activeTab || "recommend";
      deck.innerHTML = `
        <div class="deck-chips">
          <button class="chip-btn ${tab === "recommend" || tab === "home" ? "chip-on" : ""}" data-mediatab="home">🔥 精选</button>
          <button class="chip-btn ${tab === "popular" ? "chip-on" : ""}" data-mediatab="popular">🏆 热门</button>
          <button class="chip-btn" data-media="refresh">↻ 换一批</button>
          <button class="chip-btn" id="deck-media-search">🔍 搜索</button>
        </div>
      `;
      document.getElementById("deck-media-search")?.addEventListener("click", openSearchSheet);
    } else if (state.scene === "web.generic" || state.scene === "web.tv") {
      deck.innerHTML = `
        <div class="deck-chips">
          <button class="chip-btn" id="deck-force-fs">🖥️ 强制全屏</button>
          <button class="chip-btn" data-seek="-15">⏪ -15秒</button>
          <button class="chip-btn" data-seek="15">⏩ +15秒</button>
          <button class="chip-btn" id="deck-web-search">🔍 站内搜片</button>
        </div>
      `;
      document.getElementById("deck-force-fs")?.addEventListener("click", () => {
        triggerHaptic();
        sendCmd({ type: "generic", action: "fullscreen" });
      });
      document.getElementById("deck-web-search")?.addEventListener("click", openSearchSheet);
    } else {
      // Dynamic quick bar driven by server channels (no hardcoded 3rd-party apps)
      const chipsHtml = (state.channels || [])
        .slice(0, 4)
        .map((ch) => `<button class="chip-btn" data-openchannel="${escapeHTML(ch.id)}">${escapeHTML(ch.title)}</button>`)
        .join("");
      deck.innerHTML = `
        <div class="deck-chips">
          ${chipsHtml}
          <button class="chip-btn" id="deck-quick-search">🔍 搜索/输入</button>
        </div>
      `;
      document.getElementById("deck-quick-search")?.addEventListener("click", openSearchSheet);
    }

    // Bind delegated buttons inside context deck
    deck.querySelectorAll("[data-media]").forEach((btn) => {
      btn.addEventListener("click", () => {
        triggerHaptic();
        sendCmd({ type: "media", action: btn.dataset.media });
      });
    });
    deck.querySelectorAll("[data-mediatab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        triggerHaptic();
        sendCmd({ type: "media", action: "tab", stringValue: btn.dataset.mediatab });
      });
    });
    deck.querySelectorAll("[data-openchannel]").forEach((btn) => {
      btn.addEventListener("click", () => {
        triggerHaptic();
        sendCmd({ type: "open_channel", channelId: btn.dataset.openchannel });
      });
    });
    deck.querySelectorAll("[data-seek]").forEach((btn) => {
      btn.addEventListener("click", () => {
        triggerHaptic();
        sendCmd({ type: "player", action: "seekDelta", value: Number(btn.dataset.seek) });
      });
    });
    deck.querySelectorAll("[data-player]").forEach((btn) => {
      btn.addEventListener("click", () => {
        triggerHaptic();
        sendCmd({ type: "player", action: btn.dataset.player });
      });
    });
  }

  function bindSeekSlider() {
    const slider = document.getElementById("live-seek-slider");
    const timeLabel = document.getElementById("live-seek-time");
    if (!slider) return;

    slider.addEventListener("touchstart", () => { isScrubbingSeek = true; }, { passive: true });
    slider.addEventListener("mousedown", () => { isScrubbingSeek = true; });
    slider.addEventListener("input", () => {
      if (timeLabel) {
        timeLabel.textContent = `${formatTime(Number(slider.value))} / ${formatTime(Number(slider.max))}`;
      }
    });
    const commitSeek = () => {
      isScrubbingSeek = false;
      triggerHaptic();
      sendCmd({ type: "player", action: "seekTo", value: Number(slider.value) });
    };
    slider.addEventListener("touchend", commitSeek);
    slider.addEventListener("mouseup", commitSeek);
    slider.addEventListener("change", commitSeek);
  }

  let lastAppsCount = -1;
  function renderAppsAndChannels(state) {
    const channelsWrap = document.getElementById("remote-channels-list");
    const appsWrap = document.getElementById("remote-apps-grid");
    if (!channelsWrap || !appsWrap) return;

    const totalCount = (state.channels?.length || 0) + (state.apps?.length || 0);
    if (totalCount === lastAppsCount) return;
    lastAppsCount = totalCount;

    channelsWrap.innerHTML = (state.channels || [])
      .map(
        (ch) => `
        <button class="remote-channel-card" data-cid="${ch.id}" style="background: linear-gradient(135deg, ${ch.accentHex}, ${ch.secondaryHex})">
          <strong>${escapeHTML(ch.title)}</strong>
          <small>${escapeHTML(ch.badge)}</small>
        </button>
      `
      )
      .join("");

    channelsWrap.querySelectorAll("[data-cid]").forEach((btn) => {
      btn.addEventListener("click", () => {
        triggerHaptic();
        sendCmd({ type: "open_channel", channelId: btn.dataset.cid });
        switchMode("remote");
      });
    });

    appsWrap.innerHTML = (state.apps || [])
      .map(
        (app) => `
        <button class="remote-app-item" data-apath="${escapeHTML(app.path)}">
          <img src="${app.iconDataURL || "/icon.svg"}" alt="" loading="lazy" />
          <span>${escapeHTML(app.name)}</span>
        </button>
      `
      )
      .join("");

    appsWrap.querySelectorAll("[data-apath]").forEach((btn) => {
      btn.addEventListener("click", () => {
        triggerHaptic();
        sendCmd({ type: "open_app", appPath: btn.dataset.apath });
        switchMode("remote");
      });
    });
  }

  // =========================================================================
  // 4. Apple TV Siri Remote Blind-Touch Clickpad Gesture Engine
  // =========================================================================
  const clickpad = document.getElementById("clickpad");
  const ripple = document.getElementById("pad-ripple");

  let padStartX = 0;
  let padStartY = 0;
  let padStartTime = 0;
  let padSwiped = false;
  let hold2xTimer = null;
  let isHolding2x = false;
  let repeatNavTimer = null;

  function showRipple(clientX, clientY) {
    const rect = clickpad.getBoundingClientRect();
    ripple.style.left = `${clientX - rect.left}px`;
    ripple.style.top = `${clientY - rect.top}px`;
    ripple.classList.add("active");
    setTimeout(() => ripple.classList.remove("active"), 240);
  }

  // 焦点视差：手指位置（-1..1）以 30Hz 上报给 Mac 桌面
  let lastTouchSent = 0;
  function reportTouch(e, active) {
    if (!(serverState.scene === "launcher" || serverState.scene === "nas.browse")) return;
    if (!active) {
      sendCmd({ type: "touch", action: "end", dx: 0, dy: 0 });
      return;
    }
    const now = performance.now();
    if (now - lastTouchSent < 33) return;
    lastTouchSent = now;
    const r = clickpad.getBoundingClientRect();
    const clamp = (v) => Math.max(-1, Math.min(1, v));
    sendCmd({
      type: "touch",
      action: "move",
      dx: clamp(((e.clientX - r.left) / r.width) * 2 - 1),
      dy: clamp(((e.clientY - r.top) / r.height) * 2 - 1)
    });
  }

  clickpad.addEventListener("pointerdown", (e) => {
    clickpad.setPointerCapture(e.pointerId);
    clickpad.classList.add("pressed");
    reportTouch(e, true);
    padStartX = e.clientX;
    padStartY = e.clientY;
    padStartTime = performance.now();
    padSwiped = false;
    isHolding2x = false;
    showRipple(e.clientX, e.clientY);

    // Long press center in video playback -> 2.0x Temporary Speed Boost!
    clearTimeout(hold2xTimer);
    hold2xTimer = setTimeout(() => {
      if (!padSwiped && (serverState.scene === "media.play" || serverState.scene === "nas.play" || serverState.scene === "web.generic" || serverState.scene === "web.tv")) {
        isHolding2x = true;
        triggerHaptic(0);
        sendCmd({ type: "player", action: "holdRateStart" });
      }
    }, 420);
  });

  clickpad.addEventListener("pointermove", (e) => {
    if (!clickpad.hasPointerCapture(e.pointerId) || isHolding2x) return;
    reportTouch(e, true);
    const dx = e.clientX - padStartX;
    const dy = e.clientY - padStartY;
    const threshold = 34;

    if (!padSwiped && (Math.abs(dx) > threshold || Math.abs(dy) > threshold)) {
      padSwiped = true;
      clearTimeout(hold2xTimer);
      const dir = Math.abs(dx) > Math.abs(dy)
        ? (dx > 0 ? "right" : "left")
        : (dy > 0 ? "down" : "up");

      triggerHaptic();
      sendCmd({ type: "nav", key: dir });
      showRipple(e.clientX, e.clientY);

      // Hold swipe to continuously glide through cards
      clearInterval(repeatNavTimer);
      if (serverState.scene !== "media.play" && serverState.scene !== "nas.play") {
        repeatNavTimer = setInterval(() => {
          triggerHaptic(80);
          sendCmd({ type: "nav", key: dir });
        }, 210);
      }
    }
  });

  function endPadGesture(e) {
    clickpad.classList.remove("pressed");
    reportTouch(e, false);
    clearTimeout(hold2xTimer);
    clearInterval(repeatNavTimer);

    if (isHolding2x) {
      isHolding2x = false;
      triggerHaptic(0);
      sendCmd({ type: "player", action: "holdRateEnd" });
      return;
    }

    const elapsed = performance.now() - padStartTime;
    if (!padSwiped && elapsed < 420) {
      triggerHaptic(0);
      sendCmd({ type: "nav", key: "select" });
    }
  }

  clickpad.addEventListener("pointerup", endPadGesture);
  clickpad.addEventListener("pointercancel", () => {
    clickpad.classList.remove("pressed");
    clearTimeout(hold2xTimer);
    clearInterval(repeatNavTimer);
    if (isHolding2x) {
      isHolding2x = false;
      sendCmd({ type: "player", action: "holdRateEnd" });
    }
  });

  // =========================================================================
  // 5. Right-Edge Pixel-Smooth Scroll Wheel with Momentum Inertia
  // =========================================================================
  const scrollWheel = document.getElementById("scroll-wheel");
  let wheelLastY = 0;
  let wheelVelocity = 0;
  let wheelLastTime = 0;
  let wheelNotchAccum = 0;
  let momentumRAF = null;

  scrollWheel.addEventListener("pointerdown", (e) => {
    scrollWheel.setPointerCapture(e.pointerId);
    scrollWheel.classList.add("scrolling");
    cancelAnimationFrame(momentumRAF);
    wheelLastY = e.clientY;
    wheelLastTime = performance.now();
    wheelVelocity = 0;
    wheelNotchAccum = 0;
    triggerHaptic(0);
  });

  scrollWheel.addEventListener("pointermove", (e) => {
    if (!scrollWheel.hasPointerCapture(e.pointerId)) return;
    const now = performance.now();
    const dt = Math.max(1, now - wheelLastTime);
    const dy = e.clientY - wheelLastY;
    wheelLastY = e.clientY;
    wheelLastTime = now;

    // Natural scroll feeling: dragging finger up pushes page down
    const pixelDeltaY = -dy * 2.4;
    wheelVelocity = pixelDeltaY / dt;

    wheelNotchAccum += Math.abs(dy);
    if (wheelNotchAccum >= 32) {
      wheelNotchAccum = 0;
      triggerHaptic(35);
    }

    sendCmd({ type: "scroll", sx: 0, sy: pixelDeltaY });
  });

  function endWheelScroll() {
    scrollWheel.classList.remove("scrolling");
    let v = wheelVelocity * 16;
    function stepMomentum() {
      if (Math.abs(v) < 0.8) return;
      sendCmd({ type: "scroll", sx: 0, sy: v });
      v *= 0.92;
      momentumRAF = requestAnimationFrame(stepMomentum);
    }
    if (Math.abs(v) > 2.5) {
      momentumRAF = requestAnimationFrame(stepMomentum);
    }
  }

  scrollWheel.addEventListener("pointerup", endWheelScroll);
  scrollWheel.addEventListener("pointercancel", endWheelScroll);

  // =========================================================================
  // 6. High-Precision Magic Trackpad Mode (Single-finger Cursor + 2-finger Scroll)
  // =========================================================================
  const tpSurface = document.getElementById("trackpad-surface");
  let tpTouches = new Map();
  let tpMoved = false;
  let tpDownTime = 0;

  tpSurface.addEventListener("touchstart", (e) => {
    e.preventDefault();
    for (const t of e.changedTouches) {
      tpTouches.set(t.identifier, { x: t.clientX, y: t.clientY });
    }
    if (tpTouches.size === 1) {
      tpMoved = false;
      tpDownTime = performance.now();
    }
  }, { passive: false });

  tpSurface.addEventListener("touchmove", (e) => {
    e.preventDefault();
    if (e.touches.length === 1) {
      const t = e.touches[0];
      const prev = tpTouches.get(t.identifier);
      if (prev) {
        const rawDx = t.clientX - prev.x;
        const rawDy = t.clientY - prev.y;
        if (Math.abs(rawDx) > 1.5 || Math.abs(rawDy) > 1.5) tpMoved = true;

        // Pointer acceleration curve for big TV screens
        const speed = Math.hypot(rawDx, rawDy);
        const gain = Math.min(3.4, 1.35 + speed * 0.08);
        sendCmd({ type: "trackpad", dx: rawDx * gain, dy: rawDy * gain });
        prev.x = t.clientX;
        prev.y = t.clientY;
      }
    } else if (e.touches.length >= 2) {
      tpMoved = true;
      const t0 = e.touches[0];
      const prev0 = tpTouches.get(t0.identifier);
      if (prev0) {
        const sx = (t0.clientX - prev0.x) * 2.1;
        const sy = (t0.clientY - prev0.y) * 2.3;
        sendCmd({ type: "scroll", sx, sy });
        for (const t of e.touches) {
          tpTouches.set(t.identifier, { x: t.clientX, y: t.clientY });
        }
      }
    }
  }, { passive: false });

  tpSurface.addEventListener("touchend", (e) => {
    e.preventDefault();
    const wasSingleTap = !tpMoved && tpTouches.size === 1 && (performance.now() - tpDownTime < 240);
    for (const t of e.changedTouches) {
      tpTouches.delete(t.identifier);
    }
    if (wasSingleTap) {
      triggerHaptic(0);
      sendCmd({ type: "trackpad", button: "left" });
    }
  }, { passive: false });

  document.getElementById("tp-left-click")?.addEventListener("click", () => {
    triggerHaptic();
    sendCmd({ type: "trackpad", button: "left" });
  });
  document.getElementById("tp-double-click")?.addEventListener("click", () => {
    triggerHaptic();
    sendCmd({ type: "trackpad", button: "double" });
  });
  document.getElementById("tp-right-click")?.addEventListener("click", () => {
    triggerHaptic();
    sendCmd({ type: "trackpad", button: "right" });
  });
  document.getElementById("tp-browser-back")?.addEventListener("click", () => {
    triggerHaptic();
    sendCmd({ type: "nav", key: "browser_back" });
  });
  document.getElementById("tp-space")?.addEventListener("click", () => {
    triggerHaptic();
    sendCmd({ type: "nav", key: "space" });
  });
  document.getElementById("tp-keyboard")?.addEventListener("click", openSearchSheet);

  // =========================================================================
  // 7. Hardware Keys, Mode Tabs & Modal Sheets
  // =========================================================================
  let lastHomeCmdAt = 0;
  document.querySelectorAll("[data-cmd]").forEach((btn) => {
    const c = btn.dataset.cmd;
    let longTimer = null;
    let longFired = false;
    if (c === "home" || c === "back") {
      btn.addEventListener("pointerdown", () => {
        longFired = false;
        clearTimeout(longTimer);
        longTimer = setTimeout(() => {
          longFired = true;
          triggerHaptic(0);
          if (c === "home") sendCmd({ type: "control_center", action: "toggle" });
          else sendCmd({ type: "home", action: "force_quit" });
        }, 500);
      });
      const cancelLong = () => clearTimeout(longTimer);
      btn.addEventListener("pointerup", cancelLong);
      btn.addEventListener("pointercancel", cancelLong);
      btn.addEventListener("pointerleave", cancelLong);
    }

    btn.addEventListener("click", () => {
      if (longFired) {
        longFired = false;
        return;
      }
      triggerHaptic(0);
      if (c === "home") {
        const now = Date.now();
        if (now - lastHomeCmdAt < 380) {
          lastHomeCmdAt = 0;
          sendCmd({ type: "multitask", action: "toggle" });
        } else {
          lastHomeCmdAt = now;
          sendCmd({ type: "home" });
        }
      } else if (c === "multitask") {
        sendCmd({ type: "multitask", action: "toggle" });
      } else if (c === "kill_active") {
        sendCmd({ type: "home", action: "force_quit" });
      } else if (c === "back") sendCmd({ type: "nav", key: "back" });
      else if (["volume_up", "volume_down", "mute", "play_pause"].includes(c)) {
        sendCmd({ type: "audio", action: c });
      }
    });
  });

  function switchMode(mode, silent = false) {
    if (!silent) triggerHaptic(0);
    if (mode !== "gamepad") {
      window.CoraGameController?.onExitGamepadView?.();
    }
    document.querySelectorAll(".mode-tab").forEach((t) => {
      t.classList.toggle("active", t.dataset.mode === mode);
    });
    document.querySelector(".remote-shell")?.classList.toggle("is-gamepad", mode === "gamepad");
    document.getElementById("view-remote").classList.toggle("active", mode === "remote");
    document.getElementById("view-ai")?.classList.toggle("active", mode === "ai");
    document.getElementById("view-gamepad")?.classList.toggle("active", mode === "gamepad");
    document.getElementById("view-trackpad").classList.toggle("active", mode === "trackpad");
    document.getElementById("view-apps").classList.toggle("active", mode === "apps");
    if (mode === "ai") loadAIRemotePanel();
  }

  // =========================================================================
  // 8. Wireless Customizable Gamepad Controller (Swipe Look + Local Profiles)
  // =========================================================================
  window.CoraGameController?.init({
    sendCmd,
    triggerHaptic,
    getPlayerIndex: () => myPlayerIndex
  });

  document.querySelectorAll(".mode-tab").forEach((tab) => {
    tab.addEventListener("click", () => switchMode(tab.dataset.mode));
  });

  // Search & Text Sheet
  const searchSheet = document.getElementById("search-sheet");
  const searchInput = document.getElementById("search-input");
  const searchSheetTitle = document.getElementById("search-sheet-title");
  const btnSearchSubmit = document.getElementById("btn-search-submit");
  const btnTypeMac = document.getElementById("btn-type-mac");
  const btnOpenUrl = document.getElementById("btn-open-url");

  function setSearchSheetLinkedUI(linked, textInput) {
    if (linked && textInput) {
      if (searchSheetTitle) searchSheetTitle.textContent = `📺 正在为电视输入：${textInput.label || "文本框"}`;
      if (btnSearchSubmit) btnSearchSubmit.textContent = "✓ 确认输入到电视";
      if (btnTypeMac) btnTypeMac.textContent = "⌫ 清空内容";
      if (btnOpenUrl) btnOpenUrl.classList.add("hidden");
      searchInput.type = textInput.secure ? "password" : "text";
      searchInput.placeholder = textInput.placeholder || textInput.label || "输入内容实时同步到电视…";
    } else {
      if (searchSheetTitle) searchSheetTitle.textContent = rt("search.title", "副屏搜片与文字输入");
      if (btnSearchSubmit) btnSearchSubmit.textContent = "🔍 大屏搜索";
      if (btnTypeMac) btnTypeMac.textContent = "⌨️ 直接输入到光标处";
      if (btnOpenUrl) btnOpenUrl.classList.remove("hidden");
      searchInput.type = "text";
      searchInput.placeholder = "输入片名 / UP主 / 关键词或网址…";
    }
  }

  function openSearchSheet() {
    triggerHaptic(0);
    if (!activeLinkedSessionId) {
      setSearchSheetLinkedUI(false, null);
    }
    searchSheet.classList.remove("hidden");
    setTimeout(() => searchInput.focus(), 80);
  }

  document.getElementById("btn-open-search")?.addEventListener("click", openSearchSheet);

  let activeLinkedSessionId = "";
  let isComposingInput = false;

  function closeSearchSheetAndNotify() {
    if (activeLinkedSessionId) {
      const sid = activeLinkedSessionId;
      activeLinkedSessionId = "";
      setSearchSheetLinkedUI(false, null);
      sendCmd({ type: "text_input", action: "dismiss", target: sid });
    }
    searchSheet.classList.add("hidden");
    searchInput.blur();
  }

  function syncLinkedTextInput(textInput) {
    if (!textInput || !textInput.active) {
      if (activeLinkedSessionId) {
        activeLinkedSessionId = "";
        setSearchSheetLinkedUI(false, null);
        searchSheet.classList.add("hidden");
        searchInput.blur();
      }
      return;
    }
    if (textInput.sessionId !== activeLinkedSessionId) {
      activeLinkedSessionId = textInput.sessionId;
      setSearchSheetLinkedUI(true, textInput);
      searchInput.value = textInput.value || "";
      searchSheet.classList.remove("hidden");
      setTimeout(() => searchInput.focus(), 60);
    } else if (
      typeof textInput.value === "string" &&
      document.activeElement !== searchInput &&
      searchInput.value !== textInput.value
    ) {
      searchInput.value = textInput.value;
    }
  }

  searchInput.addEventListener("compositionstart", () => {
    isComposingInput = true;
  });

  searchInput.addEventListener("compositionend", () => {
    isComposingInput = false;
    if (activeLinkedSessionId) {
      sendCmd({ type: "text_input", action: "update", target: activeLinkedSessionId, text: searchInput.value });
    }
  });

  searchInput.addEventListener("input", (e) => {
    if (e.isComposing || isComposingInput) return;
    if (activeLinkedSessionId) {
      sendCmd({ type: "text_input", action: "update", target: activeLinkedSessionId, text: searchInput.value });
    }
  });

  document.getElementById("search-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    if (activeLinkedSessionId) {
      triggerHaptic();
      sendCmd({ type: "text_input", action: "submit", target: activeLinkedSessionId, text: searchInput.value });
      activeLinkedSessionId = "";
      setSearchSheetLinkedUI(false, null);
      searchSheet.classList.add("hidden");
      searchInput.blur();
      return;
    }
    const val = searchInput.value.trim();
    if (!val) return;
    triggerHaptic();
    sendCmd({ type: "search", text: val });
    searchSheet.classList.add("hidden");
    searchInput.blur();
  });

  document.getElementById("btn-type-mac")?.addEventListener("click", () => {
    if (activeLinkedSessionId) {
      triggerHaptic(0);
      searchInput.value = "";
      sendCmd({ type: "text_input", action: "update", target: activeLinkedSessionId, text: "" });
      searchInput.focus();
      return;
    }
    const val = searchInput.value;
    if (!val) return;
    triggerHaptic();
    sendCmd({ type: "type_text", text: val });
    searchInput.value = "";
    searchSheet.classList.add("hidden");
  });

  document.getElementById("btn-open-url")?.addEventListener("click", () => {
    const val = searchInput.value.trim();
    if (!val) return;
    triggerHaptic();
    sendCmd({ type: "open_channel", url: val });
    searchSheet.classList.add("hidden");
  });

  // Power Sheet
  const powerSheet = document.getElementById("power-sheet");
  document.getElementById("btn-open-power")?.addEventListener("click", () => {
    triggerHaptic(0);
    powerSheet.classList.remove("hidden");
  });

  document.getElementById("btn-unlock-banner")?.addEventListener("click", () => {
    triggerHaptic(0);
    sendCmd({ type: "power", action: "unlock" });
  });

  document.querySelectorAll("[data-power]").forEach((btn) => {
    btn.addEventListener("click", () => {
      triggerHaptic(0);
      sendCmd({ type: "power", action: btn.dataset.power });
      powerSheet.classList.add("hidden");
    });
  });

  document.querySelectorAll("[data-syspower]").forEach((btn) => {
    btn.addEventListener("click", () => {
      triggerHaptic(0);
      apiFetch("/api/system/power", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: btn.dataset.syspower })
      }).catch(() => {});
      powerSheet.classList.add("hidden");
    });
  });

  // =========================================================================
  // 8.5 TV Discovery & Switch Sheet
  // =========================================================================
  const deviceSheet = document.getElementById("device-sheet");
  const discoveredListEl = document.getElementById("discovered-tv-list");
  const scanProgressWrap = document.getElementById("scan-progress-wrap");
  const scanProgressBar = document.getElementById("scan-progress-bar");
  const scanStatusText = document.getElementById("scan-status-text");

  function updateDeviceCardUI() {
    const nameEl = document.getElementById("device-current-name");
    const metaEl = document.getElementById("device-current-meta");
    if (!nameEl || !metaEl) return;
    const host = lastPingInfo?.hostName || registry.hostName || "CoraOS";
    const mdns = lastPingInfo?.mdnsURL || `http://coraos.local:${registry.port || DEFAULT_PORT}`;
    const rttText = lastPingRtt ? ` · ${lastPingRtt}ms` : "";
    nameEl.textContent = `${host}${ws?.readyState === WebSocket.OPEN ? "（已连接）" : "（离线）"}${rttText}`;
    metaEl.textContent = `当前：${activeOrigin} ｜ 固定域名：${mdns}`;
  }

  function renderDiscoveredTVs(list) {
    if (!discoveredListEl) return;
    if (!list.length) {
      discoveredListEl.innerHTML = `<div class="device-current-card"><small>未扫描到局域网内的 CoraOS 电视，请确认手机与电视在同一 Wi-Fi 或输入末尾 IP 直连。</small></div>`;
      return;
    }
    discoveredListEl.innerHTML = list
      .map(
        (item) => `
        <button type="button" class="power-item" data-tvorigin="${escapeHTML(item.origin)}">
          <span class="p-icon">📺</span>
          <div class="p-text">
            <strong>${escapeHTML(item.data.hostName || "CoraOS")} (${item.rtt}ms)</strong>
            <small>${escapeHTML(item.origin)} · ${escapeHTML(item.data.mdnsURL || "")}</small>
          </div>
        </button>
      `
      )
      .join("");
    discoveredListEl.querySelectorAll("[data-tvorigin]").forEach((btn) => {
      btn.addEventListener("click", () => {
        triggerHaptic(0);
        const picked = list.find((x) => x.origin === btn.dataset.tvorigin);
        if (picked) switchToFoundTV(picked);
        deviceSheet?.classList.add("hidden");
      });
    });
  }

  document.getElementById("conn-pill")?.addEventListener("click", () => {
    triggerHaptic(0);
    updateDeviceCardUI();
    deviceSheet?.classList.remove("hidden");
  });

  document.getElementById("btn-radar-scan")?.addEventListener("click", async () => {
    triggerHaptic(0);
    scanProgressWrap?.classList.remove("hidden");
    const found = await discoverAndSwitchTV({
      manual: true,
      onProgress: (pct, text) => {
        if (scanProgressBar) scanProgressBar.style.width = `${pct}%`;
        if (scanStatusText) scanStatusText.textContent = text;
      }
    });
    renderDiscoveredTVs(found);
  });

  document.getElementById("manual-ip-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const inp = document.getElementById("manual-ip-input");
    let raw = (inp?.value || "").trim();
    if (!raw) return;
    triggerHaptic(0);

    const port = String(registry.port || DEFAULT_PORT);
    if (/^\.?\d{1,3}$/.test(raw)) {
      const oct = raw.replace(/^\./, "");
      const refHost = isIPv4Host(location.hostname)
        ? location.hostname
        : (registry.knownIPs || []).find(isIPv4Host) || "192.168.1.1";
      const prefix = refHost.split(".").slice(0, 3).join(".");
      raw = `${prefix}.${oct}`;
    }
    const normalized = raw.startsWith("http://") || raw.startsWith("https://")
      ? raw.replace(/\/+$/, "")
      : `http://${raw.includes(":") ? raw : `${raw}:${port}`}`;

    if (scanStatusText && scanProgressWrap) {
      scanProgressWrap.classList.remove("hidden");
      scanStatusText.textContent = `正在连接 ${normalized}…`;
    }
    const hit = await probeOrigin(normalized, 1500);
    if (hit) {
      switchToFoundTV(hit);
      if (inp) inp.value = "";
      deviceSheet?.classList.add("hidden");
    } else if (scanStatusText) {
      scanStatusText.textContent = `无法连通 ${normalized}，请确认电视端已启动且同处局域网`;
    }
  });

  // =========================================================================
  // 9. Cora AI Remote Chat & Key Configuration
  // =========================================================================
  let aiMessages = [];
  let aiRunning = false;

  function renderAIMessages() {
    const feed = document.getElementById("ai-chat-feed");
    if (!feed) return;
    if (!aiMessages.length && !aiRunning) {
      feed.innerHTML = `<div class="ai-empty-tip">直接在手机上输入或语音转文字，让 Cora 操作电视应用、找片、控播或执行 CLI 命令。</div>`;
      return;
    }
    const html = aiMessages
      .map((m) => {
        const toolsHtml =
          m.tools && m.tools.length
            ? `<div class="ai-msg-tools">${m.tools.map((t) => `<span>⚙ ${escapeHTML(t.name)}</span>`).join("")}</div>`
            : "";
        return `<div class="ai-bubble is-${m.role}">${toolsHtml}<div>${escapeHTML(m.content)}</div></div>`;
      })
      .join("");
    const thinkingHtml = aiRunning ? `<div class="ai-bubble is-assistant is-thinking">Cora 正在思考并操控系统…</div>` : "";
    feed.innerHTML = html + thinkingHtml;
    feed.scrollTop = feed.scrollHeight;
  }

  function handleAIStreamEvent(ev) {
    if (ev.type === "thinking") {
      aiRunning = true;
      renderAIMessages();
    } else if ((ev.type === "assistant_message" || ev.type === "error") && ev.message) {
      if (!aiMessages.some((m) => m.id === ev.message.id)) {
        aiMessages.push(ev.message);
      }
    } else if (ev.type === "done") {
      aiRunning = false;
      renderAIMessages();
    }
  }

  async function loadAIRemotePanel() {
    try {
      const [cfg, hist] = await Promise.all([
        apiFetch("/api/ai/config").then((r) => r.json()),
        apiFetch("/api/ai/history").then((r) => r.json())
      ]);
      const statusEl = document.getElementById("ai-remote-status");
      if (statusEl) {
        statusEl.textContent = cfg.hasApiKey ? `${cfg.model} · 已配置 (${cfg.maskedApiKey})` : "尚未配置 API Key";
      }
      const pEl = document.getElementById("ai-cfg-provider");
      const bEl = document.getElementById("ai-cfg-baseurl");
      const mEl = document.getElementById("ai-cfg-model");
      const cEl = document.getElementById("ai-cfg-cli");
      if (pEl && cfg.provider) pEl.value = cfg.provider;
      if (bEl && cfg.baseURL) bEl.value = cfg.baseURL;
      if (mEl && cfg.model) mEl.value = cfg.model;
      if (cEl) cEl.checked = cfg.enableHostCli !== false;
      aiMessages = Array.isArray(hist.messages) ? hist.messages : [];
      aiRunning = !!hist.running;
      renderAIMessages();
    } catch (_) {}
  }

  document.getElementById("btn-ai-toggle-hud")?.addEventListener("click", () => {
    triggerHaptic();
    sendCmd({ type: "ai", action: "toggle" });
  });

  async function refreshWatchAlongChip() {
    const btn = document.getElementById("btn-ai-watch-along");
    if (!btn) return;
    try {
      const cfg = await apiFetch("/api/ai/companion/config").then((r) => r.json());
      btn.classList.toggle("is-active", !!cfg.watchAlong);
      btn.textContent = cfg.watchAlong ? "🍿 陪看中" : "🍿 陪看";
    } catch (_) {}
  }
  void refreshWatchAlongChip();

  document.getElementById("btn-ai-watch-along")?.addEventListener("click", async () => {
    triggerHaptic();
    try {
      const cfg = await apiFetch("/api/ai/companion/config").then((r) => r.json());
      await apiFetch("/api/ai/companion/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ watchAlong: !cfg.watchAlong })
      });
      void refreshWatchAlongChip();
    } catch (_) {}
  });

  document.getElementById("btn-ai-toggle-key")?.addEventListener("click", () => {
    triggerHaptic();
    document.getElementById("ai-key-drawer")?.classList.toggle("hidden");
  });

  document.getElementById("btn-ai-save-cfg")?.addEventListener("click", async () => {
    triggerHaptic();
    const provider = document.getElementById("ai-cfg-provider")?.value || "openai";
    const baseURL = document.getElementById("ai-cfg-baseurl")?.value?.trim() || "";
    const model = document.getElementById("ai-cfg-model")?.value?.trim() || "";
    const apiKey = document.getElementById("ai-cfg-apikey")?.value?.trim() || "";
    const enableHostCli = !!document.getElementById("ai-cfg-cli")?.checked;
    const body = { provider, baseURL, model, enableHostCli };
    if (apiKey) body.apiKey = apiKey;
    const res = await apiFetch("/api/ai/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }).then((r) => r.json());
    if (res.ok) {
      document.getElementById("ai-cfg-apikey").value = "";
      document.getElementById("ai-key-drawer")?.classList.add("hidden");
      void loadAIRemotePanel();
    }
  });

  document.getElementById("btn-ai-test-cfg")?.addEventListener("click", async () => {
    triggerHaptic();
    const statusEl = document.getElementById("ai-remote-status");
    if (statusEl) statusEl.textContent = "正在测试连接…";
    const res = await apiFetch("/api/ai/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: document.getElementById("ai-cfg-provider")?.value || "openai",
        baseURL: document.getElementById("ai-cfg-baseurl")?.value?.trim() || "",
        model: document.getElementById("ai-cfg-model")?.value?.trim() || "",
        apiKey: document.getElementById("ai-cfg-apikey")?.value?.trim() || undefined
      })
    }).then((r) => r.json());
    if (statusEl) statusEl.textContent = res.ok ? `连通成功：${res.reply || "OK"}` : `失败：${res.error || ""}`;
  });

  async function sendAIChatFromRemote(text) {
    const clean = text.trim();
    if (!clean || aiRunning) return;
    aiMessages.push({ id: `ru_${Date.now()}`, role: "user", content: clean, ts: Date.now() });
    aiRunning = true;
    renderAIMessages();
    try {
      const res = await apiFetch("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: clean })
      }).then((r) => r.json());
      if (res.message && !aiMessages.some((m) => m.id === res.message.id)) {
        aiMessages.push(res.message);
      } else if (!res.ok && res.error) {
        aiMessages.push({ id: `re_${Date.now()}`, role: "assistant", content: res.error, ts: Date.now() });
      }
    } catch (_) {
      aiMessages.push({ id: `re_${Date.now()}`, role: "assistant", content: "网络请求失败", ts: Date.now() });
    } finally {
      aiRunning = false;
      renderAIMessages();
    }
  }

  document.getElementById("ai-chat-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const inp = document.getElementById("ai-chat-input");
    if (!inp) return;
    const val = inp.value;
    inp.value = "";
    void sendAIChatFromRemote(val);
  });

  document.querySelectorAll("[data-aiprompt]").forEach((btn) => {
    btn.addEventListener("click", () => {
      triggerHaptic();
      void sendAIChatFromRemote(btn.dataset.aiprompt || "");
    });
  });

  // ==================== 语音输入（对 Cora 说） ====================
  // 引擎优先级：
  //  1) Web Speech API（iOS Safari 14.5+ / Chrome）：按住说话，实时识别
  //  2) 键盘听写兜底：局域网 HTTP 下 iOS 不开放网页麦克风时，弹出输入框调用 iOS 键盘 🎤 听写
  // 识别过程中的文字实时同步到电视（边缘光 + 底部字幕），说完由手机提交给 Cora。
  const Voice = (() => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    let webSpeechBlocked = !SR;
    let rec = null;
    let listening = false;
    let finalText = "";
    let interimText = "";
    let cancelled = false;
    let pressStartY = 0;
    let pressStartTs = 0;
    let holdMode = false;
    let sourceInput = null;
    let lastPartialSent = 0;

    const overlay = document.getElementById("voice-overlay");
    const transcriptEl = document.getElementById("voice-transcript");
    const hintEl = document.getElementById("voice-hint");
    const dictSheet = document.getElementById("dictation-sheet");
    const dictInput = document.getElementById("dictation-input");

    function syncToTV(stage, text) {
      const now = Date.now();
      if (stage === "partial" && now - lastPartialSent < 120) return;
      lastPartialSent = now;
      sendCmd({ type: "ai", action: "voice", stringValue: stage, text: text || "" });
    }

    function showOverlay(text, hint) {
      overlay?.classList.remove("hidden");
      if (transcriptEl) transcriptEl.textContent = text || "正在聆听…";
      if (hintEl && hint) hintEl.textContent = hint;
    }

    function hideOverlay() {
      overlay?.classList.add("hidden");
      overlay?.classList.remove("is-cancel");
    }

    function currentText() {
      return (finalText + interimText).trim();
    }

    function submit(text) {
      const clean = (text || "").trim();
      if (!clean) {
        syncToTV("cancel", "");
        return;
      }
      syncToTV("end", clean);
      if (sourceInput) sourceInput.value = "";
      void sendAIChatFromRemote(clean);
      triggerHaptic(0);
    }

    // ---------- 引擎 1：Web Speech API ----------
    function startWebSpeech() {
      try {
        rec = new SR();
      } catch (_) {
        webSpeechBlocked = true;
        return false;
      }
      rec.lang = "zh-CN";
      rec.interimResults = true;
      rec.continuous = holdMode;
      rec.maxAlternatives = 1;
      finalText = "";
      interimText = "";
      cancelled = false;

      rec.onresult = (e) => {
        let interim = "";
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const r = e.results[i];
          if (r.isFinal) finalText += r[0].transcript;
          else interim += r[0].transcript;
        }
        interimText = interim;
        const t = currentText();
        if (transcriptEl) transcriptEl.textContent = t || "正在聆听…";
        if (sourceInput) sourceInput.value = t;
        syncToTV("partial", t);
      };
      rec.onerror = (e) => {
        if (e.error === "not-allowed" || e.error === "service-not-allowed" || e.error === "audio-capture") {
          webSpeechBlocked = true;
          cancelled = true;
          listening = false;
          hideOverlay();
          openDictation();
        }
      };
      rec.onend = () => {
        const wasListening = listening;
        listening = false;
        setButtonsListening(false);
        hideOverlay();
        rec = null;
        if (!wasListening && cancelled) return;
        if (cancelled) {
          syncToTV("cancel", "");
          return;
        }
        submit(currentText());
      };
      try {
        rec.start();
      } catch (_) {
        webSpeechBlocked = true;
        rec = null;
        return false;
      }
      listening = true;
      setButtonsListening(true);
      showOverlay("", holdMode ? "松开发送 · 上滑取消" : "说完自动发送 · 再点一次结束");
      syncToTV("start", "");
      triggerHaptic(0);
      return true;
    }

    function stopWebSpeech(cancel) {
      if (!rec) return;
      cancelled = !!cancel;
      try {
        rec.stop();
      } catch (_) {}
    }

    // ---------- 引擎 2：键盘听写 ----------
    function openDictation() {
      if (!dictSheet || !dictInput) return;
      dictInput.value = sourceInput?.value || "";
      dictSheet.classList.remove("hidden");
      // 必须在用户手势同步栈内 focus，iOS 才会弹出键盘
      dictInput.focus();
      syncToTV("start", dictInput.value);
    }

    function closeDictation(cancel) {
      dictSheet?.classList.add("hidden");
      dictInput?.blur();
      if (cancel) syncToTV("cancel", "");
    }

    dictInput?.addEventListener("input", () => {
      syncToTV("partial", dictInput.value);
    });
    document.getElementById("dictation-cancel")?.addEventListener("click", () => closeDictation(true));
    document.getElementById("dictation-form")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const text = dictInput?.value || "";
      closeDictation(false);
      if (dictInput) dictInput.value = "";
      submit(text);
    });
    dictInput?.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        document.getElementById("dictation-form")?.requestSubmit();
      }
    });

    function setButtonsListening(on) {
      document.querySelectorAll("#btn-voice-remote, #btn-voice-ai").forEach((b) => b.classList.toggle("is-listening", on));
      const label = document.getElementById("voice-btn-label");
      if (label) label.textContent = on ? "正在聆听…" : webSpeechBlocked ? "点按说话 · Cora" : "按住说话 · Cora";
    }

    // ---------- 按钮手势：按住说话 / 点按说话 ----------
    function bind(btn, input) {
      if (!btn) return;
      btn.addEventListener("contextmenu", (e) => e.preventDefault());
      btn.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        sourceInput = input || null;
        if (listening) {
          stopWebSpeech(false);
          return;
        }
        if (webSpeechBlocked) {
          openDictation();
          return;
        }
        pressStartY = e.clientY;
        pressStartTs = Date.now();
        holdMode = true;
        try {
          btn.setPointerCapture(e.pointerId);
        } catch (_) {}
        if (!startWebSpeech()) openDictation();
      });
      btn.addEventListener("pointermove", (e) => {
        if (!listening || !holdMode) return;
        const up = pressStartY - e.clientY > 70;
        overlay?.classList.toggle("is-cancel", up);
        if (hintEl) hintEl.textContent = up ? "松开取消" : "松开发送 · 上滑取消";
      });
      const release = (e) => {
        if (!listening || !holdMode) return;
        const heldMs = Date.now() - pressStartTs;
        const cancel = pressStartY - e.clientY > 70;
        if (heldMs < 350 && !cancel) {
          // 轻点：切换为“说完自动结束”模式
          holdMode = false;
          if (hintEl) hintEl.textContent = "说完自动发送 · 再点一次结束";
          return;
        }
        stopWebSpeech(cancel);
      };
      btn.addEventListener("pointerup", release);
      btn.addEventListener("pointercancel", (e) => {
        if (listening) stopWebSpeech(true);
        release(e);
      });
    }

    bind(document.getElementById("btn-voice-remote"), null);
    bind(document.getElementById("btn-voice-ai"), document.getElementById("ai-chat-input"));
    overlay?.addEventListener("click", () => {
      if (listening && !holdMode) stopWebSpeech(false);
    });
    setButtonsListening(false);

    return { isWebSpeechAvailable: () => !webSpeechBlocked };
  })();
  window.CoraVoice = Voice;

  // Quality Sheet
  function openQualitySheet() {
    triggerHaptic(0);
    const qSheet = document.getElementById("quality-sheet");
    const listEl = document.getElementById("quality-options-list");
    const qualities = serverState.player?.qualities?.length
      ? serverState.player.qualities
      : ["4K 超清", "1080P 60帧", "1080P 高清", "720P 高清"];

    listEl.innerHTML = qualities
      .map(
        (q) => `
        <button class="power-item" data-qval="${escapeHTML(q)}">
          <span class="p-icon">🎞️</span>
          <div class="p-text"><strong>${escapeHTML(q)}</strong></div>
        </button>
      `
      )
      .join("");

    listEl.querySelectorAll("[data-qval]").forEach((btn) => {
      btn.addEventListener("click", () => {
        triggerHaptic();
        sendCmd({ type: "media", action: "quality", stringValue: btn.dataset.qval });
        qSheet.classList.add("hidden");
      });
    });

    qSheet.classList.remove("hidden");
  }

  // Close sheet backdrops
  document.querySelectorAll("[data-close]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.dataset.close === "search-sheet") {
        closeSearchSheetAndNotify();
        return;
      }
      document.getElementById(btn.dataset.close)?.classList.add("hidden");
    });
  });
  document.querySelectorAll(".sheet-backdrop").forEach((bd) => {
    bd.addEventListener("click", (e) => {
      if (e.target !== bd) return;
      if (bd.id === "search-sheet") {
        closeSearchSheetAndNotify();
        return;
      }
      bd.classList.add("hidden");
    });
  });

  // OOBE Wi-Fi & LLM Key Companion Onboarding
  async function scanOobeWifi() {
    const listEl = document.getElementById("oobe-wifi-list");
    const statusEl = document.getElementById("oobe-wifi-status");
    if (statusEl) statusEl.textContent = "正在扫描周围 Wi-Fi…";
    try {
      const res = await apiFetch("/api/system/wifi/scan", { method: "POST" }).then((r) => r.json());
      const nets = Array.isArray(res?.networks) ? res.networks : [];
      if (listEl) {
        listEl.innerHTML = nets
          .slice(0, 8)
          .map(
            (n) =>
              `<button type="button" class="chip-btn oobe-wifi-chip" data-ssid="${escapeHTML(n.ssid)}">${escapeHTML(n.ssid)} (${Number(n.signal || 0)}%)</button>`
          )
          .join("");
        listEl.querySelectorAll("[data-ssid]").forEach((chip) => {
          chip.addEventListener("click", () => {
            const inp = document.getElementById("oobe-wifi-ssid");
            if (inp) inp.value = chip.dataset.ssid || "";
          });
        });
      }
      if (statusEl) {
        statusEl.textContent = res?.connectedSsid ? `当前已连接: ${res.connectedSsid}` : `发现 ${nets.length} 个 Wi-Fi`;
      }
    } catch (_) {
      if (statusEl) statusEl.textContent = "Wi-Fi 扫描不可用";
    }
  }

  async function openOobeSetupSheet() {
    document.getElementById("device-sheet")?.classList.add("hidden");
    document.getElementById("oobe-setup-sheet")?.classList.remove("hidden");
    try {
      const cfg = await apiFetch("/api/ai/config").then((r) => r.json());
      if (cfg) {
        const prov = document.getElementById("oobe-ai-provider");
        const base = document.getElementById("oobe-ai-baseurl");
        const model = document.getElementById("oobe-ai-model");
        if (prov && cfg.provider) prov.value = cfg.provider;
        if (base && cfg.baseURL) base.value = cfg.baseURL;
        if (model && cfg.model) model.value = cfg.model;
      }
    } catch (_) {}
    void scanOobeWifi();
  }

  document.getElementById("btn-open-oobe-setup")?.addEventListener("click", () => {
    triggerHaptic();
    void openOobeSetupSheet();
  });

  document.getElementById("btn-oobe-wifi-scan")?.addEventListener("click", () => {
    triggerHaptic();
    void scanOobeWifi();
  });

  document.getElementById("oobe-wifi-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    triggerHaptic();
    const ssid = document.getElementById("oobe-wifi-ssid")?.value?.trim() || "";
    const password = document.getElementById("oobe-wifi-pass")?.value || "";
    const statusEl = document.getElementById("oobe-wifi-status");
    if (!ssid) return;
    if (statusEl) statusEl.textContent = `正在连接 ${ssid}…`;
    try {
      const res = await apiFetch("/api/system/wifi/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ssid, password })
      }).then((r) => r.json());
      if (statusEl) {
        statusEl.textContent = res.ok ? `已连接到 ${ssid}` : `连接失败: ${res.error || "请检查密码"}`;
      }
    } catch (_) {
      if (statusEl) statusEl.textContent = "配网请求失败";
    }
  });

  document.getElementById("btn-oobe-ai-save")?.addEventListener("click", async () => {
    triggerHaptic();
    const provider = document.getElementById("oobe-ai-provider")?.value || "openai";
    const baseURL = document.getElementById("oobe-ai-baseurl")?.value?.trim() || "";
    const model = document.getElementById("oobe-ai-model")?.value?.trim() || "";
    const apiKey = document.getElementById("oobe-ai-apikey")?.value?.trim() || "";
    const statusEl = document.getElementById("oobe-ai-status");
    const body = { provider, baseURL, model };
    if (apiKey) body.apiKey = apiKey;
    try {
      const res = await apiFetch("/api/ai/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      }).then((r) => r.json());
      if (statusEl) {
        statusEl.textContent = res.ok ? "AI 密钥已同步至电视" : "保存失败";
      }
      if (res.ok && document.getElementById("oobe-ai-apikey")) {
        document.getElementById("oobe-ai-apikey").value = "";
      }
    } catch (_) {
      if (statusEl) statusEl.textContent = "同步请求失败";
    }
  });

  document.getElementById("btn-oobe-ai-test")?.addEventListener("click", async () => {
    triggerHaptic();
    const statusEl = document.getElementById("oobe-ai-status");
    if (statusEl) statusEl.textContent = "正在测试连通…";
    try {
      const res = await apiFetch("/api/ai/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: document.getElementById("oobe-ai-provider")?.value || "openai",
          baseURL: document.getElementById("oobe-ai-baseurl")?.value?.trim() || "",
          model: document.getElementById("oobe-ai-model")?.value?.trim() || "",
          apiKey: document.getElementById("oobe-ai-apikey")?.value?.trim() || undefined
        })
      }).then((r) => r.json());
      if (statusEl) statusEl.textContent = res.ok ? `连通成功：${res.reply || "OK"}` : `失败：${res.error || ""}`;
    } catch (_) {
      if (statusEl) statusEl.textContent = "测试请求失败";
    }
  });

  if (new URLSearchParams(window.location.search).get("oobe") === "1") {
    void openOobeSetupSheet();
  }

  function escapeHTML(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
})();
