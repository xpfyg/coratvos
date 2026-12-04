import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowUpCircle,
  Check,
  Crown,
  Download,
  FolderOpen,
  Gamepad2,
  GitBranch,
  Globe,
  KeyRound,
  Lock,
  Moon,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2
} from "lucide-react";
import {
  FocusGroup,
  NativeBridge,
  Sheet,
  TVButton,
  TVScrollView,
  TVTextField,
  updateSystemPrefs,
  useAIContext,
  useCommercialEntitlement,
  useI18n,
  useRemoteProfile,
  useSystem,
  type AppManifest,
  type AppProps,
  type MarketAppEntry,
  type StoredMarketSource
} from "@cora/sdk";
import {
  compareVersions,
  localizeMarketApp,
  localizeMarketSource,
  OFFICIAL_MARKET_SOURCE_URL
} from "../../system/apps/marketProtocol";
import "./store.css";

interface CatalogItem {
  sourceId: string;
  sourceName: string;
  app: MarketAppEntry;
}

export const AppStoreApp: React.FC<AppProps> = ({ launch: launchParams }) => {
  const {
    systemApps,
    externalCatalog,
    isExternalInstalled,
    installExternalApp,
    deleteExternalApp,
    refreshApps,
    launch,
    toast
  } = useSystem();
  const { t, locale } = useI18n();
  const ent = useCommercialEntitlement();

  const [sources, setSources] = useState<StoredMarketSource[]>([]);
  const [officialUrl, setOfficialUrl] = useState(OFFICIAL_MARKET_SOURCE_URL);
  const [selectedSourceId, setSelectedSourceId] = useState<string>("all");
  const [syncingSources, setSyncingSources] = useState(false);
  const [installingId, setInstallingId] = useState<string | null>(null);

  const [addSourceOpen, setAddSourceOpen] = useState(false);
  const [sourceUrlInput, setSourceUrlInput] = useState("");
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [addingSource, setAddingSource] = useState(false);

  const [licenseOpen, setLicenseOpen] = useState(false);
  const [keyInput, setKeyInput] = useState("");
  const [keyError, setKeyError] = useState<string | null>(null);
  const [canOpenLocalDir, setCanOpenLocalDir] = useState(false);

  useEffect(() => {
    void NativeBridge.system
      .getStatus()
      .then((s) => {
        const isKiosk = Boolean(s.osAdmin?.isStandaloneOs || s.osAdmin?.isKioskSession || s.tvosMode);
        setCanOpenLocalDir(!isKiosk);
      })
      .catch(() => {});
  }, []);

  const loadSources = useCallback(async () => {
    const data = await NativeBridge.market.listSources();
    if (data.officialUrl) setOfficialUrl(data.officialUrl);
    setSources(Array.isArray(data.sources) ? data.sources : []);
  }, []);

  useEffect(() => {
    void loadSources();
  }, [loadSources]);

  useEffect(() => {
    if (launchParams?.route === "add-source") {
      setAddSourceOpen(true);
    }
  }, [launchParams?.route]);

  const localizedSources = useMemo(
    () => sources.map((s) => localizeMarketSource(s, locale)),
    [sources, locale]
  );

  const installedById = useMemo(() => {
    const map = new Map<string, AppManifest>();
    for (const app of externalCatalog) {
      map.set(app.id, app);
    }
    return map;
  }, [externalCatalog]);

  const marketCatalogItems = useMemo<CatalogItem[]>(() => {
    const filtered =
      selectedSourceId === "all"
        ? localizedSources
        : localizedSources.filter((s) => s.id === selectedSourceId);
    const items: CatalogItem[] = [];
    for (const src of filtered) {
      for (const app of src.apps || []) {
        items.push({
          sourceId: src.id,
          sourceName: src.name,
          app: localizeMarketApp(app, locale)
        });
      }
    }
    return items;
  }, [localizedSources, selectedSourceId, locale]);

  const totalMarketAppCount = useMemo(
    () => localizedSources.reduce((sum, s) => sum + (s.apps?.length || 0), 0),
    [localizedSources]
  );

  useRemoteProfile({ scene: "app.installed", activeAppName: t("store.title") });

  useAIContext({
    mode: "market-store",
    edition: ent.edition,
    plan: ent.plan,
    systemAppIds: systemApps.map((a) => a.id),
    marketSources: localizedSources.map((s) => ({ id: s.id, name: s.name, url: s.url, appCount: s.apps.length })),
    installedExternalApps: externalCatalog.map((a) => ({
      id: a.id,
      name: a.name,
      version: a.version,
      kind: a.kind,
      mounted: isExternalInstalled(a.id)
    }))
  });

  const handleAddSourceUrl = async (rawUrl: string) => {
    const trimmed = rawUrl.trim();
    if (!trimmed) return;
    setAddingSource(true);
    setSourceError(null);
    try {
      const res = await NativeBridge.market.addSource(trimmed);
      if (!res.ok || !res.source) {
        setSourceError(res.error || "Invalid market source URL");
        return;
      }
      if (Array.isArray(res.sources)) setSources(res.sources);
      setAddSourceOpen(false);
      setSourceUrlInput("");
      setSelectedSourceId(res.source.id);
      toast(
        t("store.toastSourceAdded", {
          name: localizeMarketSource(res.source, locale).name,
          count: res.source.apps.length
        })
      );
    } catch (err) {
      setSourceError(err instanceof Error ? err.message : String(err));
    } finally {
      setAddingSource(false);
    }
  };

  const handleRefreshSources = async (id?: string) => {
    setSyncingSources(true);
    try {
      const res = await NativeBridge.market.refreshSources(id);
      if (Array.isArray(res.sources)) setSources(res.sources);
      await refreshApps();
      toast(t("store.toastSourcesRefreshed"));
    } finally {
      setSyncingSources(false);
    }
  };

  const handleRemoveSource = async (src: StoredMarketSource) => {
    const res = await NativeBridge.market.removeSource(src.id);
    if (Array.isArray(res.sources)) setSources(res.sources);
    if (selectedSourceId === src.id) setSelectedSourceId("all");
    toast(t("store.toastSourceRemoved", { name: src.name }));
  };

  const handleInstallMarketApp = async (item: CatalogItem) => {
    setInstallingId(item.app.id);
    toast(t("store.toastInstalling", { name: item.app.name }));
    try {
      const res = await NativeBridge.market.installApp({
        sourceId: item.sourceId,
        app: item.app
      });
      if (!res.ok) {
        toast(t("store.toastInstallFailed", { error: res.error || "Unknown error" }));
        return;
      }
      installExternalApp(item.app.id);
      await refreshApps();
      toast(t("store.toastPkgInstalled", { name: item.app.name }));
    } catch (err) {
      toast(t("store.toastInstallFailed", { error: err instanceof Error ? err.message : String(err) }));
    } finally {
      setInstallingId(null);
    }
  };

  const handleActivateKey = () => {
    const res = ent.activateLicenseKey(keyInput);
    if (!res.valid) {
      setKeyError(t("settings.proModalInvalid"));
      return;
    }
    setKeyError(null);
    setKeyInput("");
    setLicenseOpen(false);
    toast(t("settings.proModalSuccess"));
  };

  const handleTrial = () => {
    const res = ent.startFreeTrial();
    if (res.ok) {
      toast(t("settings.proTrialStartedToast"));
    } else {
      toast(t("settings.proTrialUsedToast"));
    }
  };

  const planLabel =
    ent.plan === "lifetime"
      ? t("settings.proPlanLifetime")
      : ent.plan === "annual"
        ? t("settings.proPlanAnnual")
        : ent.plan === "oem"
          ? t("settings.proPlanOem")
          : ent.plan === "trial"
            ? t("settings.proPlanTrial")
            : t("settings.proPlanDev");

  const activeDesc = ent.isTrial
    ? t("settings.proStatusTrial", { days: ent.trialDaysLeft })
    : `${planLabel}${ent.maskedKey ? ` (${ent.maskedKey})` : ""}`;

  return (
    <TVScrollView className="store-app">
      <div className="store-header">
        <div>
          <div className="store-title-row">
            <div className="store-title">{t("store.title")}</div>
            <span className={`store-pill ${ent.isPro ? "is-pro" : ""}`}>
              {ent.isPro ? <Crown size="0.9em" /> : <ShieldCheck size="0.9em" />}
              <span>{ent.isPro ? t("store.editionBadgePro") : t("store.editionBadgeCommunity")}</span>
            </span>
          </div>
          <div className="store-sub">{t("store.sub")}</div>
        </div>

        <FocusGroup id="store-toolbar" className="store-header-actions">
          <TVButton
            autoFocus
            icon={<Plus />}
            aiLabel={t("store.btnAddSource")}
            onSelect={() => {
              setSourceError(null);
              setAddSourceOpen(true);
            }}
          >
            {t("store.btnAddSource")}
          </TVButton>
          <TVButton
            icon={<RefreshCw />}
            aiLabel={t("store.btnRefreshSources")}
            onSelect={() => {
              void handleRefreshSources();
            }}
          >
            {syncingSources ? "…" : t("store.btnRefreshSources")}
          </TVButton>
          {canOpenLocalDir && (
            <TVButton
              icon={<FolderOpen />}
              aiLabel={t("store.btnOpenDir")}
              onSelect={() => {
                NativeBridge.apps.openFolder();
                toast(t("store.toastOpenDir"));
              }}
            >
              {t("store.btnOpenDir")}
            </TVButton>
          )}
        </FocusGroup>
      </div>

      {/* Market Sources Section */}
      <div className="store-section">
        <div className="store-section-head">
          <div className="store-section-title">{t("store.sourcesTitle")}</div>
          <div className="store-section-meta">{t("store.sourcesMeta", { count: localizedSources.length })}</div>
        </div>

        {localizedSources.length === 0 ? (
          <div className="store-empty-market">
            <div className="store-empty-copy">
              <div className="store-empty-title">
                <Globe size="1.05em" /> {t("store.sourcesEmptyTitle")}
              </div>
              <div className="store-empty-desc">{t("store.sourcesEmptyDesc")}</div>
            </div>
            <FocusGroup id="store-empty-actions" className="store-empty-actions">
              <TVButton
                icon={<Sparkles />}
                onSelect={() => {
                  void handleAddSourceUrl(officialUrl);
                }}
              >
                {t("store.btnAddOfficialSource")}
              </TVButton>
              <TVButton
                icon={<Plus />}
                onSelect={() => {
                  setSourceError(null);
                  setAddSourceOpen(true);
                }}
              >
                {t("store.btnCustomSource")}
              </TVButton>
            </FocusGroup>
          </div>
        ) : (
          <div className="store-sources-wrap">
            <FocusGroup id="store-source-filters" className="store-source-pills">
              <TVButton
                size="md"
                active={selectedSourceId === "all"}
                onSelect={() => setSelectedSourceId("all")}
              >
                {t("store.allSourcesFilter", { count: totalMarketAppCount })}
              </TVButton>
              {localizedSources.map((src) => (
                <TVButton
                  key={src.id}
                  size="md"
                  active={selectedSourceId === src.id}
                  onSelect={() => setSelectedSourceId(src.id)}
                >
                  {`${src.name} (${src.apps.length})`}
                </TVButton>
              ))}
            </FocusGroup>

            <FocusGroup id="store-source-cards" className="store-cards-grid">
              {localizedSources.map((src) => (
                <div key={src.id} className="store-app-card store-source-card">
                  <div className="store-app-text" style={{ flex: 1 }}>
                    <div className="store-app-name-row">
                      <span className="store-app-name">{src.name}</span>
                      <span className="store-app-badge">{`${src.apps.length} apps`}</span>
                    </div>
                    <div className="store-app-desc">{src.description || src.url}</div>
                    {src.lastError && (
                      <div className="store-source-err">
                        {t("store.sourceErrorPrefix")}
                        {src.lastError}
                      </div>
                    )}
                    <div className="store-source-url">{src.url}</div>
                  </div>
                  <div className="store-card-actions">
                    <TVButton size="md" icon={<RefreshCw />} onSelect={() => void handleRefreshSources(src.id)}>
                      {t("common.refresh")}
                    </TVButton>
                    <TVButton size="md" icon={<Trash2 />} onSelect={() => void handleRemoveSource(src)}>
                      {t("common.remove")}
                    </TVButton>
                  </div>
                </div>
              ))}
            </FocusGroup>
          </div>
        )}
      </div>

      {/* Market Apps Grid */}
      {localizedSources.length > 0 && (
        <div className="store-section">
          <div className="store-section-head">
            <div className="store-section-title">{t("store.marketAppsTitle")}</div>
            <div className="store-section-meta">
              {t("store.marketAppsMeta", { count: marketCatalogItems.length })}
            </div>
          </div>

          {marketCatalogItems.length === 0 ? (
            <div className="store-arch-desc">{t("store.marketAppsEmpty")}</div>
          ) : (
            <FocusGroup id="store-market-apps" className="store-cards-grid">
              {marketCatalogItems.map(({ sourceId, sourceName, app }) => {
                const existing = installedById.get(app.id);
                const mounted = Boolean(existing && isExternalInstalled(app.id));
                const hasUpdate = Boolean(existing && compareVersions(app.version, existing.version) > 0);
                const isBusy = installingId === app.id;
                const layers =
                  app.iconLayers && app.iconLayers.length > 0
                    ? app.iconLayers
                    : app.iconUrl
                      ? [{ src: app.iconUrl, depth: 0 }]
                      : [];

                return (
                  <div key={`${sourceId}:${app.id}`} className="store-app-card">
                    <div className="store-app-info">
                      <div className="store-app-thumb" style={{ background: app.tint || "#0A84FF" }}>
                        {layers.map((l, idx) => (
                          <img key={idx} src={l.src} alt="" />
                        ))}
                      </div>
                      <div className="store-app-text">
                        <div className="store-app-name-row">
                          <span className="store-app-name">{app.name}</span>
                          <span className="store-app-badge">{app.category || app.runtime}</span>
                          <span className="store-tier-chip is-free">{`v${app.version}`}</span>
                          {mounted && (
                            <span className="store-tier-chip is-unlocked">
                              <Check size="0.8em" /> {t("common.installed")}
                            </span>
                          )}
                        </div>
                        <div className="store-app-desc">{app.description || app.id}</div>
                        <div className="store-source-url">
                          <GitBranch size="0.85em" style={{ verticalAlign: "-0.15em", marginRight: 5 }} />
                          {`${sourceName} · ${app.repoUrl || app.gitUrl}`}
                        </div>
                      </div>
                    </div>

                    <div className="store-card-actions">
                      {mounted ? (
                        <>
                          {hasUpdate && (
                            <TVButton
                              size="md"
                              icon={<ArrowUpCircle />}
                              onSelect={() => {
                                if (!isBusy) void handleInstallMarketApp({ sourceId, sourceName, app });
                              }}
                            >
                              {isBusy ? t("store.btnInstalling") : t("store.btnUpdate")}
                            </TVButton>
                          )}
                          <TVButton aiLabel={`${t("common.open")} ${app.name}`} onSelect={() => launch(app.id)}>
                            {t("common.open")}
                          </TVButton>
                          <TVButton
                            icon={<Trash2 />}
                            aiLabel={`${t("common.remove")} ${app.name}`}
                            onSelect={() => {
                              void deleteExternalApp(app.id, { removePackage: true });
                            }}
                          >
                            {t("common.remove")}
                          </TVButton>
                        </>
                      ) : (
                        <TVButton
                          icon={<Download />}
                          aiLabel={`${t("common.install")} ${app.name}`}
                          onSelect={() => {
                            if (!isBusy) void handleInstallMarketApp({ sourceId, sourceName, app });
                          }}
                        >
                          {isBusy ? t("store.btnInstalling") : t("common.install")}
                        </TVButton>
                      )}
                    </div>
                  </div>
                );
              })}
            </FocusGroup>
          )}
        </div>
      )}

      {/* Installed Local External Apps (from Apps/) */}
      {externalCatalog.length > 0 && (
        <div className="store-section">
          <div className="store-section-head">
            <div className="store-section-title">
              {t("store.localInstalledTitle", { count: externalCatalog.length })}
            </div>
            <div className="store-section-meta">{t("store.externalMeta", { count: externalCatalog.length })}</div>
          </div>

          <FocusGroup id="store-external-list" className="store-cards-grid">
            {externalCatalog.map((app) => {
              const mounted = isExternalInstalled(app.id);
              return (
                <StoreCard
                  key={app.id}
                  app={app}
                  badge={app.category || t("home.tierExternalTag")}
                  priceTag={app.version ? `v${app.version}` : mounted ? t("common.installed") : t("common.free")}
                >
                  {mounted ? (
                    <>
                      <TVButton aiLabel={`${t("common.open")} ${app.name}`} onSelect={() => launch(app.id)}>
                        {t("common.open")}
                      </TVButton>
                      <TVButton
                        icon={<Trash2 />}
                        aiLabel={`${t("common.remove")} ${app.name}`}
                        onSelect={() => {
                          void deleteExternalApp(app.id, { removePackage: true });
                        }}
                      >
                        {t("common.remove")}
                      </TVButton>
                    </>
                  ) : (
                    <TVButton
                      icon={<Download />}
                      aiLabel={`${t("common.install")} ${app.name}`}
                      onSelect={() => {
                        installExternalApp(app.id);
                        toast(t("store.toastInstalled", { name: app.name }));
                      }}
                    >
                      {t("common.install")}
                    </TVButton>
                  )}
                </StoreCard>
              );
            })}
          </FocusGroup>
        </div>
      )}

      {/* Commercial Pro Banner */}
      <div className={`store-pro-hero ${ent.isPro ? "is-unlocked" : ""}`}>
        <div className="store-pro-copy">
          <div className="store-pro-kicker">
            <Sparkles size="0.95em" />
            <span>{ent.isPro ? t("settings.proEditionPro") : t("settings.proEditionCommunity")}</span>
          </div>
          <div className="store-pro-title">
            {ent.isPro ? t("store.editionBadgePro") : t("store.proCardTitle")}
          </div>
          <div className="store-pro-desc">
            {ent.isPro
              ? t("store.proCardActiveDesc", { status: activeDesc })
              : t("store.proCardDesc")}
          </div>
        </div>

        <FocusGroup id="store-pro-actions" className="store-pro-actions">
          {!ent.isPro && !ent.trialUsed && (
            <TVButton icon={<Crown />} aiLabel={t("store.proBtnTrial")} onSelect={handleTrial}>
              {t("store.proBtnTrial")}
            </TVButton>
          )}
          <TVButton
            icon={<KeyRound />}
            aiLabel={t("store.proBtnActivate")}
            onSelect={() => {
              setKeyError(null);
              setLicenseOpen(true);
            }}
          >
            {t("store.proBtnActivate")}
          </TVButton>
          <TVButton
            icon={<ShieldCheck />}
            aiLabel={t("store.proBtnManage")}
            onSelect={() => launch("tv-settings", { route: "tab", params: { tab: "system" } })}
          >
            {t("store.proBtnManage")}
          </TVButton>
        </FocusGroup>
      </div>

      {/* Pro Perks Showcase */}
      <div className="store-section">
        <div className="store-section-head">
          <div className="store-section-title">{t("store.proPerksTitle")}</div>
          <div className="store-section-meta">{t("store.proPerksMeta")}</div>
        </div>

        <FocusGroup id="store-pro-perks" className="store-hero">
          <div className="store-arch-card">
            <div className="store-arch-title-row">
              <div className="store-arch-title">{t("store.perkGyroTitle")}</div>
              <span className={`store-tier-chip ${ent.isPro ? "is-unlocked" : "is-pro"}`}>
                {ent.isPro ? <Check size="0.8em" /> : <Crown size="0.8em" />} {t("common.pro")}
              </span>
            </div>
            <div className="store-arch-path">
              <Gamepad2 size="0.9em" style={{ verticalAlign: "-0.12em", marginRight: 6 }} />
              iOS Remote App · CoreMotion 60Hz
            </div>
            <div className="store-arch-desc">{t("store.perkGyroDesc")}</div>
          </div>

          <div className="store-arch-card">
            <div className="store-arch-title-row">
              <div className="store-arch-title">{t("store.perkCosmosTitle")}</div>
              <span className={`store-tier-chip ${ent.isPro ? "is-unlocked" : "is-pro"}`}>
                {ent.isPro ? <Check size="0.8em" /> : <Moon size="0.8em" />} {t("common.pro")}
              </span>
            </div>
            <div className="store-arch-desc">{t("store.perkCosmosDesc")}</div>
            <div style={{ marginTop: "auto", paddingTop: "calc(8 * var(--u))" }}>
              <TVButton
                size="md"
                icon={<Moon />}
                aiLabel={t("store.perkCosmosApply")}
                onSelect={() => {
                  if (!ent.isPro) {
                    toast(t("store.toastNeedPro"));
                    setLicenseOpen(true);
                    return;
                  }
                  updateSystemPrefs({ screensaverStyle: "cosmos" });
                  toast(t("store.toastProApplied"));
                }}
              >
                {t("store.perkCosmosApply")}
              </TVButton>
            </div>
          </div>

          <div className="store-arch-card">
            <div className="store-arch-title-row">
              <div className="store-arch-title">{t("store.perkOemTitle")}</div>
              <span className="store-tier-chip is-free">Cora Cloud</span>
            </div>
            <div className="store-arch-path">LICENSE + COMMERCIAL_LICENSE.md</div>
            <div className="store-arch-desc">{t("store.perkOemDesc")}</div>
          </div>
        </FocusGroup>
      </div>

      {/* Core System Apps */}
      <div className="store-section">
        <div className="store-section-head">
          <div className="store-section-title">{t("store.systemTitle")}</div>
          <div className="store-section-meta">{t("store.systemMeta")}</div>
        </div>

        <FocusGroup id="store-system-list" className="store-cards-grid">
          {systemApps.map((app) => (
            <StoreCard key={app.id} app={app} badge={app.category || t("home.tierSystemTag")}>
              {app.id !== "app-store" ? (
                <TVButton aiLabel={`${t("common.open")} ${app.name}`} onSelect={() => launch(app.id)}>
                  {t("common.open")}
                </TVButton>
              ) : (
                <span className="store-app-badge store-running-badge">
                  <Lock size="0.85em" /> {t("store.runningNow")}
                </span>
              )}
            </StoreCard>
          ))}
        </FocusGroup>
      </div>

      {/* Add Market Source Sheet */}
      <Sheet
        id="store-add-source-sheet"
        open={addSourceOpen}
        onClose={() => setAddSourceOpen(false)}
        title={t("store.modalAddTitle")}
        subtitle={t("store.modalAddSub")}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: "calc(18 * var(--u))" }}>
          <FocusGroup id="store-source-url-field">
            <TVTextField
              label={t("store.modalAddLabel")}
              value={sourceUrlInput}
              onChange={(v) => {
                setSourceUrlInput(v);
                setSourceError(null);
              }}
              placeholder={t("store.modalAddPlaceholder")}
              autoFocus
              onSubmit={() => {
                if (!addingSource) void handleAddSourceUrl(sourceUrlInput);
              }}
            />
          </FocusGroup>
          {sourceError && <div style={{ color: "#ff6961", fontSize: "calc(22 * var(--u))" }}>{sourceError}</div>}
          <FocusGroup id="store-source-url-btns" style={{ display: "flex", flexWrap: "wrap", gap: "calc(14 * var(--u))" }}>
            <TVButton
              icon={<Plus />}
              onSelect={() => {
                if (!addingSource) void handleAddSourceUrl(sourceUrlInput);
              }}
            >
              {addingSource ? "…" : t("store.modalAddSubmit")}
            </TVButton>
            <TVButton
              icon={<Sparkles />}
              onSelect={() => {
                setSourceUrlInput(officialUrl);
                setSourceError(null);
              }}
            >
              {t("store.modalAddFillOfficial")}
            </TVButton>
            <TVButton onSelect={() => setAddSourceOpen(false)}>{t("common.cancel")}</TVButton>
          </FocusGroup>
        </div>
      </Sheet>

      {/* Pro Activation Sheet */}
      <Sheet
        id="store-license-sheet"
        open={licenseOpen}
        onClose={() => setLicenseOpen(false)}
        title={t("settings.proModalTitle")}
        subtitle={t("settings.proModalSub", { devKey: ent.devTestKey })}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: "calc(18 * var(--u))" }}>
          <FocusGroup id="store-license-fields">
            <TVTextField
              label={t("settings.proModalInputLabel")}
              value={keyInput}
              onChange={(v) => {
                setKeyInput(v);
                setKeyError(null);
              }}
              placeholder={t("settings.proModalPlaceholder")}
              autoFocus
              onSubmit={handleActivateKey}
            />
          </FocusGroup>
          {keyError && <div style={{ color: "#ff6961", fontSize: "calc(22 * var(--u))" }}>{keyError}</div>}
          <FocusGroup id="store-license-btns" style={{ display: "flex", gap: "calc(14 * var(--u))" }}>
            <TVButton icon={<KeyRound />} onSelect={handleActivateKey}>
              {t("settings.proModalActivateBtn")}
            </TVButton>
            {!ent.trialUsed && !ent.isPro && (
              <TVButton
                icon={<Crown />}
                onSelect={() => {
                  setLicenseOpen(false);
                  handleTrial();
                }}
              >
                {t("store.proBtnTrial")}
              </TVButton>
            )}
            <TVButton onSelect={() => setLicenseOpen(false)}>{t("common.cancel")}</TVButton>
          </FocusGroup>
        </div>
      </Sheet>
    </TVScrollView>
  );
};

const StoreCard: React.FC<{
  app: AppManifest;
  badge: string;
  priceTag?: string;
  children: React.ReactNode;
}> = ({ app, badge, priceTag, children }) => (
  <div className="store-app-card">
    <div className="store-app-info">
      <div className="store-app-thumb" style={{ background: app.tint }}>
        {app.icon.layers.map((l, idx) => (
          <img key={idx} src={l.src} alt="" />
        ))}
      </div>
      <div className="store-app-text">
        <div className="store-app-name-row">
          <span className="store-app-name">{app.name}</span>
          <span className="store-app-badge">{badge}</span>
          {priceTag && <span className="store-tier-chip is-free">{priceTag}</span>}
        </div>
        <div className="store-app-desc">{app.description || app.id}</div>
      </div>
    </div>
    <div className="store-card-actions">{children}</div>
  </div>
);

export default AppStoreApp;
