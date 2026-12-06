(function () {
  const LANG_KEY = "coraos.remote.lang.v1";
  const SUPPORTED = ["auto", "zh-CN", "zh-TW", "en", "ja"];

  const DICT = {
    "zh-CN": {
      "top.connecting": "正在连接 CoraOS…",
      "top.connected": "已连接 CoraOS",
      "top.reconnecting": "断线重连中…",
      "top.searching": "正在搜寻新网络中的电视…",
      "top.locked": "🔒 主机已锁屏",
      "top.desktop": "CoraOS 桌面",
      "top.unlock": "🔓 主机当前已锁屏 · 点此一键自动解锁",
      "tab.remote": "遥控器",
      "tab.ai": "✦ Cora",
      "tab.gamepad": "手柄",
      "tab.trackpad": "触控板",
      "tab.apps": "应用频道",
      "remote.padHint": "轻扫选片 · 点击确认",
      "remote.padHintMedia": "下滑呼出选集推荐 · 左右快进 · 长按2×倍速",
      "remote.wheel": "滚轮",
      "remote.voiceHold": "按住说话 · Cora",
      "remote.voiceTap": "点按说话 · Cora",
      "remote.voiceListening": "正在聆听…",
      "remote.back": "返回",
      "remote.home": "桌面",
      "remote.playPause": "播放/暂停",
      "remote.mute": "静音",
      "remote.muted": "已静音",
      "tp.title": "高精无线触控板",
      "tp.sub": "单指移动光标 · 轻点左键 · 双指丝滑滚屏",
      "tp.left": "左键单击",
      "tp.double": "双击打开",
      "tp.right": "右键菜单",
      "tp.back": "Esc 返回",
      "tp.webBack": "⌘[ 网页后退",
      "tp.space": "空格暂停",
      "tp.kb": "⌨️ 键盘打字",
      "apps.channels": "流媒体大屏频道",
      "apps.installed": "本机已装影音应用",
      "gp.addBtn": "+ 新增键",
      "gp.gyroOff": "陀螺仪:关",
      "gp.gyroOn": "陀螺仪:开",
      "gp.edit": "自定义映射",
      "gp.doneEdit": "完成编辑",
      "gp.presets": "预设",
      "gp.menu": "菜单",
      "gp.home": "桌面",
      "ai.loading": "正在读取 Cora 状态…",
      "ai.tvHud": "📺 电视浮层",
      "ai.watchAlong": "🍿 陪看",
      "ai.configKey": "🔑 配置 Key",
      "ai.empty": "直接在手机上输入或语音转文字，让 Cora 操作电视应用、找片、控播或执行 CLI 命令。",
      "ai.placeholder": "对 Cora 下达指令…",
      "ai.send": "发送",
      "voice.listening": "正在聆听…",
      "voice.hint": "松开发送 · 上滑取消",
      "search.title": "副屏搜片与文字输入",
      "search.done": "完成",
      "search.placeholder": "输入片名 / 关键词或网址…",
      "search.search": "🔍 大屏搜索",
      "search.type": "⌨️ 直接输入到光标处",
      "search.url": "🌐 打开网址",
      "power.title": "CoraOS 主机电源与显示",
      "power.cancel": "取消",
      "device.title": "连接与切换电视",
      "device.close": "关闭",
      "device.scan": "📡 极速扫描局域网电视",
      "device.connect": "直连",
      "gp.settingsTitle": "手柄与滑屏映射设置",
      "oobe.openBtn": "📶 配置电视 Wi-Fi 与 AI Key",
      "oobe.title": "开箱配网与 AI 密钥同步",
      "oobe.wifiTitle": "1. 电视 Wi-Fi 配网",
      "oobe.scanWifi": "扫描 Wi-Fi",
      "oobe.ssidPlaceholder": "输入或点选 Wi-Fi 名称 (SSID)",
      "oobe.passPlaceholder": "输入 Wi-Fi 密码（无密码留空）",
      "oobe.connectWifi": "连接家庭 Wi-Fi",
      "oobe.aiTitle": "2. 同步 LLM API Key",
      "oobe.saveAi": "保存并同步到电视",
      "oobe.testAi": "测试连通"
    },
    "zh-TW": {
      "top.connecting": "正在連線 CoraOS…",
      "top.connected": "已連線 CoraOS",
      "top.reconnecting": "斷線重連中…",
      "top.searching": "正在搜尋新網路中的電視…",
      "top.locked": "🔒 主機已鎖定",
      "top.desktop": "CoraOS 桌面",
      "top.unlock": "🔓 主機目前已鎖定 · 點此一鍵自動解鎖",
      "tab.remote": "遙控器",
      "tab.ai": "✦ Cora",
      "tab.gamepad": "手把",
      "tab.trackpad": "觸控板",
      "tab.apps": "應用頻道",
      "remote.padHint": "輕滑選片 · 點擊確認",
      "remote.padHintMedia": "下滑呼出選集推薦 · 左右快轉 · 長按2×倍速",
      "remote.wheel": "滾輪",
      "remote.voiceHold": "按住說話 · Cora",
      "remote.voiceTap": "點按說話 · Cora",
      "remote.voiceListening": "正在聆聽…",
      "remote.back": "返回",
      "remote.home": "桌面",
      "remote.playPause": "播放/暫停",
      "remote.mute": "靜音",
      "remote.muted": "已靜音",
      "tp.title": "高精無線觸控板",
      "tp.sub": "單指移動游標 · 輕點左鍵 · 雙指滑順捲動",
      "tp.left": "左鍵單擊",
      "tp.double": "雙擊開啟",
      "tp.right": "右鍵選單",
      "tp.back": "Esc 返回",
      "tp.webBack": "⌘[ 網頁上一頁",
      "tp.space": "空白鍵暫停",
      "tp.kb": "⌨️ 鍵盤輸入",
      "apps.channels": "串流大螢幕頻道",
      "apps.installed": "本機已裝影音應用",
      "gp.addBtn": "+ 新增按鍵",
      "gp.gyroOff": "陀螺儀:關",
      "gp.gyroOn": "陀螺儀:開",
      "gp.edit": "自訂映射",
      "gp.doneEdit": "完成編輯",
      "gp.presets": "預設",
      "gp.menu": "選單",
      "gp.home": "桌面",
      "ai.loading": "正在讀取 Cora 狀態…",
      "ai.tvHud": "📺 電視浮層",
      "ai.watchAlong": "🍿 陪看",
      "ai.configKey": "🔑 設定 Key",
      "ai.empty": "直接在手機上輸入或語音轉文字，讓 Cora 操作電視應用、找片或執行指令。",
      "ai.placeholder": "對 Cora 下達指令…",
      "ai.send": "傳送",
      "voice.listening": "正在聆聽…",
      "voice.hint": "放開傳送 · 上滑取消",
      "search.title": "副螢幕搜片與文字輸入",
      "search.done": "完成",
      "search.placeholder": "輸入片名 / 關鍵字或網址…",
      "search.search": "🔍 大螢幕搜尋",
      "search.type": "⌨️ 直接輸入到游標處",
      "search.url": "🌐 開啟網址",
      "power.title": "CoraOS 主機電源與顯示",
      "power.cancel": "取消",
      "device.title": "連線與切換電視",
      "device.close": "關閉",
      "device.scan": "📡 極速掃描區域網路電視",
      "device.connect": "直連",
      "gp.settingsTitle": "手把與滑屏映射設定",
      "oobe.openBtn": "📶 設定電視 Wi-Fi 與 AI Key",
      "oobe.title": "開箱配網與 AI 金鑰同步",
      "oobe.wifiTitle": "1. 電視 Wi-Fi 配網",
      "oobe.scanWifi": "掃描 Wi-Fi",
      "oobe.ssidPlaceholder": "輸入或點選 Wi-Fi 名稱 (SSID)",
      "oobe.passPlaceholder": "輸入 Wi-Fi 密碼（無密碼留空）",
      "oobe.connectWifi": "連線家庭 Wi-Fi",
      "oobe.aiTitle": "2. 同步 LLM API Key",
      "oobe.saveAi": "儲存並同步到電視",
      "oobe.testAi": "測試連線"
    },
    en: {
      "top.connecting": "Connecting to CoraOS…",
      "top.connected": "Connected to CoraOS",
      "top.reconnecting": "Reconnecting…",
      "top.searching": "Scanning network for TV…",
      "top.locked": "🔒 Host Locked",
      "top.desktop": "CoraOS Home",
      "top.unlock": "🔓 Host is locked · Tap to unlock",
      "tab.remote": "Remote",
      "tab.ai": "✦ Cora",
      "tab.gamepad": "Gamepad",
      "tab.trackpad": "Trackpad",
      "tab.apps": "Channels",
      "remote.padHint": "Swipe to navigate · Tap to select",
      "remote.padHintMedia": "Swipe down for episodes · Left/Right seek · Hold 2x",
      "remote.wheel": "Scroll",
      "remote.voiceHold": "Hold to Talk · Cora",
      "remote.voiceTap": "Tap to Talk · Cora",
      "remote.voiceListening": "Listening…",
      "remote.back": "Back",
      "remote.home": "Home",
      "remote.playPause": "Play/Pause",
      "remote.mute": "Mute",
      "remote.muted": "Muted",
      "tp.title": "Precision Trackpad",
      "tp.sub": "1-finger move · Tap to click · 2-finger scroll",
      "tp.left": "Left Click",
      "tp.double": "Double Click",
      "tp.right": "Right Click",
      "tp.back": "Esc Back",
      "tp.webBack": "⌘[ Web Back",
      "tp.space": "Space Pause",
      "tp.kb": "⌨️ Keyboard",
      "apps.channels": "Streaming Channels",
      "apps.installed": "Installed Media Apps",
      "gp.addBtn": "+ Add Key",
      "gp.gyroOff": "Gyro: Off",
      "gp.gyroOn": "Gyro: On",
      "gp.edit": "Customize",
      "gp.doneEdit": "Done",
      "gp.presets": "Presets",
      "gp.menu": "Menu",
      "gp.home": "Home",
      "ai.loading": "Reading Cora status…",
      "ai.tvHud": "📺 TV Overlay",
      "ai.watchAlong": "🍿 Watch Along",
      "ai.configKey": "🔑 API Key",
      "ai.empty": "Type or dictate commands to ask Cora to search movies, switch channels, or control playback.",
      "ai.placeholder": "Ask Cora anything…",
      "ai.send": "Send",
      "voice.listening": "Listening…",
      "voice.hint": "Release to send · Slide up to cancel",
      "search.title": "Search & Text Input",
      "search.done": "Done",
      "search.placeholder": "Title, keyword, or URL…",
      "search.search": "🔍 Search TV",
      "search.type": "⌨️ Type on Host",
      "search.url": "🌐 Open URL",
      "power.title": "Host Power & Display",
      "power.cancel": "Cancel",
      "device.title": "Connect & Switch TV",
      "device.close": "Close",
      "device.scan": "📡 Scan LAN for CoraOS",
      "device.connect": "Connect",
      "gp.settingsTitle": "Controller & Touch Settings",
      "oobe.openBtn": "📶 Setup TV Wi-Fi & AI Key",
      "oobe.title": "TV Onboarding: Wi-Fi & AI Key",
      "oobe.wifiTitle": "1. TV Wi-Fi Setup",
      "oobe.scanWifi": "Scan Wi-Fi",
      "oobe.ssidPlaceholder": "Enter or pick Wi-Fi SSID",
      "oobe.passPlaceholder": "Wi-Fi password (blank if open)",
      "oobe.connectWifi": "Connect TV to Wi-Fi",
      "oobe.aiTitle": "2. Sync LLM API Key",
      "oobe.saveAi": "Save & Sync to TV",
      "oobe.testAi": "Test Connection"
    },
    ja: {
      "top.connecting": "CoraOS に接続中…",
      "top.connected": "CoraOS 接続済み",
      "top.reconnecting": "再接続中…",
      "top.searching": "ネットワーク上の TV を検索中…",
      "top.locked": "🔒 ホストロック中",
      "top.desktop": "CoraOS ホーム",
      "top.unlock": "🔓 ホストがロックされています · タップで解除",
      "tab.remote": "リモコン",
      "tab.ai": "✦ Cora",
      "tab.gamepad": "ゲームパッド",
      "tab.trackpad": "トラックパッド",
      "tab.apps": "チャンネル",
      "remote.padHint": "スワイプで移動 · タップで決定",
      "remote.padHintMedia": "下スワイプでエピソード · 左右シーク · 長押し2倍速",
      "remote.wheel": "スクロール",
      "remote.voiceHold": "長押しで話す · Cora",
      "remote.voiceTap": "タップして話す · Cora",
      "remote.voiceListening": "聞き取り中…",
      "remote.back": "戻る",
      "remote.home": "ホーム",
      "remote.playPause": "再生/一時停止",
      "remote.mute": "消音",
      "remote.muted": "消音中",
      "tp.title": "精密トラックパッド",
      "tp.sub": "1本指でカーソル · タップでクリック · 2本指スクロール",
      "tp.left": "左クリック",
      "tp.double": "ダブルクリック",
      "tp.right": "右クリック",
      "tp.back": "Esc 戻る",
      "tp.webBack": "⌘[ 戻る",
      "tp.space": "一時停止",
      "tp.kb": "⌨️ キーボード",
      "apps.channels": "配信チャンネル",
      "apps.installed": "インストール済みアプリ",
      "gp.addBtn": "+ キー追加",
      "gp.gyroOff": "ジャイロ:オフ",
      "gp.gyroOn": "ジャイロ:オン",
      "gp.edit": "キー配置",
      "gp.doneEdit": "完了",
      "gp.presets": "プリセット",
      "gp.menu": "メニュー",
      "gp.home": "ホーム",
      "ai.loading": "Cora の状態を取得中…",
      "ai.tvHud": "📺 TV 表示",
      "ai.watchAlong": "🍿 同時視聴",
      "ai.configKey": "🔑 Key 設定",
      "ai.empty": "音声またはテキストで Cora に映画検索やアプリ操作を頼めます。",
      "ai.placeholder": "Cora に話しかける…",
      "ai.send": "送信",
      "voice.listening": "聞き取り中…",
      "voice.hint": "離して送信 · 上にスワイプで取消",
      "search.title": "検索とテキスト入力",
      "search.done": "完了",
      "search.placeholder": "タイトル / キーワードまたは URL…",
      "search.search": "🔍 TV 検索",
      "search.type": "⌨️ 直接入力",
      "search.url": "🌐 URL を開く",
      "power.title": "電源とディスプレイ",
      "power.cancel": "キャンセル",
      "device.title": "TV の接続と切替",
      "device.close": "閉じる",
      "device.scan": "📡 LAN 内の TV をスキャン",
      "device.connect": "接続",
      "gp.settingsTitle": "コントローラーとタッチ設定",
      "oobe.openBtn": "📶 TV の Wi-Fi と AI Key を設定",
      "oobe.title": "初期設定：Wi-Fi と AI Key 同期",
      "oobe.wifiTitle": "1. TV Wi-Fi 設定",
      "oobe.scanWifi": "Wi-Fi スキャン",
      "oobe.ssidPlaceholder": "Wi-Fi 名 (SSID) を入力または選択",
      "oobe.passPlaceholder": "Wi-Fi パスワード（開放時は空欄）",
      "oobe.connectWifi": "Wi-Fi に接続",
      "oobe.aiTitle": "2. LLM API Key 同期",
      "oobe.saveAi": "保存して TV に同期",
      "oobe.testAi": "接続テスト"
    }
  };

  const BADGE = {
    auto: "AUTO",
    "zh-CN": "简",
    "zh-TW": "繁",
    en: "EN",
    ja: "日"
  };

  let hostLocale = null;
  let manualSetting = localStorage.getItem(LANG_KEY) || "auto";
  if (!SUPPORTED.includes(manualSetting)) manualSetting = "auto";

  function resolveLocale() {
    if (manualSetting !== "auto" && DICT[manualSetting]) return manualSetting;
    if (hostLocale && DICT[hostLocale]) return hostLocale;
    const nav = String(navigator.language || "zh-CN").toLowerCase();
    if (nav.startsWith("zh-tw") || nav.startsWith("zh-hk") || nav.includes("hant")) return "zh-TW";
    if (nav.startsWith("zh")) return "zh-CN";
    if (nav.startsWith("ja")) return "ja";
    return "en";
  }

  function t(key) {
    const loc = resolveLocale();
    return (DICT[loc] && DICT[loc][key]) || DICT["zh-CN"][key] || key;
  }

  function applyDomTranslations() {
    const loc = resolveLocale();
    document.documentElement.lang = loc;
    document.querySelectorAll("[data-i18n]").forEach((el) => {
      const k = el.getAttribute("data-i18n");
      if (k) el.textContent = t(k);
    });
    document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
      const k = el.getAttribute("data-i18n-placeholder");
      if (k) el.setAttribute("placeholder", t(k));
    });
    const langBtn = document.getElementById("btn-lang-cycle");
    if (langBtn) {
      langBtn.textContent = manualSetting === "auto" ? BADGE[loc] || "AUTO" : BADGE[manualSetting] || loc;
      langBtn.title = `Language: ${loc}`;
    }
  }

  window.CoraRemoteI18n = {
    t,
    getLocale: resolveLocale,
    setHostLocale(loc) {
      if (loc && DICT[loc] && hostLocale !== loc) {
        hostLocale = loc;
        if (manualSetting === "auto") applyDomTranslations();
      }
    },
    cycleLanguage() {
      const order = ["zh-CN", "zh-TW", "en", "ja", "auto"];
      const idx = order.indexOf(manualSetting);
      manualSetting = order[(idx + 1) % order.length];
      localStorage.setItem(LANG_KEY, manualSetting);
      applyDomTranslations();
      return resolveLocale();
    },
    applyDomTranslations
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", applyDomTranslations);
  } else {
    applyDomTranslations();
  }
})();
