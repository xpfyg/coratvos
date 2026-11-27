/* ==========================================================================
   MacTVAdapterKit — Universal Apple TV+ Streaming Web Adapter Framework
   ==========================================================================
   Any streaming website (Bilibili, iQiyi, Tencent Video, YouTube, etc.) can
   register a declarative SiteAdapter spec via `MacTVAdapterKit.register(spec)`
   and automatically receive:
     1. tvOS 18 Floating Pill Tab Bar + Account Status Pill
     2. Full-Bleed Crossfading Hero Stage + Carousel Auto-Rotation
     3. Multi-Shelf Horizontal Rows (16:9 Widescreen & 2:3 Cinema Posters)
     4. Row-Memory 10-Foot Spatial Navigation + Session Focus Restoration
     5. Apple TV+ Native-Style Cinema Player OSD + Down-Swipe Episode/Related Drawer
     6. Automatic Bidirectional Telemetry Sync with Mac & iPhone Remote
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
      this.passthroughMode = false;

      // Cinema Player state
      this.osdHideTimer = null;
      this.drawerOpen = false;
      this.drawerTab = "related";
      this.playerExtras = { title: "", subtitle: "", badges: [], episodes: [], related: [] };
      this.currentRenderedItems = [];
      this.lastPathname = "";
    }

    start() {
      document.documentElement.style.setProperty("--atv-accent", this.spec.brand?.accent || "#fb7299");
      this.bindFocusBackdropSync();
      this.bindRemoteCommands();
      this.bindAIHandler();
      this.bindKeyboardFallback();
      this.evaluateCurrentRoute();

      // Watch SPA URL transitions (history.pushState / popstate)
      setInterval(() => {
        const cur = location.pathname + location.search;
        if (cur !== this.lastPathname) {
          this.evaluateCurrentRoute();
        }
      }, 450);

      // Periodic player & browse telemetry sync to Mac & iPhone
      setInterval(() => this.reportTelemetry(), 600);
    }

    get storageKey() {
      return `mactv_state_${this.spec.id}`;
    }

    saveNavigationSnapshot() {
      try {
        const focused = Core.getCurrentFocused();
        sessionStorage.setItem(
          this.storageKey,
          JSON.stringify({
            activeTab: this.activeTab,
            searchKeyword: this.searchKeyword,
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

    evaluateCurrentRoute() {
      this.lastPathname = location.pathname + location.search;
      const route = this.spec.detectRoute ? this.spec.detectRoute(location) : "browse";

      if (route === "play") {
        this.unmountBrowseShell();
        this.mountCinemaPlayer();
      } else if (route === "browse" && !this.passthroughMode) {
        this.unmountCinemaPlayer();
        this.mountBrowseShell();
      } else {
        this.unmountBrowseShell();
        this.unmountCinemaPlayer();
      }
    }

    // ========================================================================
    // PART A: APPLE TV+ BROWSE SHELL (Hero + Shelves + Bento Grid + Search)
    // ========================================================================
    mountBrowseShell() {
      Core.setFocusScope("#mactv-atv-shell");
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
                    data-tv-focusable="true"
                    data-tv-row="0"
                    data-tv-col="${idx}"
                    data-tab-id="${t.id}">
              ${escapeHTML(t.label)}
            </button>
          `
          )
          .join("");

        shell.innerHTML = `
          <div class="atv-backdrop-stage" id="atv-backdrop-stage">
            <img class="atv-backdrop-img active" id="atv-bg-a" referrerpolicy="no-referrer" alt="" />
            <img class="atv-backdrop-img" id="atv-bg-b" referrerpolicy="no-referrer" alt="" />
            <div class="atv-backdrop-scrim"></div>
          </div>

          <header class="atv-top-bar">
            <div class="atv-brand-lockup">
              <span class="atv-brand-name">${escapeHTML(this.spec.brand?.name || "CoraOS")}</span>
              <span class="atv-brand-plus">${escapeHTML(this.spec.brand?.badge || "TV+")}</span>
            </div>

            <nav class="atv-nav-capsule" id="atv-nav-capsule">
              ${tabsHTML}
            </nav>

            <button class="atv-account-pill atv-focus-custom"
                    id="atv-account-btn"
                    data-tv-focusable="true"
                    data-tv-row="0"
                    data-tv-col="99">
              <span id="atv-account-label">账号登录</span>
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
          this.enterPassthroughLogin();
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
          this.switchTab(saved.activeTab, saved.searchKeyword || "", saved);
        } else {
          this.switchTab(this.activeTab, "");
        }
      }
    }

    unmountBrowseShell() {
      clearInterval(this.heroTimer);
      const shell = document.getElementById("mactv-atv-shell");
      if (shell) shell.classList.add("hidden");
    }

    enterPassthroughLogin() {
      this.passthroughMode = true;
      this.unmountBrowseShell();
      Core.setFocusScope(null);
      Core.showOSD("📱", "已切换至原版网页登录", "扫码完成后按遥控器「返回」回到 Apple TV+ 界面");
      if (typeof this.spec.onTriggerLogin === "function") {
        this.spec.onTriggerLogin();
      }
    }

    async refreshUserProfile() {
      if (typeof this.spec.getUserProfile !== "function") return;
      try {
        const profile = await this.spec.getUserProfile();
        const btn = document.getElementById("atv-account-btn");
        if (!btn || !profile) return;
        if (profile.loggedIn) {
          btn.innerHTML = `
            ${profile.avatar ? `<img class="atv-account-avatar" src="${escapeHTML(profile.avatar)}" referrerpolicy="no-referrer" alt="" />` : ""}
            <span>${escapeHTML(profile.name || "已登录")}</span>
            ${profile.vipLabel ? `<span class="atv-vip-tag">${escapeHTML(profile.vipLabel)}</span>` : ""}
          `;
        } else {
          btn.innerHTML = `<span>扫码登录</span>`;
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

      body.innerHTML = `<div class="atv-grid-page"><div class="atv-empty-state">正在加载精选内容…</div></div>`;

      try {
        let data;
        if (tabId === "search") {
          data = await this.spec.search(keyword, { page: this.page });
          data.heading = `“${keyword}” 的搜索结果`;
        } else {
          data = await this.spec.loadTab(tabId, { page: this.page });
        }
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
            <span>🔍</span>
            <input class="atv-search-input"
                   id="atv-inline-search-input"
                   data-tv-focusable="true"
                   data-tv-row="1"
                   data-tv-col="0"
                   data-tv-default="true"
                   placeholder="在 iPhone 遥控器输入关键词，或直接在此打字回车…" />
          </div>
          <div class="atv-empty-state" style="padding-top:48px;text-align:left;">
            💡 提示：点击 iPhone 遥控器右上角的「🔍 搜索」按钮，直接用手机输入法或语音输入即可秒出结果。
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
          heroHTML = `
            <section class="atv-hero-section" id="atv-hero-section">
              <div class="atv-hero-content" id="atv-hero-content"></div>
              <div class="atv-hero-actions-row">
                <div class="atv-hero-buttons">
                  <button class="atv-cta-btn primary atv-focus-custom"
                          id="atv-hero-play-btn"
                          data-tv-focusable="true"
                          data-tv-default="true"
                          data-tv-row="1"
                          data-tv-col="0">
                    ▶ 立即播放
                  </button>
                  <button class="atv-cta-btn atv-focus-custom"
                          id="atv-hero-next-btn"
                          data-tv-focusable="true"
                          data-tv-row="1"
                          data-tv-col="1">
                    ✦ 切换焦点海报
                  </button>
                  <button class="atv-cta-btn atv-focus-custom"
                          id="atv-hero-refresh-btn"
                          data-tv-focusable="true"
                          data-tv-row="1"
                          data-tv-col="2">
                    ↻ 换一批推荐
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
            if (item?.url) this.openVideoItem(item);
          });
          document.getElementById("atv-hero-next-btn")?.addEventListener("click", () => {
            this.updateHeroSpotlight((this.heroIndex + 1) % this.heroItems.length);
          });
          document.getElementById("atv-hero-refresh-btn")?.addEventListener("click", () => {
            this.page += 1;
            Core.showOSD("↻", "正在刷新 Apple TV+ 精选片单");
            this.reloadCurrentTabContent();
          });

          this.heroTimer = setInterval(() => {
            const f = Core.getCurrentFocused();
            if (f && Number(f.dataset.tvRow || 0) <= 1 && this.heroItems.length > 1) {
              this.updateHeroSpotlight((this.heroIndex + 1) % this.heroItems.length);
            }
          }, 8000);
        }

        this.bindCardClicks(container);
        this.restoreOrDefaultFocus(container, restorePos);
      } else {
        // Spacious Bento Grid Page (Popular / Dynamic / History / Search)
        const items = data.gridItems || [];
        if (items[0]?.cover) {
          this.crossfadeBackdrop(items[0].backdrop || items[0].cover, true);
        }
        const cols = window.innerWidth <= 1440 ? 3 : 4;
        const cardsHTML = items.length
          ? items
              .map((item, i) => {
                const r = Math.floor(i / cols) + 1;
                const c = i % cols;
                return this.buildCardHTML(item, r, c, item.cardAspect === "2:3", i === 0);
              })
              .join("")
          : `<div class="atv-empty-state">${escapeHTML(data.emptyMessage || "暂无内容")}</div>`;

        container.innerHTML = `
          <div class="atv-grid-page">
            <div class="atv-grid-header">
              <h1 class="atv-grid-heading">${escapeHTML(data.heading || this.getTabTitle(this.activeTab))}</h1>
              <button class="atv-cta-btn atv-focus-custom"
                      id="atv-grid-refresh"
                      data-tv-focusable="true"
                      data-tv-row="0"
                      data-tv-col="50">
                ↻ 换一批
              </button>
            </div>
            <div class="atv-bento-grid">${cardsHTML}</div>
          </div>
        `;

        document.getElementById("atv-grid-refresh")?.addEventListener("click", () => {
          this.page += 1;
          Core.showOSD("↻", "正在加载更多内容");
          this.reloadCurrentTabContent();
        });

        this.bindCardClicks(container);
        this.restoreOrDefaultFocus(container, restorePos);
      }
    }

    async reloadCurrentTabContent() {
      const body = document.getElementById("atv-stage-body");
      if (!body) return;
      try {
        const data =
          this.activeTab === "search"
            ? await this.spec.search(this.searchKeyword, { page: this.page })
            : await this.spec.loadTab(this.activeTab, { page: this.page });
        if (this.activeTab === "search") data.heading = `“${this.searchKeyword}” 的搜索结果`;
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
                 data-tv-focusable="true"
                 ${isDefault ? 'data-tv-default="true"' : ""}
                 data-tv-row="${row}"
                 data-tv-col="${col}"
                 data-url="${escapeHTML(item.url || "")}"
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
          this.openVideoItem({ url });
        });
      });
    }

    openVideoItem(item) {
      this.saveNavigationSnapshot();
      Core.showOSD("▶", "正在进入影院模式…");
      location.href = item.url;
    }

    restoreOrDefaultFocus(container, restorePos) {
      setTimeout(() => {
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
      }, 60);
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
        return true; // Clamp cleanly at shelf boundary without jumping rows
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

        // If moving into Top Nav Bar (row 0), prefer active tab pill
        if (targetRow === 0) {
          const activePill = candidates.find((c) => c.classList.contains("active")) || candidates[0];
          return Core.setFocus(activePill, true);
        }

        // In Bento Grid (same grid container), maintain column alignment; in Shelves, restore remembered column!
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
    // PART B: APPLE TV+ PURE CINEMA PLAYER & EPISODE / UP-NEXT DRAWER
    // ========================================================================
    async mountCinemaPlayer() {
      if (this.spec.player?.setupCinemaDOM) {
        this.spec.player.setupCinemaDOM();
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
              <span class="atv-osd-hint">▼ 下滑选集与相关推荐 · 左右快进 · 长按 2× 倍速</span>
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
        titleEl.textContent =
          this.playerExtras.title ||
          document.title.replace("_哔哩哔哩_bilibili", "").trim();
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
                    data-tv-focusable="true"
                    ${ep.active || idx === 0 ? 'data-tv-default="true"' : ""}
                    data-drawer-row="1"
                    data-drawer-col="${idx}"
                    data-ep-url="${escapeHTML(ep.url)}">
              <small>${escapeHTML(ep.badge || `第 ${idx + 1} 话`)}</small>
              <strong>${escapeHTML(ep.title)}</strong>
            </button>
          `
          )
          .join("");
        track.querySelectorAll("[data-ep-url]").forEach((b) => {
          b.addEventListener("click", () => {
            this.closePlayerDrawer();
            location.href = b.dataset.epUrl;
          });
        });
      } else if (this.drawerTab === "related") {
        const items = this.playerExtras.related || [];
        track.innerHTML = items.length
          ? items
              .map(
                (it, idx) => `
                <article class="atv-card atv-focus-custom"
                         style="width:276px"
                         data-tv-focusable="true"
                         ${idx === 0 ? 'data-tv-default="true"' : ""}
                         data-drawer-row="1"
                         data-drawer-col="${idx}"
                         data-rel-url="${escapeHTML(it.url)}">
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
          : `<div style="padding:24px;opacity:0.6;">暂无相关视频推荐</div>`;
        track.querySelectorAll("[data-rel-url]").forEach((c) => {
          c.addEventListener("click", () => {
            this.closePlayerDrawer();
            location.href = c.dataset.relUrl;
          });
        });
      } else {
        // Controls chip shelf (Danmaku, Half-Screen, Qualities, Speed, Triple)
        const state = this.spec.player?.getControlState?.() || {};
        const qualities = this.spec.player?.getQualities?.() || [];
        const chips = [
          { act: "dm_toggle", sub: "弹幕开关", label: state.danmakuEnabled !== false ? "💬 弹幕：开启" : "🚫 弹幕：关闭" },
          { act: "dm_half", sub: "防遮挡画面", label: state.danmakuHalfScreen ? "📺 弹幕区域：半屏" : "🖥️ 弹幕区域：全屏" },
          { act: "like", sub: "互动支持", label: state.liked ? "❤️ 已点赞" : "👍 点赞视频" },
          { act: "triple", sub: "长按等效", label: "🔥 一键三连" },
          ...[1.0, 1.25, 1.5, 2.0].map((r) => ({ act: `rate:${r}`, sub: "播放倍速", label: `⚡ ${r}× 速度` })),
          ...qualities.map((q) => ({ act: `quality:${q}`, sub: "切换清晰度", label: `🎞️ ${q}` }))
        ];

        track.innerHTML = chips
          .map(
            (ch, idx) => `
            <button class="atv-ep-chip atv-focus-custom"
                    style="min-width:175px"
                    data-tv-focusable="true"
                    ${idx === 0 ? 'data-tv-default="true"' : ""}
                    data-drawer-row="1"
                    data-drawer-col="${idx}"
                    data-ctrl-act="${escapeHTML(ch.act)}">
              <small>${escapeHTML(ch.sub)}</small>
              <strong>${escapeHTML(ch.label)}</strong>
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
    // PART C: REMOTE COMMAND ROUTER & TELEMETRY SYNC
    // ========================================================================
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
            items: this.currentRenderedItems.slice(0, 24).map((it, index) => ({ index, ...it }))
          };
        }

        if (tool === "switch_tab") {
          const tabId = String(args.tabId || "home");
          if (route === "play") {
            sessionStorage.setItem(`mactv_pending_tab_${this.spec.id}`, tabId);
            location.href = this.spec.homeURL || location.origin;
            return { ok: true, tabId, navigating: true };
          }
          this.passthroughMode = false;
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
            location.href = this.spec.homeURL || location.origin;
            return { ok: true, keyword: kw, navigating: true };
          }
          this.passthroughMode = false;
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
              picked =
                this.currentRenderedItems.find((it) => it.id === idQuery || (it.url && it.url.includes(idQuery))) ||
                (idQuery.startsWith("BV") ? { title: idQuery, url: `https://www.bilibili.com/video/${idQuery}` } : null);
            }
          } else if (titleQuery) {
            picked = this.currentRenderedItems.find((it) => (it.title || "").toLowerCase().includes(titleQuery)) || null;
          }
          if (!picked?.url) return { ok: false, error: "未在当前频道列表找到匹配视频" };
          this.openVideoItem(picked);
          return { ok: true, opened: picked.title, url: picked.url };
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
          if (route === "play") {
            sessionStorage.setItem(`mactv_pending_search_${this.spec.id}`, cmd.text);
            location.href = this.spec.homeURL || location.origin;
          } else {
            this.passthroughMode = false;
            this.mountBrowseShell();
            this.switchTab("search", cmd.text);
          }
          Core.showOSD("🔍", `搜索 “${cmd.text}”`);
          return true;
        }

        // 2. Site-specific / Bilibili controls from iPhone Smart Deck
        if (cmd.type === "bili") {
          switch (cmd.action) {
            case "tab": {
              const targetTab = cmd.stringValue === "recommend" ? "home" : (cmd.stringValue || "home");
              if (route === "play") {
                sessionStorage.setItem(`mactv_pending_tab_${this.spec.id}`, targetTab);
                location.href = this.spec.homeURL || location.origin;
              } else {
                this.passthroughMode = false;
                this.mountBrowseShell();
                this.switchTab(targetTab, "");
              }
              return true;
            }
            case "refresh":
              this.page += 1;
              this.reloadCurrentTabContent();
              Core.showOSD("↻", "已换一批片单");
              return true;
            case "drawer":
              if (route === "play") {
                if (this.drawerOpen) this.closePlayerDrawer();
                else this.openPlayerDrawer(cmd.stringValue || null);
              }
              return true;
            case "danmaku.toggle":
              this.spec.player?.toggleDanmaku?.();
              return true;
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

        // 3. Navigation inside Cinema Player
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
              return Core.navigateSpatial(cmd.key);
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
              Core.showOSD("↩", `返回 ${this.spec.brand?.name || ""} 精选`);
              location.href = this.spec.homeURL || location.origin;
              return true;
            }
          }
        }

        // 4. Navigation inside Passthrough Login Mode
        if (route === "browse" && this.passthroughMode && cmd.type === "nav" && cmd.key === "back") {
          this.passthroughMode = false;
          this.mountBrowseShell();
          this.refreshUserProfile();
          Core.showOSD("✨", "已回到 Apple TV+ 界面");
          return true;
        }

        // 5. Navigation inside Apple TV+ Browse Shell
        if (route === "browse" && !this.passthroughMode && cmd.type === "nav") {
          if (["up", "down", "left", "right"].includes(cmd.key)) {
            return this.navigateBrowseShell(cmd.key);
          }
          if (cmd.key === "select") {
            return Core.activateFocused();
          }
          if (cmd.key === "back") {
            const cur = Core.getCurrentFocused();
            if (cur && Number(cur.dataset.tvRow || 0) > 1) {
              // Pressing Back deep down in shelves smoothly scrolls back to top Hero / Tab Bar first (authentic Apple TV+ behavior!)
              const topPill = document.querySelector("#atv-nav-capsule .atv-nav-pill.active") || document.querySelector("#atv-nav-capsule .atv-nav-pill");
              if (topPill) {
                Core.setFocus(topPill, true);
                return true;
              }
            }
            return false; // Let MacTVApp exit back to Launcher if already at top!
          }
        }

        return false;
      });
    }

    bindKeyboardFallback() {
      // Allow physical Mac keyboard arrows / Enter / Esc to drive the exact same Apple TV+ experience!
      window.addEventListener("keydown", (e) => {
        if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA")) {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            this.navigateBrowseShell("down");
          }
          return;
        }
        const map = {
          ArrowUp: "up",
          ArrowDown: "down",
          ArrowLeft: "left",
          ArrowRight: "right",
          Enter: "select",
          Escape: "back"
        };
        if (map[e.key]) {
          const handled = Core.dispatchRemoteCommand({ type: "nav", key: map[e.key] });
          if (handled) {
            e.preventDefault();
          } else if (e.key === "Escape") {
            e.preventDefault();
            Core.postToNative("exitToLauncher", {});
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
          scene: this.spec.playSceneName || "bilibili.play",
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
          scene: this.spec.browseSceneName || "bilibili.browse",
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
