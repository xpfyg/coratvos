/* ==========================================================================
   CoraAdapterKit — CoraOS Cinema Noir Glass Web Adapter Framework
   ========================================================================== */
(function () {
  if (window.CoraAdapterKit) return;

  const Core = window.CoraCore || window.MacTVCore;
  if (!Core) return;

  function escapeHTML(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  class StreamingAdapterRuntime {
    constructor(spec) {
      this.spec = spec;
      this.activeTab = spec.tabs?.[0]?.id || "home";
      this.searchKeyword = "";
      this.page = 1;
      this.heroItems = [];
      this.heroIndex = 0;
      this.heroTimer = null;
      this.rowColMemory = new Map();
      this.currentProfile = { loggedIn: false };

      // Login / Account modal state
      this.loginModalOpen = false;
      this.loginPollTimer = null;
      this.activeQRCodeKey = "";
      this.lastFocusBeforeModal = null;

      // Cinema Player state
      this.osdHideTimer = null;
      this.drawerOpen = false;
      this.drawerTab = "related";
      this.playerExtras = { title: "", subtitle: "", badges: [], episodes: [], related: [] };
      this.currentRenderedItems = [];
      this.lastPathname = "";
      this.curtainHideTimer = null;
    }

    start() {
      Core.setManageOwnHistory(true);
      document.documentElement.style.setProperty("--atv-accent", this.spec.brand?.accent || "#fb7299");
      this.bindFocusBackdropSync();
      this.bindRemoteCommands();
      this.bindAIHandler();
      this.bindKeyboardFallback();
      this.evaluateCurrentRoute();

      // Watch SPA URL transitions (history.pushState / replaceState / popstate)
      setInterval(() => {
        const cur = location.pathname + location.search;
        if (cur !== this.lastPathname) {
          this.evaluateCurrentRoute();
        }
      }, 320);

      // Periodic player & browse telemetry sync to Mac & iPhone
      setInterval(() => this.reportTelemetry(), 600);
    }

    get storageKey() {
      return `mactv_state_${this.spec.id}`;
    }

    get browseCacheKey() {
      return `cora_browse_cache_${this.spec.id}`;
    }

    get transitionStorageKey() {
      return `cora_transition_payload_${this.spec.id}`;
    }

    saveNavigationSnapshot() {
      try {
        const focused = Core.getCurrentFocused();
        sessionStorage.setItem(
          this.storageKey,
          JSON.stringify({
            activeTab: this.activeTab,
            searchKeyword: this.searchKeyword,
            page: this.page,
            row: focused?.dataset?.tvRow ? Number(focused.dataset.tvRow) : 1,
            col: focused?.dataset?.tvCol ? Number(focused.dataset.tvCol) : 0
          })
        );
      } catch (_) {}
    }

    consumeNavigationSnapshot() {
      try {
        const raw = sessionStorage.getItem(this.storageKey);
        if (!raw) return null;
        return JSON.parse(raw);
      } catch (_) {
        return null;
      }
    }

    saveBrowseCache(tabId, keyword, page, data) {
      try {
        sessionStorage.setItem(
          this.browseCacheKey,
          JSON.stringify({
            activeTab: tabId,
            searchKeyword: keyword,
            page,
            data,
            ts: Date.now()
          })
        );
      } catch (_) {}
    }

    readBrowseCache(tabId, keyword) {
      try {
        const raw = sessionStorage.getItem(this.browseCacheKey);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || parsed.activeTab !== tabId || (parsed.searchKeyword || "") !== (keyword || "")) return null;
        if (Date.now() - (parsed.ts || 0) > 5 * 60 * 1000) return null;
        return parsed;
      } catch (_) {
        return null;
      }
    }

    clearBrowseCache() {
      try {
        sessionStorage.removeItem(this.browseCacheKey);
      } catch (_) {}
    }

    showTransitionCurtain(payload = {}) {
      let curtain = document.getElementById("cora-tv-curtain");
      if (!curtain && document.body) {
        curtain = document.createElement("div");
        curtain.id = "cora-tv-curtain";
        curtain.innerHTML = `
          <img class="atv-curtain-bg" referrerpolicy="no-referrer" alt="" />
          <div class="atv-curtain-scrim"></div>
          <div class="atv-curtain-center">
            <div class="atv-curtain-spinner"></div>
            <div class="atv-curtain-title" id="cora-curtain-title"></div>
            <div class="atv-curtain-sub" id="cora-curtain-sub"></div>
          </div>
        `;
        document.body.appendChild(curtain);
      }
      if (!curtain) return;
      const bg = curtain.querySelector(".atv-curtain-bg");
      const tit = curtain.querySelector("#cora-curtain-title");
      const sub = curtain.querySelector("#cora-curtain-sub");
      if (bg && payload.backdrop) {
        bg.src = payload.backdrop;
        bg.classList.add("has-img");
      } else if (bg) {
        bg.classList.remove("has-img");
      }
      if (tit) tit.textContent = payload.title || "正在进入影院播放";
      if (sub) sub.textContent = payload.subtitle || (this.spec.brand?.name || "");
      curtain.classList.remove("hidden", "fade-out");
      clearTimeout(this.curtainHideTimer);
    }

    hideTransitionCurtain(delayMs = 80) {
      const curtain = document.getElementById("cora-tv-curtain");
      if (!curtain) return;
      clearTimeout(this.curtainHideTimer);
      this.curtainHideTimer = setTimeout(() => {
        curtain.classList.add("fade-out");
        setTimeout(() => {
          curtain.classList.add("hidden");
        }, 320);
      }, delayMs);
    }

    evaluateCurrentRoute() {
      this.lastPathname = location.pathname + location.search;
      const route = this.spec.detectRoute ? this.spec.detectRoute(location) : "browse";

      if (route === "play") {
        document.documentElement.classList.add("cora-tv-isolated", "cora-tv-cinema");
        document.documentElement.classList.remove("cora-tv-browse");
        let payload = null;
        try {
          const raw = sessionStorage.getItem(this.transitionStorageKey);
          if (raw) {
            payload = JSON.parse(raw);
            sessionStorage.removeItem(this.transitionStorageKey);
          }
        } catch (_) {}
        if (payload) {
          this.showTransitionCurtain(payload);
        }
        this.closeLoginModal(false);
        this.unmountBrowseShell();
        this.mountCinemaPlayer();
      } else {
        document.documentElement.classList.add("cora-tv-isolated", "cora-tv-browse");
        document.documentElement.classList.remove("cora-tv-cinema");
        this.hideTransitionCurtain(0);
        this.unmountCinemaPlayer();
        this.mountBrowseShell();
      }
    }

    // ========================================================================
    // PART A: BROWSE SHELL (Hero + Shelves + Grid + Search + QR Login Modal)
    // ========================================================================
    mountBrowseShell() {
      if (!this.loginModalOpen) {
        Core.setFocusScope("#mactv-atv-shell");
      }
      let shell = document.getElementById("mactv-atv-shell");
      const isFirstMount = !shell;

      if (!shell) {
        shell = document.createElement("div");
        shell.id = "mactv-atv-shell";
        const tabsHTML = [
          ...(this.spec.tabs || []),
          { id: "search", label: "搜索" }
        ]
          .map(
            (t, idx) => `
            <button class="atv-nav-pill atv-focus-custom"
                    type="button"
                    aria-label="${escapeHTML(t.label)}"
                    data-tv-focusable="true"
                    data-tv-row="0"
                    data-tv-col="${idx}"
                    data-tab-id="${t.id}">
              ${escapeHTML(t.label)}
            </button>
          `
          )
          .join("");

        const brandBadge = this.spec.brand?.badge
          ? `<span class="atv-brand-plus">${escapeHTML(this.spec.brand.badge)}</span>`
          : "";

        shell.innerHTML = `
          <div class="atv-backdrop-stage" id="atv-backdrop-stage">
            <img class="atv-backdrop-img active" id="atv-bg-a" referrerpolicy="no-referrer" alt="" />
            <img class="atv-backdrop-img" id="atv-bg-b" referrerpolicy="no-referrer" alt="" />
            <div class="atv-backdrop-scrim"></div>
          </div>

          <header class="atv-top-bar">
            <div class="atv-brand-lockup">
              <span class="atv-brand-dot"></span>
              <span class="atv-brand-name">${escapeHTML(this.spec.brand?.name || "CoraOS")}</span>
              ${brandBadge}
            </div>

            <nav class="atv-nav-capsule" id="atv-nav-capsule">
              ${tabsHTML}
            </nav>

            <button class="atv-account-pill atv-focus-custom"
                    type="button"
                    id="atv-account-btn"
                    aria-label="扫码登录账号"
                    data-tv-focusable="true"
                    data-tv-row="0"
                    data-tv-col="99">
              <span class="atv-btn-ico">${Core.icon("qr")}</span>
              <span id="atv-account-label">扫码登录</span>
            </button>
          </header>

          <main class="atv-main-scroller" id="atv-main-scroller">
            <div id="atv-stage-body"></div>
          </main>
        `;
        document.body.appendChild(shell);

        shell.querySelectorAll(".atv-nav-pill").forEach((btn) => {
          btn.addEventListener("click", () => {
            const tabId = btn.dataset.tabId;
            if (tabId === "search" && !this.searchKeyword) {
              this.switchTab("search", "");
            } else {
              this.switchTab(tabId, "");
            }
          });
        });

        shell.querySelector("#atv-account-btn").addEventListener("click", () => {
          if (this.currentProfile?.loggedIn) {
            this.openAccountModal();
          } else {
            this.openLoginModal();
          }
        });

        this.refreshUserProfile();
      } else {
        shell.classList.remove("hidden");
      }

      if (isFirstMount) {
        const pendingSearch = sessionStorage.getItem(`mactv_pending_search_${this.spec.id}`);
        const pendingTab = sessionStorage.getItem(`mactv_pending_tab_${this.spec.id}`);
        const saved = this.consumeNavigationSnapshot();

        if (pendingSearch) {
          sessionStorage.removeItem(`mactv_pending_search_${this.spec.id}`);
          this.switchTab("search", pendingSearch);
        } else if (pendingTab) {
          sessionStorage.removeItem(`mactv_pending_tab_${this.spec.id}`);
          this.switchTab(pendingTab, "");
        } else if (saved && saved.activeTab) {
          const cached = this.readBrowseCache(saved.activeTab, saved.searchKeyword || "");
          if (cached && cached.data) {
            this.activeTab = saved.activeTab;
            this.searchKeyword = saved.searchKeyword || "";
            this.page = cached.page || saved.page || 1;
            document.querySelectorAll("#atv-nav-capsule .atv-nav-pill").forEach((b) => {
              b.classList.toggle("active", b.dataset.tabId === this.activeTab);
            });
            const body = document.getElementById("atv-stage-body");
            if (body) {
              this.renderBrowseData(body, cached.data, saved);
            }
          } else {
            this.switchTab(saved.activeTab, saved.searchKeyword || "", saved);
          }
        } else {
          this.switchTab(this.activeTab, "");
        }
      }

      if (typeof this.spec.onBrowseMounted === "function") {
        this.spec.onBrowseMounted(this);
      }
    }

    unmountBrowseShell() {
      clearInterval(this.heroTimer);
      const shell = document.getElementById("mactv-atv-shell");
      if (shell) shell.classList.add("hidden");
    }

    // -----------------------------------------------------------------------
    // Native TV QR Code Login & Account Management Sheet (No Raw Webpage!)
    // -----------------------------------------------------------------------
    ensureLoginModalEl() {
      let modal = document.getElementById("atv-login-modal");
      if (!modal) {
        modal = document.createElement("div");
        modal.id = "atv-login-modal";
        modal.className = "atv-modal-backdrop hidden";
        document.body.appendChild(modal);
      }
      return modal;
    }

    openLoginModal() {
      if (!this.spec.auth?.generateQR) {
        Core.showOSD("user", "当前频道暂不支持内置扫码登录");
        return;
      }
      this.lastFocusBeforeModal = Core.getCurrentFocused();
      this.loginModalOpen = true;
      clearInterval(this.loginPollTimer);

      const modal = this.ensureLoginModalEl();
      modal.classList.remove("hidden");
      modal.innerHTML = `
        <div class="atv-login-sheet" role="dialog" aria-modal="true" aria-label="扫码登录">
          <div class="atv-qr-panel">
            <div class="atv-qr-box" id="atv-qr-box">
              <div class="atv-qr-loading">正在生成二维码…</div>
            </div>
            <div class="atv-qr-expired hidden" id="atv-qr-expired">
              <span>二维码已失效</span>
            </div>
          </div>

          <div class="atv-login-info">
            <div class="atv-login-eyebrow">${escapeHTML(this.spec.brand?.name || "")} 账号授权</div>
            <h2 class="atv-login-title">手机扫码登录</h2>
            <p class="atv-login-desc">打开手机端 App，扫描左侧二维码即可同步关注动态、观看历史与高码率画质，全程保留大屏影院体验。</p>
            <div class="atv-login-status" id="atv-login-status">
              <span class="atv-status-dot"></span>
              <span id="atv-login-status-text">正在获取安全登录码…</span>
            </div>
            <div class="atv-login-actions">
              <button class="atv-cta-btn primary atv-focus-custom"
                      type="button"
                      id="atv-qr-refresh-btn"
                      aria-label="刷新二维码"
                      data-tv-focusable="true"
                      data-tv-default="true">
                <span class="atv-btn-ico">${Core.icon("refresh")}</span>
                <span>刷新二维码</span>
              </button>
              <button class="atv-cta-btn atv-focus-custom"
                      type="button"
                      id="atv-qr-close-btn"
                      aria-label="关闭扫码登录"
                      data-tv-focusable="true">
                <span>返回</span>
              </button>
            </div>
          </div>
        </div>
      `;

      modal.addEventListener("click", (e) => {
        if (e.target === modal) this.closeLoginModal();
      });
      modal.querySelector("#atv-qr-refresh-btn")?.addEventListener("click", () => {
        void this.loadLoginQR();
      });
      modal.querySelector("#atv-qr-close-btn")?.addEventListener("click", () => {
        this.closeLoginModal();
      });

      Core.setFocusScope("#atv-login-modal");
      setTimeout(() => {
        const btn = modal.querySelector("#atv-qr-close-btn") || modal.querySelector("#atv-qr-refresh-btn");
        if (btn) Core.setFocus(btn, false);
      }, 40);

      void this.loadLoginQR();
    }

    async loadLoginQR() {
      clearInterval(this.loginPollTimer);
      const box = document.getElementById("atv-qr-box");
      const expiredMask = document.getElementById("atv-qr-expired");
      const statusText = document.getElementById("atv-login-status-text");
      const statusPill = document.getElementById("atv-login-status");

      if (expiredMask) expiredMask.classList.add("hidden");
      if (statusPill) statusPill.classList.remove("is-scanned", "is-error");
      if (statusText) statusText.textContent = "正在获取二维码…";
      if (box) box.innerHTML = `<div class="atv-qr-loading">正在获取二维码…</div>`;

      try {
        const res = await this.spec.auth.generateQR();
        if (!this.loginModalOpen) return;
        if (!res?.ok || !res.url || !res.qrcodeKey) {
          if (statusPill) statusPill.classList.add("is-error");
          if (statusText) statusText.textContent = res?.error || "二维码获取失败，请点击刷新重试";
          if (box) box.innerHTML = `<div class="atv-qr-loading">获取失败</div>`;
          return;
        }
        this.activeQRCodeKey = res.qrcodeKey;
        if (box) box.innerHTML = Core.renderQRCodeSVG(res.url, "atv-qr-svg");
        if (statusText) statusText.textContent = "请使用手机端扫码登录";
        this.startQRPolling(res.qrcodeKey);
      } catch (err) {
        if (!this.loginModalOpen) return;
        if (statusPill) statusPill.classList.add("is-error");
        if (statusText) statusText.textContent = "网络异常，请点击刷新重试";
      }
    }

    startQRPolling(qrcodeKey) {
      clearInterval(this.loginPollTimer);
      this.loginPollTimer = setInterval(async () => {
        if (!this.loginModalOpen || this.activeQRCodeKey !== qrcodeKey) {
          clearInterval(this.loginPollTimer);
          return;
        }
        try {
          const poll = await this.spec.auth.pollQR(qrcodeKey);
          if (!this.loginModalOpen || this.activeQRCodeKey !== qrcodeKey) return;
          const statusText = document.getElementById("atv-login-status-text");
          const statusPill = document.getElementById("atv-login-status");
          const expiredMask = document.getElementById("atv-qr-expired");

          if (poll?.code === 0) {
            clearInterval(this.loginPollTimer);
            this.clearBrowseCache();
            this.closeLoginModal();
            await this.refreshUserProfile();
            this.spec.onAuthChanged?.(this.currentProfile);
            Core.showOSD("check", "登录成功", "已同步关注动态与观看记录");
            await this.reloadCurrentTabContent();
          } else if (poll?.code === 86090) {
            if (statusPill) statusPill.classList.add("is-scanned");
            if (statusText) statusText.textContent = "已扫码，请在手机端点击确认登录";
          } else if (poll?.code === 86038) {
            clearInterval(this.loginPollTimer);
            if (statusPill) statusPill.classList.add("is-error");
            if (statusText) statusText.textContent = "二维码已过期，请刷新后重扫";
            if (expiredMask) expiredMask.classList.remove("hidden");
            const refreshBtn = document.getElementById("atv-qr-refresh-btn");
            if (refreshBtn) Core.setFocus(refreshBtn, false);
          } else if (poll?.code === 86101) {
            if (statusText) statusText.textContent = "等待手机扫码…";
          }
        } catch (_) {}
      }, 1800);
    }

    openAccountModal() {
      this.lastFocusBeforeModal = Core.getCurrentFocused();
      this.loginModalOpen = true;
      clearInterval(this.loginPollTimer);

      const p = this.currentProfile || { name: "已登录用户" };
      const modal = this.ensureLoginModalEl();
      modal.classList.remove("hidden");
      modal.innerHTML = `
        <div class="atv-login-sheet is-account" role="dialog" aria-modal="true" aria-label="账号管理">
          <div class="atv-account-card">
            ${
              p.avatar
                ? `<img class="atv-account-card-avatar" src="${escapeHTML(p.avatar)}" referrerpolicy="no-referrer" alt="" />`
                : `<div class="atv-account-card-fallback">${Core.icon("user")}</div>`
            }
            <div class="atv-account-card-name">${escapeHTML(p.name || "已登录")}</div>
            ${p.vipLabel ? `<span class="atv-vip-tag">${escapeHTML(p.vipLabel)}</span>` : `<span class="atv-login-eyebrow">已同步当前账号</span>`}
          </div>

          <div class="atv-login-info">
            <div class="atv-login-eyebrow">账号与登录状态</div>
            <h2 class="atv-login-title">当前已登录 ${escapeHTML(p.name || "")}</h2>
            <p class="atv-login-desc">可直接切换其他账号扫码登录，或退出当前账号登录态。</p>
            <div class="atv-login-actions">
              <button class="atv-cta-btn primary atv-focus-custom"
                      type="button"
                      id="atv-acc-switch-btn"
                      aria-label="重新扫码切换账号"
                      data-tv-focusable="true">
                <span class="atv-btn-ico">${Core.icon("qr")}</span>
                <span>切换账号</span>
              </button>
              <button class="atv-cta-btn atv-focus-custom"
                      type="button"
                      id="atv-acc-logout-btn"
                      aria-label="退出登录"
                      data-tv-focusable="true">
                <span class="atv-btn-ico">${Core.icon("logout")}</span>
                <span>退出登录</span>
              </button>
              <button class="atv-cta-btn atv-focus-custom"
                      type="button"
                      id="atv-acc-close-btn"
                      aria-label="返回"
                      data-tv-focusable="true"
                      data-tv-default="true">
                <span>返回</span>
              </button>
            </div>
          </div>
        </div>
      `;

      modal.querySelector("#atv-acc-switch-btn")?.addEventListener("click", () => {
        this.openLoginModal();
      });
      modal.querySelector("#atv-acc-logout-btn")?.addEventListener("click", async () => {
        try {
          await this.spec.auth?.logout?.();
        } catch (_) {}
        this.clearBrowseCache();
        this.closeLoginModal();
        await this.refreshUserProfile();
        this.spec.onAuthChanged?.(this.currentProfile);
        Core.showOSD("logout", "已退出当前账号");
        await this.reloadCurrentTabContent();
      });
      modal.querySelector("#atv-acc-close-btn")?.addEventListener("click", () => {
        this.closeLoginModal();
      });

      Core.setFocusScope("#atv-login-modal");
      setTimeout(() => {
        const btn = modal.querySelector("#atv-acc-close-btn");
        if (btn) Core.setFocus(btn, false);
      }, 40);
    }

    closeLoginModal(restoreFocus = true) {
      clearInterval(this.loginPollTimer);
      this.activeQRCodeKey = "";
      if (!this.loginModalOpen) return;
      this.loginModalOpen = false;
      const modal = document.getElementById("atv-login-modal");
      if (modal) modal.classList.add("hidden");

      const route = this.spec.detectRoute ? this.spec.detectRoute(location) : "browse";
      if (route === "browse") {
        const customScope = typeof this.spec.getActiveFocusScope === "function" ? this.spec.getActiveFocusScope() : null;
        Core.setFocusScope(customScope || "#mactv-atv-shell");
        if (restoreFocus) {
          const fallback = document.getElementById("atv-account-btn");
          const target =
            this.lastFocusBeforeModal && document.body.contains(this.lastFocusBeforeModal)
              ? this.lastFocusBeforeModal
              : customScope
                ? document.querySelector(`${customScope} [data-tv-focusable]`)
                : fallback;
          if (target) setTimeout(() => Core.setFocus(target, false), 30);
        }
      }
      this.lastFocusBeforeModal = null;
    }

    async refreshUserProfile() {
      if (typeof this.spec.getUserProfile !== "function") return;
      try {
        const profile = await this.spec.getUserProfile();
        this.currentProfile = profile || { loggedIn: false };
        const btn = document.getElementById("atv-account-btn");
        if (!btn || !profile) return;
        if (profile.loggedIn) {
          btn.setAttribute("aria-label", `账号 ${profile.name || "已登录"}`);
          btn.innerHTML = `
            ${profile.avatar ? `<img class="atv-account-avatar" src="${escapeHTML(profile.avatar)}" referrerpolicy="no-referrer" alt="" />` : ""}
            <span>${escapeHTML(profile.name || "已登录")}</span>
            ${profile.vipLabel ? `<span class="atv-vip-tag">${escapeHTML(profile.vipLabel)}</span>` : ""}
          `;
        } else {
          btn.setAttribute("aria-label", "扫码登录");
          btn.innerHTML = `<span class="atv-btn-ico">${Core.icon("qr")}</span><span>扫码登录</span>`;
        }
      } catch (_) {}
    }

    crossfadeBackdrop(imageUrl, dimmed = false) {
      const stage = document.getElementById("atv-backdrop-stage");
      const imgA = document.getElementById("atv-bg-a");
      const imgB = document.getElementById("atv-bg-b");
      if (!stage || !imgA || !imgB) return;

      stage.classList.toggle("dimmed", !!dimmed);
      if (!imageUrl) return;

      const activeImg = imgA.classList.contains("active") ? imgA : imgB;
      const nextImg = activeImg === imgA ? imgB : imgA;
      if (activeImg.dataset.src === imageUrl) return;

      nextImg.dataset.src = imageUrl;
      nextImg.onload = () => {
        nextImg.classList.add("active");
        activeImg.classList.remove("active");
      };
      nextImg.src = imageUrl;
    }

    bindFocusBackdropSync() {
      Core.onFocusChange((el) => {
        if (!el) return;
        if (el.dataset.tvRow !== undefined && el.dataset.tvCol !== undefined) {
          this.rowColMemory.set(Number(el.dataset.tvRow), Number(el.dataset.tvCol));
        }
        const shell = document.getElementById("mactv-atv-shell");
        if (!shell || shell.classList.contains("hidden")) return;

        const row = Number(el.dataset.tvRow ?? 0);
        if (row <= 1 && this.heroItems[this.heroIndex]) {
          this.crossfadeBackdrop(this.heroItems[this.heroIndex].backdrop || this.heroItems[this.heroIndex].cover, false);
        } else if (el.dataset.backdrop) {
          this.crossfadeBackdrop(el.dataset.backdrop, true);
        }
      });
    }

    async switchTab(tabId, keyword = "", restorePos = null) {
      this.activeTab = tabId;
      this.searchKeyword = keyword;
      this.page = 1;
      this.rowColMemory.clear();
      clearInterval(this.heroTimer);

      document.querySelectorAll("#atv-nav-capsule .atv-nav-pill").forEach((b) => {
        b.classList.toggle("active", b.dataset.tabId === tabId);
      });

      const body = document.getElementById("atv-stage-body");
      const scroller = document.getElementById("atv-main-scroller");
      if (!body) return;
      if (scroller) scroller.scrollTop = 0;

      if (tabId === "search" && !keyword) {
        this.renderSearchPrompt(body);
        return;
      }

      body.innerHTML = `<div class="atv-grid-page"><div class="atv-empty-state">正在加载内容…</div></div>`;

      try {
        let data;
        if (tabId === "search") {
          data = await this.spec.search(keyword, { page: this.page });
          data.heading = `“${keyword}” 的搜索结果`;
        } else {
          data = await this.spec.loadTab(tabId, { page: this.page });
        }
        this.saveBrowseCache(tabId, keyword, this.page, data);
        this.renderBrowseData(body, data, restorePos);
      } catch (err) {
        body.innerHTML = `<div class="atv-grid-page"><div class="atv-empty-state">内容加载失败，请稍后重试</div></div>`;
      }
    }

    renderSearchPrompt(container) {
      this.crossfadeBackdrop("", true);
      container.innerHTML = `
        <div class="atv-grid-page">
          <h1 class="atv-grid-heading">搜索 ${escapeHTML(this.spec.brand?.name || "")}</h1>
          <div class="atv-search-bar">
            <span class="atv-btn-ico">${Core.icon("search")}</span>
            <input class="atv-search-input"
                   id="atv-inline-search-input"
                   aria-label="搜索关键词"
                   data-tv-focusable="true"
                   data-tv-row="1"
                   data-tv-col="0"
                   data-tv-default="true"
                   placeholder="输入视频、UP主或番剧关键词回车…" />
          </div>
          <div class="atv-empty-state atv-search-tip">
            可使用手机遥控器语音/键盘搜索，或直接在此输入并按回车。
          </div>
        </div>
      `;
      const input = document.getElementById("atv-inline-search-input");
      if (input) {
        input.addEventListener("keydown", (e) => {
          if (e.key === "Enter" && input.value.trim()) {
            this.switchTab("search", input.value.trim());
          }
        });
        setTimeout(() => Core.setFocus(input, false), 50);
      }
    }

    renderBrowseData(container, data, restorePos = null) {
      const hasHero = Array.isArray(data.heroItems) && data.heroItems.length > 0;
      const hasShelves = Array.isArray(data.shelves) && data.shelves.length > 0;
      const collected = [];
      for (const h of data.heroItems || []) {
        if (h?.url) collected.push({ id: h.id || "", title: h.title || "", subtitle: h.subtitle || h.author || "", duration: h.duration || "", url: h.url });
      }
      for (const sh of data.shelves || []) {
        for (const it of sh.items || []) {
          if (it?.url) collected.push({ id: it.id || "", title: it.title || "", subtitle: it.subtitle || "", duration: it.duration || "", url: it.url });
        }
      }
      for (const it of data.gridItems || []) {
        if (it?.url) collected.push({ id: it.id || "", title: it.title || "", subtitle: it.subtitle || "", duration: it.duration || "", url: it.url });
      }
      this.currentRenderedItems = collected;

      if (hasHero || hasShelves) {
        this.heroItems = data.heroItems || [];
        this.heroIndex = 0;

        let nextRow = 1;
        let heroHTML = "";
        if (hasHero) {
          const hasDetailHook = typeof this.spec.onOpenItem === "function";
          heroHTML = `
            <section class="atv-hero-section" id="atv-hero-section">
              <div class="atv-hero-content" id="atv-hero-content"></div>
              <div class="atv-hero-actions-row">
                <div class="atv-hero-buttons">
                  <button class="atv-cta-btn primary atv-focus-custom"
                          type="button"
                          id="atv-hero-play-btn"
                          aria-label="立即播放焦点视频"
                          data-tv-focusable="true"
                          data-tv-default="true"
                          data-tv-row="1"
                          data-tv-col="0">
                    <span class="atv-btn-ico">${Core.icon("play")}</span>
                    <span>立即播放</span>
                  </button>
                  ${
                    hasDetailHook
                      ? `<button class="atv-cta-btn atv-focus-custom"
                          type="button"
                          id="atv-hero-detail-btn"
                          aria-label="详情与三连"
                          data-tv-focusable="true"
                          data-tv-row="1"
                          data-tv-col="1">
                    <span class="atv-btn-ico">${Core.icon("sparkles")}</span>
                    <span>详情与三连</span>
                  </button>`
                      : ""
                  }
                  <button class="atv-cta-btn atv-focus-custom"
                          type="button"
                          id="atv-hero-next-btn"
                          aria-label="切换焦点海报"
                          data-tv-focusable="true"
                          data-tv-row="1"
                          data-tv-col="${hasDetailHook ? 2 : 1}">
                    <span class="atv-btn-ico">${Core.icon("sparkles")}</span>
                    <span>下一张焦点</span>
                  </button>
                  <button class="atv-cta-btn atv-focus-custom"
                          type="button"
                          id="atv-hero-refresh-btn"
                          aria-label="换一批推荐"
                          data-tv-focusable="true"
                          data-tv-row="1"
                          data-tv-col="${hasDetailHook ? 3 : 2}">
                    <span class="atv-btn-ico">${Core.icon("refresh")}</span>
                    <span>换一批推荐</span>
                  </button>
                </div>
                <div class="atv-hero-dots" id="atv-hero-dots"></div>
              </div>
            </section>
          `;
          nextRow = 2;
        }

        const shelvesHTML = (data.shelves || [])
          .map((shelf) => {
            const rowIdx = nextRow++;
            const isPoster = shelf.cardAspect === "2:3";
            const cards = (shelf.items || [])
              .map((item, colIdx) => this.buildCardHTML(item, rowIdx, colIdx, isPoster))
              .join("");
            return `
              <section class="atv-shelf">
                <div class="atv-shelf-header">
                  <h2 class="atv-shelf-title">${escapeHTML(shelf.title)}</h2>
                  ${shelf.subtitle ? `<span class="atv-shelf-sub">${escapeHTML(shelf.subtitle)}</span>` : ""}
                </div>
                <div class="atv-shelf-track">
                  ${cards}
                </div>
              </section>
            `;
          })
          .join("");

        container.innerHTML = `
          ${heroHTML}
          <div class="atv-shelves-wrap">${shelvesHTML}</div>
        `;

        if (hasHero) {
          this.updateHeroSpotlight(0);
          document.getElementById("atv-hero-play-btn")?.addEventListener("click", () => {
            const item = this.heroItems[this.heroIndex];
            if (item?.url) this.playVideoDirect(item);
          });
          document.getElementById("atv-hero-detail-btn")?.addEventListener("click", () => {
            const item = this.heroItems[this.heroIndex];
            if (item?.url) this.openVideoItem(item);
          });
          document.getElementById("atv-hero-next-btn")?.addEventListener("click", () => {
            this.updateHeroSpotlight((this.heroIndex + 1) % this.heroItems.length);
          });
          document.getElementById("atv-hero-refresh-btn")?.addEventListener("click", () => {
            this.page += 1;
            Core.showOSD("refresh", "正在刷新精选内容");
            this.reloadCurrentTabContent();
          });

          this.heroTimer = setInterval(() => {
            const f = Core.getCurrentFocused();
            if (!this.loginModalOpen && f && Number(f.dataset.tvRow || 0) <= 1 && this.heroItems.length > 1) {
              this.updateHeroSpotlight((this.heroIndex + 1) % this.heroItems.length);
            }
          }, 8000);
        }

        this.bindCardClicks(container);
        this.restoreOrDefaultFocus(container, restorePos);
      } else {
        const items = data.gridItems || [];
        if (items[0]?.cover) {
          this.crossfadeBackdrop(items[0].backdrop || items[0].cover, true);
        }
        const cols = window.innerWidth <= 1440 ? 3 : 4;
        let cardsHTML = "";
        if (items.length) {
          cardsHTML = items
            .map((item, i) => {
              const r = Math.floor(i / cols) + 1;
              const c = i % cols;
              return this.buildCardHTML(item, r, c, item.cardAspect === "2:3", i === 0);
            })
            .join("");
        } else {
          const actionBtn =
            data.emptyAction === "login"
              ? `<button class="atv-cta-btn primary atv-focus-custom"
                         type="button"
                         id="atv-empty-login-btn"
                         aria-label="${escapeHTML(data.emptyActionLabel || "扫码登录")}"
                         data-tv-focusable="true"
                         data-tv-default="true"
                         data-tv-row="1"
                         data-tv-col="0">
                   <span class="atv-btn-ico">${Core.icon("qr")}</span>
                   <span>${escapeHTML(data.emptyActionLabel || "扫码登录")}</span>
                 </button>`
              : "";
          cardsHTML = `
            <div class="atv-empty-state">
              <p>${escapeHTML(data.emptyMessage || "暂无内容")}</p>
              ${actionBtn}
            </div>
          `;
        }

        container.innerHTML = `
          <div class="atv-grid-page">
            <div class="atv-grid-header">
              <h1 class="atv-grid-heading">${escapeHTML(data.heading || this.getTabTitle(this.activeTab))}</h1>
              <button class="atv-cta-btn atv-focus-custom"
                      type="button"
                      id="atv-grid-refresh"
                      aria-label="换一批"
                      data-tv-focusable="true"
                      data-tv-row="0"
                      data-tv-col="50">
                <span class="atv-btn-ico">${Core.icon("refresh")}</span>
                <span>换一批</span>
              </button>
            </div>
            <div class="atv-bento-grid">${cardsHTML}</div>
          </div>
        `;

        document.getElementById("atv-grid-refresh")?.addEventListener("click", () => {
          this.page += 1;
          Core.showOSD("refresh", "正在加载更多内容");
          this.reloadCurrentTabContent();
        });
        document.getElementById("atv-empty-login-btn")?.addEventListener("click", () => {
          this.openLoginModal();
        });

        this.bindCardClicks(container);
        this.restoreOrDefaultFocus(container, restorePos);
      }
    }

    async reloadCurrentTabContent() {
      const body = document.getElementById("atv-stage-body");
      if (!body) return;
      if (this.activeTab === "search" && !this.searchKeyword) return;
      try {
        const data =
          this.activeTab === "search"
            ? await this.spec.search(this.searchKeyword, { page: this.page })
            : await this.spec.loadTab(this.activeTab, { page: this.page });
        if (this.activeTab === "search") data.heading = `“${this.searchKeyword}” 的搜索结果`;
        this.saveBrowseCache(this.activeTab, this.searchKeyword, this.page, data);
        this.renderBrowseData(body, data, null);
      } catch (_) {}
    }

    updateHeroSpotlight(index) {
      if (!this.heroItems.length) return;
      this.heroIndex = (index + this.heroItems.length) % this.heroItems.length;
      const item = this.heroItems[this.heroIndex];
      const content = document.getElementById("atv-hero-content");
      const dots = document.getElementById("atv-hero-dots");

      if (content && item) {
        const badgesHTML = (item.badges || [])
          .map((b) => `<span class="atv-meta-badge">${escapeHTML(b)}</span>`)
          .join("");
        const metaParts = [item.author ? `UP · ${escapeHTML(item.author)}` : "", item.stat ? escapeHTML(item.stat) : "", item.duration ? escapeHTML(item.duration) : ""]
          .filter(Boolean)
          .map((t) => `<span>${t}</span>`)
          .join(`<span>·</span>`);

        content.innerHTML = `
          <div class="atv-hero-eyebrow">
            <span class="atv-hero-eyebrow-dot"></span>
            <span>${escapeHTML(item.eyebrow || `${this.spec.brand?.name || ""} 今日精选`)}</span>
          </div>
          <h1 class="atv-hero-title">${escapeHTML(item.title)}</h1>
          <div class="atv-hero-meta">
            ${badgesHTML}
            ${metaParts}
          </div>
          ${item.desc ? `<p class="atv-hero-desc">${escapeHTML(item.desc)}</p>` : ""}
        `;
      }

      if (dots) {
        dots.innerHTML = this.heroItems
          .map((_, idx) => `<span class="atv-hero-dot ${idx === this.heroIndex ? "active" : ""}"></span>`)
          .join("");
      }

      this.crossfadeBackdrop(item.backdrop || item.cover, false);
    }

    buildCardHTML(item, row, col, isPoster = false, isDefault = false) {
      return `
        <article class="atv-card atv-focus-custom ${isPoster ? "poster-card" : ""}"
                 aria-label="${escapeHTML(item.title || "")}"
                 data-tv-focusable="true"
                 ${isDefault ? 'data-tv-default="true"' : ""}
                 data-tv-row="${row}"
                 data-tv-col="${col}"
                 data-id="${escapeHTML(item.id || "")}"
                 data-url="${escapeHTML(item.url || "")}"
                 data-title="${escapeHTML(item.title || "")}"
                 data-subtitle="${escapeHTML(item.subtitle || item.author || "")}"
                 data-author="${escapeHTML(item.author || item.subtitle || "")}"
                 data-cover="${escapeHTML(item.cover || "")}"
                 data-backdrop="${escapeHTML(item.backdrop || item.cover || "")}"
                 tabindex="0">
          <div class="atv-card-artwork">
            <img src="${escapeHTML(item.cover || "")}" loading="lazy" referrerpolicy="no-referrer" alt="" />
            ${item.topBadge ? `<span class="atv-card-badge-tl">${escapeHTML(item.topBadge)}</span>` : ""}
            ${item.duration ? `<span class="atv-card-badge-br">${escapeHTML(item.duration)}</span>` : ""}
          </div>
          <div class="atv-card-info">
            <div class="atv-card-title">${escapeHTML(item.title)}</div>
            <div class="atv-card-sub">${escapeHTML([item.subtitle, item.stat].filter(Boolean).join(" · "))}</div>
          </div>
        </article>
      `;
    }

    bindCardClicks(container) {
      container.querySelectorAll(".atv-card[data-url]").forEach((card) => {
        card.addEventListener("click", () => {
          const url = card.dataset.url;
          if (!url) return;
          this.openVideoItem({
            id: card.dataset.id || "",
            url,
            title: card.dataset.title || "",
            subtitle: card.dataset.subtitle || "",
            author: card.dataset.author || "",
            cover: card.dataset.cover || "",
            backdrop: card.dataset.backdrop || ""
          });
        });
      });
    }

    playVideoDirect(item) {
      if (!item?.url) return;
      this.saveNavigationSnapshot();
      const payload = {
        title: item.title || "",
        subtitle: item.subtitle || item.author || "",
        backdrop: item.backdrop || item.cover || ""
      };
      try {
        sessionStorage.setItem(this.transitionStorageKey, JSON.stringify(payload));
      } catch (_) {}
      this.showTransitionCurtain(payload);
      requestAnimationFrame(() => {
        location.replace(item.url);
      });
    }

    openVideoItem(item, opts = {}) {
      if (!item?.url) return;
      if (!opts?.directPlay && typeof this.spec.onOpenItem === "function") {
        try {
          if (this.spec.onOpenItem(item, this) === true) return;
        } catch (_) {}
      }
      this.playVideoDirect(item);
    }

    restoreOrDefaultFocus(container, restorePos) {
      setTimeout(() => {
        if (this.loginModalOpen) return;
        if (restorePos && restorePos.row !== undefined) {
          const exact = container.querySelector(
            `[data-tv-row="${restorePos.row}"][data-tv-col="${restorePos.col || 0}"]`
          );
          if (exact) {
            Core.setFocus(exact, true);
            return;
          }
        }
        const def = container.querySelector('[data-tv-default="true"]') || container.querySelector(".atv-card, .atv-cta-btn");
        if (def) Core.setFocus(def, false);
      }, 45);
    }

    getTabTitle(tabId) {
      const found = (this.spec.tabs || []).find((t) => t.id === tabId);
      return found ? found.label : "精选";
    }

    // Row-Memory Shelf Navigation (tvOS Deterministic Up/Down/Left/Right)
    navigateBrowseShell(dir) {
      const cur = Core.ensureValidFocus();
      if (!cur) return false;
      const curRow = cur.dataset.tvRow !== undefined ? Number(cur.dataset.tvRow) : null;
      const curCol = cur.dataset.tvCol !== undefined ? Number(cur.dataset.tvCol) : 0;
      if (curRow === null) return Core.navigateSpatial(dir);

      const shell = document.getElementById("mactv-atv-shell");
      if (!shell) return false;

      if (dir === "left" || dir === "right") {
        const sameRow = Array.from(shell.querySelectorAll(`[data-tv-focusable][data-tv-row="${curRow}"]`)).sort(
          (a, b) => Number(a.dataset.tvCol) - Number(b.dataset.tvCol)
        );
        const idx = sameRow.indexOf(cur);
        const nextIdx = dir === "right" ? idx + 1 : idx - 1;
        if (nextIdx >= 0 && nextIdx < sameRow.length) {
          return Core.setFocus(sameRow[nextIdx], true);
        }
        return true;
      }

      if (dir === "up" || dir === "down") {
        const allNodes = Array.from(shell.querySelectorAll("[data-tv-focusable][data-tv-row]"));
        const rows = Array.from(new Set(allNodes.map((n) => Number(n.dataset.tvRow)))).sort((a, b) => a - b);
        const rPos = rows.indexOf(curRow);
        const targetRow = dir === "down" ? rows[rPos + 1] : rows[rPos - 1];
        if (targetRow === undefined) return false;

        const candidates = allNodes
          .filter((n) => Number(n.dataset.tvRow) === targetRow)
          .sort((a, b) => Number(a.dataset.tvCol) - Number(b.dataset.tvCol));
        if (!candidates.length) return false;

        if (targetRow === 0) {
          const activePill = candidates.find((c) => c.classList.contains("active")) || candidates[0];
          return Core.setFocus(activePill, true);
        }

        const inBento = cur.closest(".atv-bento-grid") && candidates[0]?.closest(".atv-bento-grid");
        const desiredCol = inBento
          ? curCol
          : this.rowColMemory.has(targetRow)
          ? this.rowColMemory.get(targetRow)
          : 0;

        let picked = candidates.find((c) => Number(c.dataset.tvCol) === desiredCol);
        if (!picked) {
          picked = candidates[Math.min(desiredCol, candidates.length - 1)];
        }
        return Core.setFocus(picked, true);
      }

      return false;
    }

    // ========================================================================
    // PART B: CINEMA PLAYER & EPISODE / RELATED / CONTROLS DRAWER
    // ========================================================================
    async mountCinemaPlayer() {
      if (this.spec.player?.setupCinemaDOM) {
        this.spec.player.setupCinemaDOM({
          onReady: () => this.hideTransitionCurtain(60)
        });
      } else {
        this.hideTransitionCurtain(200);
      }

      let hud = document.getElementById("mactv-cinema-hud");
      if (!hud) {
        hud = document.createElement("div");
        hud.id = "mactv-cinema-hud";
        hud.innerHTML = `
          <div class="atv-player-scrim"></div>

          <div class="atv-player-osd">
            <div class="atv-osd-meta-row">
              <div class="atv-osd-titles">
                <span class="atv-osd-sub" id="atv-osd-sub">${escapeHTML(this.spec.brand?.name || "")}</span>
                <div class="atv-osd-main-title" id="atv-osd-title">正在准备播放…</div>
              </div>
              <div class="atv-osd-badges" id="atv-osd-badges"></div>
            </div>
            <div class="atv-timeline-track">
              <div class="atv-timeline-fill" id="atv-timeline-fill"></div>
            </div>
            <div class="atv-osd-time-row">
              <span id="atv-time-elapsed">00:00</span>
              <span class="atv-osd-hint">下键选集与推荐 · 左右快进 · 长按 2× 倍速 · 返回首页</span>
              <span id="atv-time-remain">-00:00</span>
            </div>
          </div>

          <div class="atv-player-drawer" id="atv-player-drawer">
            <div class="atv-drawer-tabs">
              <div class="atv-drawer-tab-group" id="atv-drawer-tabs"></div>
              <span class="atv-osd-hint">按「返回」收起面板</span>
            </div>
            <div class="atv-drawer-track" id="atv-drawer-track"></div>
          </div>
        `;
        document.body.appendChild(hud);
      } else {
        hud.classList.remove("hidden");
      }

      this.drawerOpen = false;
      hud.classList.remove("drawer-open");
      Core.setFocusScope(null);
      this.revealPlayerOSD(3800);

      if (this.spec.player?.loadExtras) {
        try {
          const extras = await this.spec.player.loadExtras(location);
          if (extras) {
            this.playerExtras = {
              title: extras.title || "",
              subtitle: extras.subtitle || "",
              badges: extras.badges || [],
              episodes: extras.episodes || [],
              related: extras.related || []
            };
            this.drawerTab = this.playerExtras.episodes.length > 1 ? "episodes" : "related";
            this.updateCinemaOSDTexts();
          }
        } catch (_) {}
      }
    }

    unmountCinemaPlayer() {
      this.drawerOpen = false;
      const hud = document.getElementById("mactv-cinema-hud");
      if (hud) {
        hud.classList.remove("drawer-open", "osd-visible");
        hud.classList.add("hidden");
      }
    }

    revealPlayerOSD(durationMs = 3200) {
      const hud = document.getElementById("mactv-cinema-hud");
      if (!hud || hud.classList.contains("hidden")) return;
      this.updateCinemaOSDTexts();
      hud.classList.add("osd-visible");
      clearTimeout(this.osdHideTimer);
      this.osdHideTimer = setTimeout(() => {
        const v = Core.findPrimaryVideo();
        if (v && !v.paused && !this.drawerOpen) {
          hud.classList.remove("osd-visible");
        }
      }, durationMs);
    }

    updateCinemaOSDTexts() {
      const v = Core.findPrimaryVideo();
      const titleEl = document.getElementById("atv-osd-title");
      const subEl = document.getElementById("atv-osd-sub");
      const badgesEl = document.getElementById("atv-osd-badges");
      const fillEl = document.getElementById("atv-timeline-fill");
      const elapsedEl = document.getElementById("atv-time-elapsed");
      const remainEl = document.getElementById("atv-time-remain");

      if (titleEl) {
        const cleanDocTitle = typeof this.spec.cleanTitle === "function" ? this.spec.cleanTitle(document.title) : document.title.trim();
        titleEl.textContent = this.playerExtras.title || cleanDocTitle;
      }
      if (subEl) {
        subEl.textContent = this.playerExtras.subtitle || this.spec.brand?.name || "";
      }
      if (badgesEl) {
        const q = this.spec.player?.getCurrentQuality?.() || "";
        const pills = [q, ...(this.playerExtras.badges || [])].filter(Boolean);
        badgesEl.innerHTML = pills.map((p) => `<span class="atv-osd-pill">${escapeHTML(p)}</span>`).join("");
      }
      if (v && v.duration > 0) {
        const pct = Math.min(100, Math.max(0, (v.currentTime / v.duration) * 100));
        if (fillEl) fillEl.style.width = `${pct.toFixed(2)}%`;
        if (elapsedEl) elapsedEl.textContent = Core.formatTime(v.currentTime);
        if (remainEl) remainEl.textContent = "-" + Core.formatTime(Math.max(0, v.duration - v.currentTime));
      }
    }

    openPlayerDrawer(tabOverride = null) {
      const hud = document.getElementById("mactv-cinema-hud");
      if (!hud) return;
      if (tabOverride) this.drawerTab = tabOverride;
      this.drawerOpen = true;
      hud.classList.add("drawer-open");
      Core.setFocusScope("#mactv-cinema-hud .atv-player-drawer");
      this.renderPlayerDrawer();
    }

    closePlayerDrawer() {
      const hud = document.getElementById("mactv-cinema-hud");
      this.drawerOpen = false;
      if (hud) hud.classList.remove("drawer-open");
      Core.setFocusScope(null);
      this.revealPlayerOSD(2200);
    }

    navigatePlayerDrawer(dir) {
      const drawer = document.getElementById("atv-player-drawer");
      if (!drawer) return false;
      const cur = Core.ensureValidFocus();
      if (!cur) return false;
      const curRow = Number(cur.dataset.drawerRow ?? 1);
      const curCol = Number(cur.dataset.drawerCol ?? 0);

      if (dir === "left" || dir === "right") {
        const rowNodes = Array.from(drawer.querySelectorAll(`[data-tv-focusable][data-drawer-row="${curRow}"]`)).sort(
          (a, b) => Number(a.dataset.drawerCol) - Number(b.dataset.drawerCol)
        );
        const idx = rowNodes.indexOf(cur);
        const nextIdx = dir === "right" ? idx + 1 : idx - 1;
        if (nextIdx >= 0 && nextIdx < rowNodes.length) {
          return Core.setFocus(rowNodes[nextIdx], true);
        }
        return true;
      }

      if (dir === "up" && curRow === 1) {
        const tabs = Array.from(drawer.querySelectorAll(`[data-tv-focusable][data-drawer-row="0"]`));
        const activeTab = tabs.find((t) => t.classList.contains("active")) || tabs[0];
        if (activeTab) return Core.setFocus(activeTab, true);
      }

      if (dir === "down" && curRow === 0) {
        const items = Array.from(drawer.querySelectorAll(`[data-tv-focusable][data-drawer-row="1"]`)).sort(
          (a, b) => Number(a.dataset.drawerCol) - Number(b.dataset.drawerCol)
        );
        const picked =
          items.find((it) => it.classList.contains("current")) ||
          items[Math.min(curCol, items.length - 1)] ||
          items[0];
        if (picked) return Core.setFocus(picked, true);
      }

      return false;
    }

    renderPlayerDrawer() {
      const tabsWrap = document.getElementById("atv-drawer-tabs");
      const track = document.getElementById("atv-drawer-track");
      if (!tabsWrap || !track) return;

      const tabs = [];
      if ((this.playerExtras.episodes || []).length > 0) {
        tabs.push({ id: "episodes", label: `选集 (${this.playerExtras.episodes.length})` });
      }
      tabs.push({ id: "related", label: "相关推荐" });
      tabs.push({ id: "controls", label: "画面与弹幕" });

      if (!tabs.some((t) => t.id === this.drawerTab)) {
        this.drawerTab = tabs[0].id;
      }

      tabsWrap.innerHTML = tabs
        .map(
          (t, i) => `
          <button class="atv-drawer-tab atv-focus-custom ${t.id === this.drawerTab ? "active" : ""}"
                  type="button"
                  aria-label="${escapeHTML(t.label)}"
                  data-tv-focusable="true"
                  data-drawer-row="0"
                  data-drawer-col="${i}"
                  data-dtab="${t.id}">
            ${escapeHTML(t.label)}
          </button>
        `
        )
        .join("");

      tabsWrap.querySelectorAll("[data-dtab]").forEach((btn) => {
        btn.addEventListener("click", () => {
          this.drawerTab = btn.dataset.dtab;
          this.renderPlayerDrawer();
        });
      });

      if (this.drawerTab === "episodes") {
        track.innerHTML = (this.playerExtras.episodes || [])
          .map(
            (ep, idx) => `
            <button class="atv-ep-chip atv-focus-custom ${ep.active ? "current" : ""}"
                    type="button"
                    aria-label="${escapeHTML(ep.title || "")}"
                    data-tv-focusable="true"
                    ${ep.active || idx === 0 ? 'data-tv-default="true"' : ""}
                    data-drawer-row="1"
                    data-drawer-col="${idx}"
                    data-ep-url="${escapeHTML(ep.url)}"
                    data-ep-title="${escapeHTML(ep.title || "")}">
              <small>${escapeHTML(ep.badge || `第 ${idx + 1} 集`)}</small>
              <strong>${escapeHTML(ep.title)}</strong>
            </button>
          `
          )
          .join("");
        track.querySelectorAll("[data-ep-url]").forEach((b) => {
          b.addEventListener("click", () => {
            this.closePlayerDrawer();
            this.openVideoItem({ url: b.dataset.epUrl, title: b.dataset.epTitle || "" });
          });
        });
      } else if (this.drawerTab === "related") {
        const items = this.playerExtras.related || [];
        track.innerHTML = items.length
          ? items
              .map(
                (it, idx) => `
                <article class="atv-card atv-drawer-card atv-focus-custom"
                         aria-label="${escapeHTML(it.title || "")}"
                         data-tv-focusable="true"
                         ${idx === 0 ? 'data-tv-default="true"' : ""}
                         data-drawer-row="1"
                         data-drawer-col="${idx}"
                         data-rel-url="${escapeHTML(it.url)}"
                         data-rel-title="${escapeHTML(it.title || "")}"
                         data-rel-sub="${escapeHTML(it.subtitle || "")}"
                         data-rel-cover="${escapeHTML(it.cover || "")}">
                  <div class="atv-card-artwork">
                    <img src="${escapeHTML(it.cover)}" referrerpolicy="no-referrer" loading="lazy" alt="" />
                    ${it.duration ? `<span class="atv-card-badge-br">${escapeHTML(it.duration)}</span>` : ""}
                  </div>
                  <div class="atv-card-info">
                    <div class="atv-card-title">${escapeHTML(it.title)}</div>
                    <div class="atv-card-sub">${escapeHTML(it.subtitle || "")}</div>
                  </div>
                </article>
              `
              )
              .join("")
          : `<div class="atv-drawer-empty">暂无相关视频推荐</div>`;
        track.querySelectorAll("[data-rel-url]").forEach((c) => {
          c.addEventListener("click", () => {
            this.closePlayerDrawer();
            this.openVideoItem({
              url: c.dataset.relUrl,
              title: c.dataset.relTitle || "",
              subtitle: c.dataset.relSub || "",
              backdrop: c.dataset.relCover || ""
            });
          });
        });
      } else {
        const state = this.spec.player?.getControlState?.() || {};
        const qualities = this.spec.player?.getQualities?.() || [];
        const chips = [
          { act: "dm_toggle", sub: "弹幕开关", label: state.danmakuEnabled !== false ? "弹幕：开启" : "弹幕：关闭", icon: state.danmakuEnabled !== false ? "danmaku" : "danmakuOff" },
          { act: "dm_half", sub: "防遮挡画面", label: state.danmakuHalfScreen ? "弹幕区域：半屏" : "弹幕区域：全屏", icon: "screenHalf" },
          { act: "like", sub: "互动支持", label: state.liked ? "已点赞" : "点赞视频", icon: "thumbsUp" },
          { act: "triple", sub: "长按等效", label: "一键三连", icon: "flame" },
          ...[1.0, 1.25, 1.5, 2.0].map((r) => ({ act: `rate:${r}`, sub: "播放倍速", label: `${r}× 速度`, icon: "gauge" })),
          ...qualities.map((q) => ({ act: `quality:${q}`, sub: "切换清晰度", label: q, icon: "film" }))
        ];

        track.innerHTML = chips
          .map(
            (ch, idx) => `
            <button class="atv-ep-chip atv-ctrl-chip atv-focus-custom"
                    type="button"
                    aria-label="${escapeHTML(ch.label)}"
                    data-tv-focusable="true"
                    ${idx === 0 ? 'data-tv-default="true"' : ""}
                    data-drawer-row="1"
                    data-drawer-col="${idx}"
                    data-ctrl-act="${escapeHTML(ch.act)}">
              <small>${escapeHTML(ch.sub)}</small>
              <strong><span class="atv-btn-ico">${Core.icon(ch.icon)}</span><span>${escapeHTML(ch.label)}</span></strong>
            </button>
          `
          )
          .join("");

        track.querySelectorAll("[data-ctrl-act]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const act = btn.dataset.ctrlAct;
            if (act === "dm_toggle") this.spec.player?.toggleDanmaku?.();
            else if (act === "dm_half") this.spec.player?.toggleDanmakuHalf?.();
            else if (act === "like") this.spec.player?.like?.();
            else if (act === "triple") this.spec.player?.tripleLike?.();
            else if (act.startsWith("rate:")) Core.controlVideo("setRate", Number(act.split(":")[1]));
            else if (act.startsWith("quality:")) this.spec.player?.setQuality?.(act.slice(8));
            this.renderPlayerDrawer();
          });
        });
      }

      setTimeout(() => {
        const first =
          track.querySelector(".current") ||
          track.querySelector('[data-tv-default="true"]') ||
          tabsWrap.querySelector(".active");
        if (first) Core.setFocus(first, true);
      }, 40);
    }

    // ========================================================================
    // PART C: DETERMINISTIC BACK HANDLER, REMOTE COMMANDS & AI HANDLER
    // ========================================================================
    handleBackCommand() {
      const route = this.spec.detectRoute ? this.spec.detectRoute(location) : "browse";

      if (this.loginModalOpen) {
        this.closeLoginModal();
        return true;
      }

      if (route === "play") {
        if (this.drawerOpen) {
          this.closePlayerDrawer();
          return true;
        }
        const v = Core.findPrimaryVideo();
        if (v && !v.paused) {
          try { v.pause(); } catch (_) {}
        }
        Core.showOSD("back", `返回 ${this.spec.brand?.name || "首页"}`);
        this.showTransitionCurtain({ title: "正在返回精选首页", subtitle: this.spec.brand?.name || "" });
        requestAnimationFrame(() => {
          location.replace(this.spec.homeURL || location.origin);
        });
        return true;
      }

      const cur = Core.getCurrentFocused();
      const curRow = cur && cur.dataset.tvRow !== undefined ? Number(cur.dataset.tvRow) : 0;

      if (this.activeTab === "search" && this.searchKeyword) {
        if (curRow > 1) {
          const topPill =
            document.querySelector("#atv-nav-capsule .atv-nav-pill.active") ||
            document.querySelector("#atv-nav-capsule .atv-nav-pill");
          if (topPill) {
            Core.setFocus(topPill, true);
            return true;
          }
        }
        this.switchTab("search", "");
        return true;
      }

      if (cur && curRow > 0) {
        const scroller = document.getElementById("atv-main-scroller");
        if (scroller) scroller.scrollTo({ top: 0, behavior: "smooth" });
        const topPill =
          document.querySelector("#atv-nav-capsule .atv-nav-pill.active") ||
          document.querySelector("#atv-nav-capsule .atv-nav-pill");
        if (topPill) {
          Core.setFocus(topPill, true);
          return true;
        }
      }

      Core.postToNative("exitToLauncher", {});
      return true;
    }

    bindAIHandler() {
      if (typeof Core.registerAIHandler !== "function") return;
      Core.registerAIHandler(async (tool, args = {}) => {
        const route = this.spec.detectRoute ? this.spec.detectRoute(location) : "browse";
        if (tool === "get_feed") {
          if (route === "play") {
            const v = Core.findPrimaryVideo();
            return {
              ok: true,
              route: "play",
              title: this.playerExtras.title || document.title,
              subtitle: this.playerExtras.subtitle,
              currentTime: v?.currentTime || 0,
              duration: v?.duration || 0,
              paused: v ? v.paused : true,
              qualities: this.spec.player?.getQualities?.() || [],
              currentQuality: this.spec.player?.getCurrentQuality?.() || "",
              controlState: this.spec.player?.getControlState?.() || {},
              episodes: (this.playerExtras.episodes || []).slice(0, 24),
              related: (this.playerExtras.related || []).slice(0, 12)
            };
          }
          return {
            ok: true,
            route: "browse",
            activeTab: this.activeTab,
            searchKeyword: this.searchKeyword,
            loggedIn: !!this.currentProfile?.loggedIn,
            items: this.currentRenderedItems.slice(0, 24).map((it, index) => ({ index, ...it }))
          };
        }

        if (tool === "switch_tab") {
          const tabId = String(args.tabId || "home");
          if (route === "play") {
            sessionStorage.setItem(`mactv_pending_tab_${this.spec.id}`, tabId);
            location.replace(this.spec.homeURL || location.origin);
            return { ok: true, tabId, navigating: true };
          }
          this.closeLoginModal(false);
          this.mountBrowseShell();
          await this.switchTab(tabId, "");
          return {
            ok: true,
            tabId,
            items: this.currentRenderedItems.slice(0, 16).map((it, index) => ({ index, ...it }))
          };
        }

        if (tool === "search_videos") {
          const kw = String(args.keyword || "").trim();
          if (!kw) return { ok: false, error: "keyword 不能为空" };
          if (route === "play") {
            sessionStorage.setItem(`mactv_pending_search_${this.spec.id}`, kw);
            location.replace(this.spec.homeURL || location.origin);
            return { ok: true, keyword: kw, navigating: true };
          }
          this.closeLoginModal(false);
          this.mountBrowseShell();
          await this.switchTab("search", kw);
          return {
            ok: true,
            keyword: kw,
            items: this.currentRenderedItems.slice(0, 16).map((it, index) => ({ index, ...it }))
          };
        }

        if (tool === "open_video") {
          const idx = Number(args.index);
          const idQuery = String(args.id || "").trim();
          const titleQuery = String(args.title || "").trim().toLowerCase();
          let picked = null;
          if (Number.isInteger(idx) && idx >= 0 && idx < this.currentRenderedItems.length) {
            picked = this.currentRenderedItems[idx];
          } else if (idQuery) {
            if (idQuery.startsWith("http")) {
              picked = { title: idQuery, url: idQuery };
            } else {
              const resolvedUrl = typeof this.spec.resolveVideoUrl === "function" ? this.spec.resolveVideoUrl(idQuery) : null;
              picked =
                this.currentRenderedItems.find((it) => it.id === idQuery || (it.url && it.url.includes(idQuery))) ||
                (resolvedUrl ? { title: idQuery, url: resolvedUrl } : null);
            }
          } else if (titleQuery) {
            picked = this.currentRenderedItems.find((it) => (it.title || "").toLowerCase().includes(titleQuery)) || null;
          }
          if (!picked?.url) return { ok: false, error: "未在当前频道列表找到匹配视频" };
          this.openVideoItem(picked);
          return { ok: true, opened: picked.title, url: picked.url };
        }

        if (tool === "open_login_qr") {
          if (route === "play") {
            return { ok: false, error: "当前处于视频播放页，请先返回首页后再扫码登录" };
          }
          this.openLoginModal();
          return { ok: true, opened: true };
        }

        if (tool === "go_back") {
          return { ok: this.handleBackCommand() };
        }

        if (tool === "player_control") {
          const act = String(args.action || "");
          if (act === "toggle_danmaku") return { ok: true, danmakuEnabled: this.spec.player?.toggleDanmaku?.() };
          if (act === "half_danmaku") return { ok: true, danmakuHalfScreen: this.spec.player?.toggleDanmakuHalf?.() };
          if (act === "set_quality") return { ok: !!this.spec.player?.setQuality?.(String(args.value || "")) };
          if (act === "like") { this.spec.player?.like?.(); return { ok: true }; }
          if (act === "triple_like") { this.spec.player?.tripleLike?.(); return { ok: true }; }
          if (act === "open_drawer") { this.openPlayerDrawer(); return { ok: true }; }
          return { ok: false, error: `未知播放器动作: ${act}` };
        }

        return undefined;
      });
    }

    bindRemoteCommands() {
      Core.onCommand((cmd) => {
        const route = this.spec.detectRoute ? this.spec.detectRoute(location) : "browse";

        // 1. Instant Search from iPhone Keyboard
        if (cmd.type === "search" && cmd.text) {
          this.closeLoginModal(false);
          if (route === "play") {
            sessionStorage.setItem(`mactv_pending_search_${this.spec.id}`, cmd.text);
            location.replace(this.spec.homeURL || location.origin);
          } else {
            this.mountBrowseShell();
            this.switchTab("search", cmd.text);
          }
          Core.showOSD("search", `搜索 “${cmd.text}”`);
          return true;
        }

        // 2. Neutral media controls from mobile remote
        if (cmd.type === "media" || cmd.type === "bili") {
          switch (cmd.action) {
            case "tab": {
              const targetTab = cmd.stringValue === "recommend" ? "home" : (cmd.stringValue || "home");
              this.closeLoginModal(false);
              if (route === "play") {
                sessionStorage.setItem(`mactv_pending_tab_${this.spec.id}`, targetTab);
                location.replace(this.spec.homeURL || location.origin);
              } else {
                this.mountBrowseShell();
                this.switchTab(targetTab, "");
              }
              return true;
            }
            case "refresh":
              this.page += 1;
              this.reloadCurrentTabContent();
              Core.showOSD("refresh", "已换一批片单");
              return true;
            case "drawer":
              if (route === "play") {
                if (this.drawerOpen) this.closePlayerDrawer();
                else this.openPlayerDrawer(cmd.stringValue || null);
              }
              return true;
            case "subtitle.toggle":
            case "danmaku.toggle":
              this.spec.player?.toggleDanmaku?.();
              return true;
            case "subtitle.secondary":
            case "danmaku.half":
              this.spec.player?.toggleDanmakuHalf?.();
              return true;
            case "quality":
              if (cmd.stringValue) this.spec.player?.setQuality?.(cmd.stringValue);
              return true;
            case "like":
              this.spec.player?.like?.();
              return true;
            case "triple":
              this.spec.player?.tripleLike?.();
              return true;
          }
        }

        // 3. Modal intercepts all nav when open
        if (this.loginModalOpen && cmd.type === "nav") {
          if (cmd.key === "back") {
            this.closeLoginModal();
            return true;
          }
          if (cmd.key === "select") {
            return Core.activateFocused();
          }
          if (["up", "down", "left", "right"].includes(cmd.key)) {
            return Core.navigateSpatial(cmd.key);
          }
          return true;
        }

        // 4. Navigation inside Cinema Player
        if (route === "play" && cmd.type === "nav") {
          if (this.drawerOpen) {
            if (cmd.key === "back") {
              this.closePlayerDrawer();
              return true;
            }
            if (cmd.key === "select") {
              return Core.activateFocused();
            }
            if (["up", "down", "left", "right"].includes(cmd.key)) {
              return this.navigatePlayerDrawer(cmd.key);
            }
          } else {
            if (cmd.key === "down") {
              this.openPlayerDrawer();
              return true;
            }
            if (cmd.key === "up") {
              this.revealPlayerOSD(4000);
              return true;
            }
            if (cmd.key === "left") {
              Core.controlVideo("seekDelta", -10);
              this.revealPlayerOSD(3000);
              return true;
            }
            if (cmd.key === "right") {
              Core.controlVideo("seekDelta", 10);
              this.revealPlayerOSD(3000);
              return true;
            }
            if (cmd.key === "select") {
              Core.controlVideo("togglePlay");
              this.revealPlayerOSD(3500);
              return true;
            }
            if (cmd.key === "back") {
              return this.handleBackCommand();
            }
          }
        }

        // 5. Navigation inside Browse Shell
        if (route === "browse" && cmd.type === "nav") {
          if (["up", "down", "left", "right"].includes(cmd.key)) {
            return this.navigateBrowseShell(cmd.key);
          }
          if (cmd.key === "select") {
            return Core.activateFocused();
          }
          if (cmd.key === "back") {
            return this.handleBackCommand();
          }
        }

        return false;
      });
    }

    bindKeyboardFallback() {
      let escDownAt = 0;
      let escLongTimer = null;
      let escLongFired = false;

      const isInputTarget = (t) =>
        t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);

      window.addEventListener("keydown", (e) => {
        if (isInputTarget(e.target)) {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            e.target.blur();
            this.navigateBrowseShell("down");
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.target.blur();
            const topPill =
              document.querySelector("#atv-nav-capsule .atv-nav-pill.active") ||
              document.querySelector("#atv-nav-capsule .atv-nav-pill");
            if (topPill) Core.setFocus(topPill, true);
          }
          return;
        }

        if (e.key === "Escape" && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
          e.preventDefault();
          if (!e.repeat && !escDownAt) {
            escDownAt = performance.now();
            escLongFired = false;
            escLongTimer = setTimeout(() => {
              escLongFired = true;
              Core.postToNative("exitToLauncher", {});
            }, 580);
          }
          return;
        }

        const map = {
          ArrowUp: "up",
          ArrowDown: "down",
          ArrowLeft: "left",
          ArrowRight: "right",
          Enter: "select",
          " ": "select",
          Backspace: "back"
        };
        if (map[e.key]) {
          const handled = Core.dispatchRemoteCommand({ type: "nav", key: map[e.key] });
          if (handled) e.preventDefault();
        }
      });

      window.addEventListener("keyup", (e) => {
        if (e.key === "Escape" && escDownAt) {
          escDownAt = 0;
          if (escLongTimer) {
            clearTimeout(escLongTimer);
            escLongTimer = null;
          }
          if (!escLongFired && !isInputTarget(e.target)) {
            const handled = Core.dispatchRemoteCommand({ type: "nav", key: "back" });
            if (!handled) {
              Core.postToNative("exitToLauncher", {});
            }
          }
        }
      });
    }

    reportTelemetry() {
      const route = this.spec.detectRoute ? this.spec.detectRoute(location) : "browse";
      if (route === "play") {
        this.updateCinemaOSDTexts();
        const v = Core.findPrimaryVideo();
        const ctrl = this.spec.player?.getControlState?.() || {};
        Core.postToNative("telemetry", {
          scene: this.spec.playSceneName || "media.play",
          telemetry: {
            title: this.playerExtras.title || document.title,
            author: this.playerExtras.subtitle || "",
            duration: v?.duration || 0,
            currentTime: v?.currentTime || 0,
            paused: v ? v.paused : true,
            playbackRate: v ? v.playbackRate : 1.0,
            danmakuEnabled: ctrl.danmakuEnabled ?? true,
            danmakuHalfScreen: ctrl.danmakuHalfScreen ?? false,
            qualityText: this.spec.player?.getCurrentQuality?.() || "自动",
            qualities: this.spec.player?.getQualities?.() || [],
            liked: !!ctrl.liked,
            fullscreen: true,
            activeTab: this.activeTab
          }
        });
      } else {
        Core.postToNative("telemetry", {
          scene: this.spec.browseSceneName || "media.browse",
          telemetry: {
            activeTab: this.activeTab === "home" ? "recommend" : this.activeTab
          }
        });
      }
    }
  }

  window.CoraAdapterKit = {
    register(spec) {
      const runtime = new StreamingAdapterRuntime(spec);
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", () => runtime.start());
      } else {
        runtime.start();
      }
      return runtime;
    }
  };
  window.MacTVAdapterKit = window.CoraAdapterKit;
})();
