(function () {
  const STORAGE_KEY = "coraos.ios.customGameProfiles.v1";

  const ACTION_CATALOG = [
    { group: "鼠标动作", target: "mouse:left", title: "鼠标左键 (射击/点击)" },
    { group: "鼠标动作", target: "mouse:right", title: "鼠标右键 (开镜/瞄准)" },
    { group: "鼠标动作", target: "mouse:middle", title: "鼠标中键" },

    { group: "射击与常用键", target: "key:Space", title: "空格 Space (跳跃)" },
    { group: "射击与常用键", target: "key:Enter", title: "回车 Enter (开始/确认)" },
    { group: "射击与常用键", target: "key:ShiftLeft", title: "左 Shift (冲刺)" },
    { group: "射击与常用键", target: "key:ControlLeft", title: "左 Ctrl (蹲伏)" },
    { group: "射击与常用键", target: "key:Escape", title: "Esc (暂停/菜单)" },
    { group: "射击与常用键", target: "key:Tab", title: "Tab (计分板/背包)" },
    { group: "射击与常用键", target: "key:KeyR", title: "键盘 R (换弹)" },
    { group: "射击与常用键", target: "key:KeyF", title: "键盘 F (近战/互动)" },
    { group: "射击与常用键", target: "key:KeyE", title: "键盘 E (交互/拾取)" },
    { group: "射击与常用键", target: "key:KeyQ", title: "键盘 Q (切枪/技能)" },
    { group: "射击与常用键", target: "key:KeyC", title: "键盘 C (下蹲)" },
    { group: "射击与常用键", target: "key:KeyV", title: "键盘 V (近战)" },
    { group: "射击与常用键", target: "key:KeyG", title: "键盘 G (投掷物)" },
    { group: "射击与常用键", target: "key:KeyZ", title: "键盘 Z (趴下/动作)" },
    { group: "射击与常用键", target: "key:KeyX", title: "键盘 X (功能键)" },

    { group: "移动与方向键", target: "key:KeyW", title: "键盘 W" },
    { group: "移动与方向键", target: "key:KeyA", title: "键盘 A" },
    { group: "移动与方向键", target: "key:KeyS", title: "键盘 S" },
    { group: "移动与方向键", target: "key:KeyD", title: "键盘 D" },
    { group: "移动与方向键", target: "key:ArrowUp", title: "方向键 ↑" },
    { group: "移动与方向键", target: "key:ArrowDown", title: "方向键 ↓" },
    { group: "移动与方向键", target: "key:ArrowLeft", title: "方向键 ←" },
    { group: "移动与方向键", target: "key:ArrowRight", title: "方向键 →" },

    { group: "数字键 1-6", target: "key:Digit1", title: "数字 1" },
    { group: "数字键 1-6", target: "key:Digit2", title: "数字 2" },
    { group: "数字键 1-6", target: "key:Digit3", title: "数字 3" },
    { group: "数字键 1-6", target: "key:Digit4", title: "数字 4" },
    { group: "数字键 1-6", target: "key:Digit5", title: "数字 5" },
    { group: "数字键 1-6", target: "key:Digit6", title: "数字 6" },

    { group: "W3C 标准手柄", target: "pad:r2", title: "手柄 R2 (右扳机/射击)" },
    { group: "W3C 标准手柄", target: "pad:l2", title: "手柄 L2 (左扳机/瞄准)" },
    { group: "W3C 标准手柄", target: "pad:r1", title: "手柄 R1" },
    { group: "W3C 标准手柄", target: "pad:l1", title: "手柄 L1" },
    { group: "W3C 标准手柄", target: "pad:a", title: "手柄 A" },
    { group: "W3C 标准手柄", target: "pad:b", title: "手柄 B" },
    { group: "W3C 标准手柄", target: "pad:x", title: "手柄 X" },
    { group: "W3C 标准手柄", target: "pad:y", title: "手柄 Y" },
    { group: "W3C 标准手柄", target: "pad:l3", title: "手柄 L3 (冲刺)" },
    { group: "W3C 标准手柄", target: "pad:r3", title: "手柄 R3" },
    { group: "W3C 标准手柄", target: "pad:start", title: "手柄 START" },
    { group: "W3C 标准手柄", target: "pad:select", title: "手柄 SELECT" }
  ];

  const PRESETS = [
    { id: "fpsKeyMouse", title: "FPS 射击滑屏 (键鼠通用)" },
    { id: "fpsGamepad", title: "FPS 射击滑屏 (原生手柄)" },
    { id: "arcadeClassic", title: "经典街机手柄" }
  ];

  function shortTargetLabel(target) {
    if (target === "mouse:left") return "左键";
    if (target === "mouse:right") return "右键";
    if (target === "mouse:middle") return "中键";
    if (target.startsWith("pad:")) return target.slice(4).toUpperCase();
    if (target.startsWith("key:Key")) return target.slice(7);
    if (target.startsWith("key:Digit")) return target.slice(9);
    if (target.startsWith("key:")) return target.slice(4);
    return target;
  }

  function buildPreset(templateId, gameId, gameTitle) {
    const now = Date.now() / 1000;
    if (templateId === "fpsKeyMouse") {
      return {
        gameId,
        gameTitle,
        templateId,
        stickX: 0.16,
        stickY: 0.66,
        stickSize: 132,
        moveMode: "wasd",
        lookMode: "mouse",
        lookSensitivity: 1.15,
        invertY: false,
        gyroMode: "adsOrFire",
        gyroSensitivity: 1.25,
        gyroInvertX: false,
        gyroInvertY: false,
        updatedAt: now,
        buttons: [
          { id: "left-fire", label: "左开火", target: "mouse:left", xRatio: 0.10, yRatio: 0.24, diameter: 58, opacity: 0.9, colorHex: "#EF4444", triggerBehavior: "hold", allowSwipeAim: false },
          { id: "sprint", label: "冲刺", target: "key:ShiftLeft", xRatio: 0.16, yRatio: 0.39, diameter: 48, opacity: 0.85, colorHex: "#64748B", triggerBehavior: "hold", allowSwipeAim: false },
          { id: "start-key", label: "开始", target: "key:Enter", xRatio: 0.30, yRatio: 0.16, diameter: 44, opacity: 0.8, colorHex: "#22C55E", triggerBehavior: "hold", allowSwipeAim: false },
          { id: "pause-key", label: "Esc", target: "key:Escape", xRatio: 0.38, yRatio: 0.16, diameter: 44, opacity: 0.8, colorHex: "#475569", triggerBehavior: "hold", allowSwipeAim: false },

          { id: "right-fire", label: "开火", target: "mouse:left", xRatio: 0.79, yRatio: 0.63, diameter: 78, opacity: 0.94, colorHex: "#EF4444", triggerBehavior: "hold", allowSwipeAim: true },
          { id: "ads", label: "瞄准", target: "mouse:right", xRatio: 0.90, yRatio: 0.42, diameter: 56, opacity: 0.9, colorHex: "#0EA5E9", triggerBehavior: "toggle", allowSwipeAim: true },
          { id: "jump", label: "跳跃", target: "key:Space", xRatio: 0.90, yRatio: 0.64, diameter: 52, opacity: 0.88, colorHex: "#10B981", triggerBehavior: "hold", allowSwipeAim: false },
          { id: "crouch", label: "下蹲", target: "key:KeyC", xRatio: 0.88, yRatio: 0.83, diameter: 50, opacity: 0.88, colorHex: "#F59E0B", triggerBehavior: "hold", allowSwipeAim: false },
          { id: "reload", label: "换弹", target: "key:KeyR", xRatio: 0.71, yRatio: 0.83, diameter: 50, opacity: 0.88, colorHex: "#38BDF8", triggerBehavior: "hold", allowSwipeAim: false },
          { id: "melee", label: "近战", target: "key:KeyF", xRatio: 0.65, yRatio: 0.67, diameter: 46, opacity: 0.85, colorHex: "#F97316", triggerBehavior: "hold", allowSwipeAim: false },
          { id: "interact", label: "交互", target: "key:KeyE", xRatio: 0.69, yRatio: 0.46, diameter: 46, opacity: 0.85, colorHex: "#A855F7", triggerBehavior: "hold", allowSwipeAim: false },
          { id: "weapon-alt", label: "切枪", target: "key:KeyQ", xRatio: 0.78, yRatio: 0.36, diameter: 44, opacity: 0.85, colorHex: "#6366F1", triggerBehavior: "hold", allowSwipeAim: false }
        ]
      };
    }
    if (templateId === "fpsGamepad") {
      return {
        gameId,
        gameTitle,
        templateId,
        stickX: 0.16,
        stickY: 0.66,
        stickSize: 132,
        moveMode: "pad",
        lookMode: "mouse",
        lookSensitivity: 1.15,
        invertY: false,
        gyroMode: "adsOrFire",
        gyroSensitivity: 1.25,
        gyroInvertX: false,
        gyroInvertY: false,
        updatedAt: now,
        buttons: [
          { id: "left-fire", label: "左R2", target: "pad:r2", xRatio: 0.10, yRatio: 0.24, diameter: 56, opacity: 0.9, colorHex: "#EF4444", triggerBehavior: "hold", allowSwipeAim: false },
          { id: "sprint", label: "L3", target: "pad:l3", xRatio: 0.16, yRatio: 0.39, diameter: 48, opacity: 0.85, colorHex: "#64748B", triggerBehavior: "hold", allowSwipeAim: false },
          { id: "start-key", label: "开始", target: "key:Enter", xRatio: 0.30, yRatio: 0.16, diameter: 44, opacity: 0.8, colorHex: "#22C55E", triggerBehavior: "hold", allowSwipeAim: false },
          { id: "pause-key", label: "暂停", target: "pad:start", xRatio: 0.38, yRatio: 0.16, diameter: 44, opacity: 0.8, colorHex: "#475569", triggerBehavior: "hold", allowSwipeAim: false },

          { id: "right-fire", label: "R2射", target: "pad:r2", xRatio: 0.79, yRatio: 0.63, diameter: 78, opacity: 0.94, colorHex: "#EF4444", triggerBehavior: "hold", allowSwipeAim: true },
          { id: "ads", label: "L2瞄", target: "pad:l2", xRatio: 0.90, yRatio: 0.42, diameter: 56, opacity: 0.9, colorHex: "#0EA5E9", triggerBehavior: "toggle", allowSwipeAim: true },
          { id: "jump", label: "A跳", target: "pad:a", xRatio: 0.90, yRatio: 0.64, diameter: 52, opacity: 0.88, colorHex: "#10B981", triggerBehavior: "hold", allowSwipeAim: false },
          { id: "crouch", label: "B蹲", target: "pad:b", xRatio: 0.88, yRatio: 0.83, diameter: 50, opacity: 0.88, colorHex: "#F59E0B", triggerBehavior: "hold", allowSwipeAim: false },
          { id: "reload", label: "X换", target: "pad:x", xRatio: 0.71, yRatio: 0.83, diameter: 50, opacity: 0.88, colorHex: "#38BDF8", triggerBehavior: "hold", allowSwipeAim: false },
          { id: "melee", label: "R1战", target: "pad:r1", xRatio: 0.65, yRatio: 0.67, diameter: 46, opacity: 0.85, colorHex: "#F97316", triggerBehavior: "hold", allowSwipeAim: false },
          { id: "interact", label: "Y互", target: "pad:y", xRatio: 0.69, yRatio: 0.46, diameter: 46, opacity: 0.85, colorHex: "#A855F7", triggerBehavior: "hold", allowSwipeAim: false },
          { id: "weapon-alt", label: "Q切", target: "key:KeyQ", xRatio: 0.78, yRatio: 0.36, diameter: 44, opacity: 0.85, colorHex: "#6366F1", triggerBehavior: "hold", allowSwipeAim: false }
        ]
      };
    }
    return {
      gameId,
      gameTitle,
      templateId: "arcadeClassic",
      stickX: 0.18,
      stickY: 0.62,
      stickSize: 146,
      moveMode: "arrows",
      lookMode: "off",
      lookSensitivity: 1.0,
      invertY: false,
      gyroMode: "off",
      gyroSensitivity: 1.0,
      gyroInvertX: false,
      gyroInvertY: false,
      updatedAt: now,
      buttons: [
        { id: "l2", label: "L2", target: "pad:l2", xRatio: 0.09, yRatio: 0.18, diameter: 46, opacity: 0.85, colorHex: "#F97316", triggerBehavior: "hold", allowSwipeAim: false },
        { id: "l1", label: "L1", target: "pad:l1", xRatio: 0.19, yRatio: 0.18, diameter: 46, opacity: 0.85, colorHex: "#64748B", triggerBehavior: "hold", allowSwipeAim: false },
        { id: "select", label: "SEL", target: "pad:select", xRatio: 0.41, yRatio: 0.82, diameter: 44, opacity: 0.8, colorHex: "#475569", triggerBehavior: "hold", allowSwipeAim: false },
        { id: "start", label: "START", target: "pad:start", xRatio: 0.54, yRatio: 0.82, diameter: 46, opacity: 0.85, colorHex: "#6366F1", triggerBehavior: "hold", allowSwipeAim: false },
        { id: "r1", label: "R1", target: "pad:r1", xRatio: 0.81, yRatio: 0.18, diameter: 46, opacity: 0.85, colorHex: "#64748B", triggerBehavior: "hold", allowSwipeAim: false },
        { id: "r2", label: "R2", target: "pad:r2", xRatio: 0.91, yRatio: 0.18, diameter: 46, opacity: 0.85, colorHex: "#F97316", triggerBehavior: "hold", allowSwipeAim: false },

        { id: "y", label: "Y", target: "pad:y", xRatio: 0.81, yRatio: 0.42, diameter: 56, opacity: 0.9, colorHex: "#EAB308", triggerBehavior: "hold", allowSwipeAim: false },
        { id: "x", label: "X", target: "pad:x", xRatio: 0.72, yRatio: 0.60, diameter: 56, opacity: 0.9, colorHex: "#38BDF8", triggerBehavior: "hold", allowSwipeAim: false },
        { id: "b", label: "B", target: "pad:b", xRatio: 0.90, yRatio: 0.60, diameter: 56, opacity: 0.9, colorHex: "#EF4444", triggerBehavior: "hold", allowSwipeAim: false },
        { id: "a", label: "A", target: "pad:a", xRatio: 0.81, yRatio: 0.78, diameter: 58, opacity: 0.92, colorHex: "#22C55E", triggerBehavior: "hold", allowSwipeAim: false }
      ]
    };
  }

  function loadStoreMap() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") return parsed;
      }
    } catch (_) {}
    return {};
  }

  function saveStoreMap(map) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
    } catch (_) {}
  }

  function inferPreset(title, serverLayout) {
    const lower = String(title || "").toLowerCase();
    if (/3a|3d|fps|射击|枪|webgl|shooter|doom|quake/.test(lower) || serverLayout === "fps") {
      return "fpsKeyMouse";
    }
    return "arcadeClassic";
  }

  function clampRatio(v) {
    return Math.min(0.95, Math.max(0.05, Number(v) || 0.5));
  }

  let sendCmd = () => {};
  let triggerHaptic = () => {};
  let getPlayerIndex = () => 0;

  let currentGameId = "default-game";
  let currentGameTitle = "当前游戏";
  let currentServerLayout = "classic";
  let profile = buildPreset("fpsKeyMouse", currentGameId, currentGameTitle);

  let isEditing = false;
  let selectedBtnId = null;

  let stickTouchId = null;
  let stickOffset = { x: 0, y: 0 };
  let lastStickSent = 0;

  const touchButtonMap = new Map();
  const toggledButtonIds = new Set();
  const lookTouchPoints = new Map();

  let dragTarget = null; // { kind: "stick" | "btn", id?: string, pointerId: number }

  function saveCurrentProfile() {
    const store = loadStoreMap();
    profile.updatedAt = Date.now() / 1000;
    store[profile.gameId] = profile;
    saveStoreMap(store);
    renderTopStatus();
  }

  let gyroListenerBound = false;
  let lastGyroTs = 0;

  function isAimOrFireActive() {
    for (const btn of profile.buttons) {
      if (!isButtonActive(btn)) continue;
      if (
        btn.target === "mouse:left" ||
        btn.target === "mouse:right" ||
        btn.target === "pad:r2" ||
        btn.target === "pad:l2"
      ) {
        return true;
      }
    }
    return false;
  }

  function gyroShortLabel(mode) {
    if (mode === "always") return "陀螺仪:全开";
    if (mode === "adsOrFire") return "陀螺仪:开镜";
    return "陀螺仪:关";
  }

  function handleDeviceMotion(ev) {
    if (isEditing || profile.lookMode === "off" || !profile.gyroMode || profile.gyroMode === "off") {
      lastGyroTs = 0;
      return;
    }
    if (profile.gyroMode === "adsOrFire" && !isAimOrFireActive()) {
      lastGyroTs = performance.now();
      return;
    }
    const rate = ev.rotationRate;
    if (!rate) return;

    const now = performance.now();
    const dt = lastGyroTs > 0 ? Math.min(0.05, Math.max(0.004, (now - lastGyroTs) / 1000)) : 1 / 60;
    lastGyroTs = now;

    const degToRad = Math.PI / 180;
    const betaRad = (Number(rate.beta) || 0) * degToRad;
    const gammaRad = (Number(rate.gamma) || 0) * degToRad;
    const rawAngle = window.screen?.orientation?.angle ?? window.orientation ?? 0;
    const angle = ((Number(rawAngle) || 0) % 360 + 360) % 360;

    let rawYaw = 0;
    let rawPitch = 0;
    if (angle === 90) {
      rawYaw = -betaRad;
      rawPitch = gammaRad;
    } else if (angle === 270) {
      rawYaw = betaRad;
      rawPitch = -gammaRad;
    } else if (angle === 180) {
      rawYaw = gammaRad;
      rawPitch = betaRad;
    } else {
      rawYaw = -gammaRad;
      rawPitch = -betaRad;
    }

    const deadzone = 0.012;
    const yaw = Math.abs(rawYaw) < deadzone ? 0 : rawYaw;
    const pitch = Math.abs(rawPitch) < deadzone ? 0 : rawPitch;
    if (yaw === 0 && pitch === 0) return;

    const scale = (profile.gyroSensitivity || 1.25) * 520 * dt;
    const dx = yaw * scale * (profile.gyroInvertX ? -1 : 1);
    const dy = pitch * scale * (profile.gyroInvertY ? -1 : 1);
    if (Math.abs(dx) <= 0.06 && Math.abs(dy) <= 0.06) return;

    sendCmd({
      type: "gamepad",
      playerIndex: getPlayerIndex(),
      action: "look",
      dx: Number(dx.toFixed(2)),
      dy: Number(dy.toFixed(2)),
      lookMode: profile.lookMode
    });
  }

  function syncGyroListener() {
    const active = !isEditing && profile.lookMode !== "off" && profile.gyroMode && profile.gyroMode !== "off";
    if (active && !gyroListenerBound) {
      gyroListenerBound = true;
      lastGyroTs = 0;
      window.addEventListener("devicemotion", handleDeviceMotion);
    } else if (!active && gyroListenerBound) {
      gyroListenerBound = false;
      lastGyroTs = 0;
      window.removeEventListener("devicemotion", handleDeviceMotion);
    }
  }

  async function ensureWebGyroPermission() {
    if (typeof DeviceMotionEvent !== "undefined" && typeof DeviceMotionEvent.requestPermission === "function") {
      try {
        await DeviceMotionEvent.requestPermission();
      } catch (_) {}
    }
  }

  function loadProfileForGame(gameId, title, serverLayout) {
    const store = loadStoreMap();
    if (store[gameId]) {
      profile = {
        gyroMode: "off",
        gyroSensitivity: 1.25,
        gyroInvertX: false,
        gyroInvertY: false,
        ...store[gameId]
      };
      if (title) profile.gameTitle = title;
    } else {
      profile = buildPreset(inferPreset(title, serverLayout), gameId, title);
    }
    syncGyroListener();
    render();
  }

  function renderTopStatus() {
    const badge = document.getElementById("gp-player-badge");
    const nameEl = document.getElementById("gp-game-name");
    const statusEl = document.getElementById("gp-save-badge");
    const gyroBtn = document.getElementById("gp-btn-gyro");
    const editBtn = document.getElementById("gp-btn-edit");
    const addBtn = document.getElementById("gp-btn-add");
    if (badge) badge.textContent = `P${getPlayerIndex() + 1}`;
    if (nameEl) nameEl.textContent = currentGameTitle;
    const saved = Boolean(loadStoreMap()[currentGameId]);
    if (statusEl) {
      statusEl.textContent = saved ? "本机已保存" : PRESETS.find((p) => p.id === profile.templateId)?.title || "默认";
      statusEl.classList.toggle("saved", saved);
    }
    if (gyroBtn) {
      const mode = profile.gyroMode || "off";
      gyroBtn.textContent = gyroShortLabel(mode);
      gyroBtn.classList.toggle("active-mode", mode !== "off");
      gyroBtn.classList.toggle("hidden", isEditing);
    }
    if (editBtn) {
      editBtn.textContent = isEditing ? "完成保存" : "自定义映射";
      editBtn.classList.toggle("active-mode", isEditing);
    }
    if (addBtn) {
      addBtn.classList.toggle("hidden", !isEditing);
    }
    syncGyroListener();
  }

  function isButtonActive(btn) {
    if (toggledButtonIds.has(btn.id)) return true;
    for (const hit of touchButtonMap.values()) {
      if (hit.id === btn.id) return true;
    }
    return false;
  }

  function renderArena() {
    const arena = document.getElementById("gp-hud-arena");
    if (!arena) return;
    arena.classList.toggle("editing", isEditing);

    const lookHint = profile.lookMode !== "off" && !isEditing
      ? `<div class="gp-look-hint"><div>${profile.lookMode === "mouse" ? "右侧空白区自由滑屏转视角 (1:1)" : "右侧滑动转右摇杆视角"}</div><small>支持按住开火键拖动压枪</small></div>`
      : "";

    const stickLabel = isEditing
      ? "拖动摇杆"
      : profile.moveMode === "wasd"
        ? "WASD"
        : profile.moveMode === "pad"
          ? "摇杆"
          : "方向";

    const stickHtml = `
      <div class="gp-hud-stick ${isEditing ? "editing" : ""}" id="gp-hud-stick"
        style="left:${(profile.stickX * 100).toFixed(2)}%;top:${(profile.stickY * 100).toFixed(2)}%;width:${profile.stickSize}px;height:${profile.stickSize}px;">
        <div class="gp-stick-ring"></div>
        <div class="gp-stick-knob" id="gp-hud-stick-knob" style="transform:translate(${stickOffset.x}px,${stickOffset.y}px)"></div>
        <span class="gp-stick-tag">${stickLabel}</span>
      </div>`;

    const buttonsHtml = profile.buttons
      .map((btn) => {
        const down = !isEditing && isButtonActive(btn);
        const selected = isEditing && selectedBtnId === btn.id;
        const sub = isEditing
          ? shortTargetLabel(btn.target)
          : btn.triggerBehavior === "toggle"
            ? down
              ? "已锁"
              : "切换"
            : "";
        return `
          <div class="gp-hud-btn ${down ? "pressed" : ""} ${selected ? "selected" : ""}"
            data-hud-btn="${btn.id}"
            style="left:${(btn.xRatio * 100).toFixed(2)}%;top:${(btn.yRatio * 100).toFixed(2)}%;width:${btn.diameter}px;height:${btn.diameter}px;--btn-tint:${btn.colorHex};opacity:${isEditing ? 0.95 : btn.opacity};">
            <span class="gp-hud-btn-label">${btn.label}</span>
            ${sub ? `<span class="gp-hud-btn-sub">${sub}</span>` : ""}
          </div>`;
      })
      .join("");

    arena.innerHTML = `${lookHint}${stickHtml}${buttonsHtml}`;
    renderEditorBar();
  }

  function renderEditorBar() {
    const bar = document.getElementById("gp-editor-bar");
    if (!bar) return;
    if (!isEditing) {
      bar.classList.add("hidden");
      return;
    }
    const btn = profile.buttons.find((b) => b.id === selectedBtnId) || profile.buttons[0];
    if (!btn) {
      bar.classList.add("hidden");
      return;
    }
    selectedBtnId = btn.id;
    bar.classList.remove("hidden");

    const groups = Array.from(new Set(ACTION_CATALOG.map((a) => a.group)));
    const optionsHtml = groups
      .map((g) => {
        const opts = ACTION_CATALOG.filter((a) => a.group === g)
          .map((a) => `<option value="${a.target}" ${btn.target === a.target ? "selected" : ""}>${a.title}</option>`)
          .join("");
        return `<optgroup label="${g}">${opts}</optgroup>`;
      })
      .join("");

    bar.innerHTML = `
      <label class="gp-ed-field"><span>名称</span><input id="gp-ed-label" type="text" value="${btn.label.replace(/"/g, "&quot;")}" /></label>
      <label class="gp-ed-field"><span>映射信号</span><select id="gp-ed-target">${optionsHtml}</select></label>
      <label class="gp-ed-field"><span>大小</span><input id="gp-ed-size" type="range" min="38" max="100" step="2" value="${btn.diameter}" /></label>
      <button type="button" class="gp-mini-btn" id="gp-ed-behavior">${btn.triggerBehavior === "toggle" ? "点击锁定" : "按住触发"}</button>
      <button type="button" class="gp-mini-btn ${btn.allowSwipeAim ? "active-mode" : ""}" id="gp-ed-swipe">${btn.allowSwipeAim ? "压枪滑屏:开" : "压枪滑屏:关"}</button>
      <button type="button" class="gp-mini-btn gp-danger-btn" id="gp-ed-delete">删除</button>
    `;

    document.getElementById("gp-ed-label")?.addEventListener("input", (e) => {
      btn.label = e.target.value || "按键";
      saveCurrentProfile();
      const el = document.querySelector(`[data-hud-btn="${btn.id}"] .gp-hud-btn-label`);
      if (el) el.textContent = btn.label;
    });
    document.getElementById("gp-ed-target")?.addEventListener("change", (e) => {
      btn.target = e.target.value;
      saveCurrentProfile();
      renderArena();
    });
    document.getElementById("gp-ed-size")?.addEventListener("input", (e) => {
      btn.diameter = Number(e.target.value) || 56;
      saveCurrentProfile();
      const el = document.querySelector(`[data-hud-btn="${btn.id}"]`);
      if (el) {
        el.style.width = `${btn.diameter}px`;
        el.style.height = `${btn.diameter}px`;
      }
    });
    document.getElementById("gp-ed-behavior")?.addEventListener("click", () => {
      btn.triggerBehavior = btn.triggerBehavior === "hold" ? "toggle" : "hold";
      saveCurrentProfile();
      renderEditorBar();
    });
    document.getElementById("gp-ed-swipe")?.addEventListener("click", () => {
      btn.allowSwipeAim = !btn.allowSwipeAim;
      saveCurrentProfile();
      renderEditorBar();
    });
    document.getElementById("gp-ed-delete")?.addEventListener("click", () => {
      profile.buttons = profile.buttons.filter((b) => b.id !== btn.id);
      selectedBtnId = profile.buttons[0]?.id || null;
      saveCurrentProfile();
      renderArena();
    });
  }

  function render() {
    renderTopStatus();
    renderArena();
  }

  function releaseAllLiveInputs() {
    if (stickTouchId !== null) {
      stickTouchId = null;
      stickOffset = { x: 0, y: 0 };
      sendCmd({ type: "gamepad", playerIndex: getPlayerIndex(), action: "move", axes: [0, 0], moveMode: profile.moveMode });
    }
    for (const btn of touchButtonMap.values()) {
      if (btn.triggerBehavior === "hold") {
        sendCmd({ type: "gamepad", playerIndex: getPlayerIndex(), action: "direct", target: btn.target, pressed: false });
      }
    }
    for (const id of toggledButtonIds) {
      const btn = profile.buttons.find((b) => b.id === id);
      if (btn) sendCmd({ type: "gamepad", playerIndex: getPlayerIndex(), action: "direct", target: btn.target, pressed: false });
    }
    touchButtonMap.clear();
    toggledButtonIds.clear();
    lookTouchPoints.clear();
  }

  function updateVisualButtonStates() {
    document.querySelectorAll("[data-hud-btn]").forEach((el) => {
      const id = el.getAttribute("data-hud-btn");
      const btn = profile.buttons.find((b) => b.id === id);
      if (btn) el.classList.toggle("pressed", !isEditing && isButtonActive(btn));
    });
  }

  function hitTestButton(clientX, clientY, rect) {
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    for (let i = profile.buttons.length - 1; i >= 0; i--) {
      const btn = profile.buttons[i];
      const cx = rect.width * btn.xRatio;
      const cy = rect.height * btn.yRatio;
      const r = btn.diameter * 0.58;
      if (Math.hypot(x - cx, y - cy) <= r) return btn;
    }
    return null;
  }

  function updateStickVector(clientX, clientY, rect) {
    const cx = rect.left + rect.width * profile.stickX;
    const cy = rect.top + rect.height * profile.stickY;
    const maxR = profile.stickSize * 0.36;
    let dx = clientX - cx;
    let dy = clientY - cy;
    const dist = Math.hypot(dx, dy);
    if (dist > maxR) {
      dx = (dx / dist) * maxR;
      dy = (dy / dist) * maxR;
    }
    stickOffset = { x: dx, y: dy };
    const knob = document.getElementById("gp-hud-stick-knob");
    if (knob) knob.style.transform = `translate(${dx}px, ${dy}px)`;

    const now = performance.now();
    if (now - lastStickSent >= 16) {
      lastStickSent = now;
      sendCmd({
        type: "gamepad",
        playerIndex: getPlayerIndex(),
        action: "move",
        axes: [Number((dx / maxR).toFixed(3)), Number((dy / maxR).toFixed(3))],
        moveMode: profile.moveMode
      });
    }
  }

  function isTargetStillHeld(target, excludeTouchId) {
    for (const [tid, btn] of touchButtonMap.entries()) {
      if (tid !== excludeTouchId && btn.target === target) return true;
    }
    for (const id of toggledButtonIds) {
      const btn = profile.buttons.find((b) => b.id === id);
      if (btn && btn.target === target) return true;
    }
    return false;
  }

  function bindArenaEvents() {
    const arena = document.getElementById("gp-hud-arena");
    if (!arena) return;

    arena.addEventListener("touchstart", (e) => {
      if (isEditing) return;
      const rect = arena.getBoundingClientRect();
      for (const t of e.changedTouches) {
        const hitBtn = hitTestButton(t.clientX, t.clientY, rect);
        if (hitBtn) {
          e.preventDefault();
          touchButtonMap.set(t.identifier, hitBtn);
          if (hitBtn.triggerBehavior === "toggle") {
            if (toggledButtonIds.has(hitBtn.id)) {
              toggledButtonIds.delete(hitBtn.id);
              sendCmd({ type: "gamepad", playerIndex: getPlayerIndex(), action: "direct", target: hitBtn.target, pressed: false });
            } else {
              toggledButtonIds.add(hitBtn.id);
              triggerHaptic(10);
              sendCmd({ type: "gamepad", playerIndex: getPlayerIndex(), action: "direct", target: hitBtn.target, pressed: true });
            }
          } else {
            triggerHaptic(10);
            sendCmd({ type: "gamepad", playerIndex: getPlayerIndex(), action: "direct", target: hitBtn.target, pressed: true });
          }
          if (hitBtn.allowSwipeAim && profile.lookMode !== "off") {
            lookTouchPoints.set(t.identifier, { x: t.clientX, y: t.clientY });
          }
          continue;
        }

        const scx = rect.left + rect.width * profile.stickX;
        const scy = rect.top + rect.height * profile.stickY;
        const inStick = Math.hypot(t.clientX - scx, t.clientY - scy) <= profile.stickSize * 0.65;
        const inLeftZone = t.clientX - rect.left < rect.width * 0.40;
        if (stickTouchId === null && (inStick || inLeftZone)) {
          e.preventDefault();
          stickTouchId = t.identifier;
          triggerHaptic(12);
          updateStickVector(t.clientX, t.clientY, rect);
          continue;
        }

        if (profile.lookMode !== "off") {
          e.preventDefault();
          lookTouchPoints.set(t.identifier, { x: t.clientX, y: t.clientY });
        }
      }
      updateVisualButtonStates();
    }, { passive: false });

    arena.addEventListener("touchmove", (e) => {
      if (isEditing) return;
      const rect = arena.getBoundingClientRect();
      for (const t of e.changedTouches) {
        if (t.identifier === stickTouchId) {
          e.preventDefault();
          updateStickVector(t.clientX, t.clientY, rect);
        }
        const prev = lookTouchPoints.get(t.identifier);
        if (prev && profile.lookMode !== "off") {
          e.preventDefault();
          lookTouchPoints.set(t.identifier, { x: t.clientX, y: t.clientY });
          const sens = profile.lookSensitivity * 1.45;
          const dx = (t.clientX - prev.x) * sens;
          const dy = (t.clientY - prev.y) * sens * (profile.invertY ? -1 : 1);
          if (Math.abs(dx) > 0.05 || Math.abs(dy) > 0.05) {
            sendCmd({
              type: "gamepad",
              playerIndex: getPlayerIndex(),
              action: "look",
              dx: Number(dx.toFixed(2)),
              dy: Number(dy.toFixed(2)),
              lookMode: profile.lookMode
            });
          }
        }
      }
    }, { passive: false });

    const onTouchEnd = (e) => {
      if (isEditing) return;
      for (const t of e.changedTouches) {
        if (t.identifier === stickTouchId) {
          stickTouchId = null;
          stickOffset = { x: 0, y: 0 };
          const knob = document.getElementById("gp-hud-stick-knob");
          if (knob) knob.style.transform = "translate(0px, 0px)";
          sendCmd({ type: "gamepad", playerIndex: getPlayerIndex(), action: "move", axes: [0, 0], moveMode: profile.moveMode });
        }
        const btn = touchButtonMap.get(t.identifier);
        if (btn) {
          touchButtonMap.delete(t.identifier);
          if (btn.triggerBehavior === "hold" && !isTargetStillHeld(btn.target, t.identifier)) {
            sendCmd({ type: "gamepad", playerIndex: getPlayerIndex(), action: "direct", target: btn.target, pressed: false });
          }
        }
        lookTouchPoints.delete(t.identifier);
      }
      updateVisualButtonStates();
    };
    arena.addEventListener("touchend", onTouchEnd, { passive: false });
    arena.addEventListener("touchcancel", onTouchEnd, { passive: false });

    // Edit Mode Dragging (PointerEvents work for both Touch and Mouse)
    arena.addEventListener("pointerdown", (e) => {
      if (!isEditing) return;
      const btnEl = e.target.closest?.("[data-hud-btn]");
      if (btnEl) {
        const bid = btnEl.getAttribute("data-hud-btn");
        selectedBtnId = bid;
        dragTarget = { kind: "btn", id: bid, pointerId: e.pointerId };
        arena.setPointerCapture(e.pointerId);
        renderArena();
        return;
      }
      if (e.target.closest?.("#gp-hud-stick")) {
        dragTarget = { kind: "stick", pointerId: e.pointerId };
        arena.setPointerCapture(e.pointerId);
      }
    });

    arena.addEventListener("pointermove", (e) => {
      if (!isEditing || !dragTarget || dragTarget.pointerId !== e.pointerId) return;
      const rect = arena.getBoundingClientRect();
      const xr = clampRatio((e.clientX - rect.left) / Math.max(1, rect.width));
      const yr = clampRatio((e.clientY - rect.top) / Math.max(1, rect.height));
      if (dragTarget.kind === "stick") {
        profile.stickX = xr;
        profile.stickY = yr;
        const el = document.getElementById("gp-hud-stick");
        if (el) {
          el.style.left = `${(xr * 100).toFixed(2)}%`;
          el.style.top = `${(yr * 100).toFixed(2)}%`;
        }
      } else if (dragTarget.kind === "btn") {
        const btn = profile.buttons.find((b) => b.id === dragTarget.id);
        if (btn) {
          btn.xRatio = xr;
          btn.yRatio = yr;
          const el = document.querySelector(`[data-hud-btn="${btn.id}"]`);
          if (el) {
            el.style.left = `${(xr * 100).toFixed(2)}%`;
            el.style.top = `${(yr * 100).toFixed(2)}%`;
          }
        }
      }
    });

    const endEditDrag = (e) => {
      if (dragTarget && dragTarget.pointerId === e.pointerId) {
        dragTarget = null;
        saveCurrentProfile();
      }
    };
    arena.addEventListener("pointerup", endEditDrag);
    arena.addEventListener("pointercancel", endEditDrag);
  }

  function openSettingsSheet() {
    const sheet = document.getElementById("gp-settings-sheet");
    const body = document.getElementById("gp-settings-body");
    if (!sheet || !body) return;

    const storeMap = loadStoreMap();
    const otherGames = Object.values(storeMap).filter((g) => g.gameId !== currentGameId);

    body.innerHTML = `
      <div class="gp-set-block">
        <div class="gp-set-title">预设布局模板</div>
        <div class="gp-set-chips">
          ${PRESETS.map((p) => `<button type="button" class="chip-btn ${profile.templateId === p.id ? "active" : ""}" data-preset="${p.id}">${p.title}</button>`).join("")}
        </div>
      </div>
      <div class="gp-set-block">
        <div class="gp-set-title">左摇杆移动输出</div>
        <select id="gp-set-movemode">
          <option value="wasd" ${profile.moveMode === "wasd" ? "selected" : ""}>键盘 WASD 移动</option>
          <option value="pad" ${profile.moveMode === "pad" ? "selected" : ""}>原生手柄摇杆</option>
          <option value="arrows" ${profile.moveMode === "arrows" ? "selected" : ""}>键盘方向键</option>
        </select>
      </div>
      <div class="gp-set-block">
        <div class="gp-set-title">右半屏滑动视角</div>
        <select id="gp-set-lookmode">
          <option value="mouse" ${profile.lookMode === "mouse" ? "selected" : ""}>1:1 鼠标滑屏视角</option>
          <option value="rstick" ${profile.lookMode === "rstick" ? "selected" : ""}>手柄右摇杆视角</option>
          <option value="off" ${profile.lookMode === "off" ? "selected" : ""}>关闭滑屏视角</option>
        </select>
      </div>
      <div class="gp-set-block">
        <div class="gp-set-title">滑屏视角灵敏度：<span id="gp-sens-val">${profile.lookSensitivity.toFixed(2)}x</span></div>
        <input id="gp-set-sens" type="range" min="0.25" max="3.0" step="0.05" value="${profile.lookSensitivity}" />
      </div>
      <label class="gp-set-toggle">
        <input id="gp-set-inverty" type="checkbox" ${profile.invertY ? "checked" : ""} />
        <span>反转视角 Y 轴</span>
      </label>
      <div class="gp-set-block">
        <div class="gp-set-title">陀螺仪体感瞄准</div>
        <select id="gp-set-gyromode">
          <option value="off" ${profile.gyroMode === "off" ? "selected" : ""}>关闭陀螺仪</option>
          <option value="adsOrFire" ${profile.gyroMode === "adsOrFire" ? "selected" : ""}>开镜/开火时开启 (推荐)</option>
          <option value="always" ${profile.gyroMode === "always" ? "selected" : ""}>全局始终开启</option>
        </select>
      </div>
      <div class="gp-set-block">
        <div class="gp-set-title">陀螺仪灵敏度：<span id="gp-gyrosens-val">${(profile.gyroSensitivity || 1.25).toFixed(2)}x</span></div>
        <input id="gp-set-gyrosens" type="range" min="0.20" max="4.0" step="0.05" value="${profile.gyroSensitivity || 1.25}" />
      </div>
      <label class="gp-set-toggle">
        <input id="gp-set-gyroinvertx" type="checkbox" ${profile.gyroInvertX ? "checked" : ""} />
        <span>反转陀螺仪左右 (X 轴)</span>
      </label>
      <label class="gp-set-toggle">
        <input id="gp-set-gyroinverty" type="checkbox" ${profile.gyroInvertY ? "checked" : ""} />
        <span>反转陀螺仪俯仰 (Y 轴)</span>
      </label>
      ${
        otherGames.length > 0
          ? `<div class="gp-set-block"><div class="gp-set-title">从本机其他游戏复制映射</div><div class="gp-set-chips">${otherGames
              .map((o) => `<button type="button" class="chip-btn" data-copygame="${o.gameId}">${o.gameTitle || o.gameId}</button>`)
              .join("")}</div></div>`
          : ""
      }
      <div class="sheet-btn-row">
        <button type="button" class="secondary-pill-btn gp-danger-btn" id="gp-set-reset">恢复当前游戏默认映射</button>
      </div>
    `;

    body.querySelectorAll("[data-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        profile = buildPreset(btn.getAttribute("data-preset"), currentGameId, currentGameTitle);
        saveCurrentProfile();
        sheet.classList.add("hidden");
        render();
      });
    });

    document.getElementById("gp-set-movemode")?.addEventListener("change", (e) => {
      profile.moveMode = e.target.value;
      saveCurrentProfile();
      renderArena();
    });
    document.getElementById("gp-set-lookmode")?.addEventListener("change", (e) => {
      profile.lookMode = e.target.value;
      saveCurrentProfile();
      renderArena();
    });
    document.getElementById("gp-set-sens")?.addEventListener("input", (e) => {
      profile.lookSensitivity = Number(e.target.value) || 1.15;
      const valEl = document.getElementById("gp-sens-val");
      if (valEl) valEl.textContent = `${profile.lookSensitivity.toFixed(2)}x`;
      saveCurrentProfile();
    });
    document.getElementById("gp-set-inverty")?.addEventListener("change", (e) => {
      profile.invertY = e.target.checked;
      saveCurrentProfile();
    });
    document.getElementById("gp-set-gyromode")?.addEventListener("change", (e) => {
      profile.gyroMode = e.target.value;
      if (profile.gyroMode !== "off") void ensureWebGyroPermission();
      saveCurrentProfile();
    });
    document.getElementById("gp-set-gyrosens")?.addEventListener("input", (e) => {
      profile.gyroSensitivity = Number(e.target.value) || 1.25;
      const valEl = document.getElementById("gp-gyrosens-val");
      if (valEl) valEl.textContent = `${profile.gyroSensitivity.toFixed(2)}x`;
      saveCurrentProfile();
    });
    document.getElementById("gp-set-gyroinvertx")?.addEventListener("change", (e) => {
      profile.gyroInvertX = e.target.checked;
      saveCurrentProfile();
    });
    document.getElementById("gp-set-gyroinverty")?.addEventListener("change", (e) => {
      profile.gyroInvertY = e.target.checked;
      saveCurrentProfile();
    });
    body.querySelectorAll("[data-copygame]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const src = storeMap[btn.getAttribute("data-copygame")];
        if (!src) return;
        profile = { ...JSON.parse(JSON.stringify(src)), gameId: currentGameId, gameTitle: currentGameTitle };
        saveCurrentProfile();
        sheet.classList.add("hidden");
        render();
      });
    });
    document.getElementById("gp-set-reset")?.addEventListener("click", () => {
      const map = loadStoreMap();
      delete map[currentGameId];
      saveStoreMap(map);
      profile = buildPreset(inferPreset(currentGameTitle, currentServerLayout), currentGameId, currentGameTitle);
      sheet.classList.add("hidden");
      render();
    });

    sheet.classList.remove("hidden");
  }

  window.CoraGameController = {
    init(deps) {
      sendCmd = deps.sendCmd;
      triggerHaptic = deps.triggerHaptic;
      getPlayerIndex = deps.getPlayerIndex;

      bindArenaEvents();

      document.getElementById("gp-btn-gyro")?.addEventListener("click", () => {
        triggerHaptic(0);
        const order = ["off", "adsOrFire", "always"];
        const curIdx = order.indexOf(profile.gyroMode || "off");
        profile.gyroMode = order[(curIdx + 1) % order.length];
        if (profile.gyroMode !== "off") void ensureWebGyroPermission();
        saveCurrentProfile();
      });

      document.getElementById("gp-btn-edit")?.addEventListener("click", () => {
        triggerHaptic(0);
        releaseAllLiveInputs();
        isEditing = !isEditing;
        if (!isEditing) {
          saveCurrentProfile();
        } else if (!selectedBtnId) {
          selectedBtnId = profile.buttons[0]?.id || null;
        }
        render();
      });

      document.getElementById("gp-btn-add")?.addEventListener("click", () => {
        triggerHaptic(0);
        const nb = {
          id: `btn-${Date.now().toString(36)}`,
          label: "新按键",
          target: "key:Space",
          xRatio: 0.52,
          yRatio: 0.50,
          diameter: 54,
          opacity: 0.9,
          colorHex: "#38BDF8",
          triggerBehavior: "hold",
          allowSwipeAim: false
        };
        profile.buttons.push(nb);
        selectedBtnId = nb.id;
        saveCurrentProfile();
        renderArena();
      });

      document.getElementById("gp-btn-presets")?.addEventListener("click", () => {
        triggerHaptic(0);
        openSettingsSheet();
      });

      document.getElementById("gp-btn-menu")?.addEventListener("click", () => {
        triggerHaptic(0);
        sendCmd({ type: "game", action: "menu" });
      });

      render();
    },

    onServerState(state) {
      const nextId = state.activeGameId || (state.activeAppName ? `title:${state.activeAppName}` : "default-game");
      const nextTitle = state.activeAppName || (window.CoraRemoteI18n?.t("tab.gamepad") || "Game");
      const nextLayout = state.gamepadLayout || "classic";
      const gyroBtn = document.getElementById("gp-btn-gyro");
      if (gyroBtn && window.CoraRemoteI18n) {
        const isOn = profile?.gyroMode && profile.gyroMode !== "off";
        gyroBtn.textContent = window.CoraRemoteI18n.t(isOn ? "gp.gyroOn" : "gp.gyroOff");
      }
      if (nextId !== currentGameId || nextTitle !== currentGameTitle || nextLayout !== currentServerLayout) {
        currentGameId = nextId;
        currentGameTitle = nextTitle;
        currentServerLayout = nextLayout;
        loadProfileForGame(currentGameId, currentGameTitle, currentServerLayout);
      } else {
        renderTopStatus();
      }
    },

    onExitGamepadView() {
      releaseAllLiveInputs();
      isEditing = false;
      syncGyroListener();
    }
  };
})();
