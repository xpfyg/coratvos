import React, { useState } from "react";
import {
  Check,
  Crown,
  Download,
  FolderOpen,
  Gamepad2,
  KeyRound,
  Lock,
  Moon,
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
  type AppProps
} from "@cora/sdk";
import "./store.css";

export const AppStoreApp: React.FC<AppProps> = () => {
  const {
    systemApps,
    externalCatalog,
    isExternalInstalled,
    installExternalApp,
    uninstallExternalApp,
    refreshApps,
    launch,
    toast
  } = useSystem();
  const { t } = useI18n();
  const ent = useCommercialEntitlement();

  const [licenseOpen, setLicenseOpen] = useState(false);
  const [keyInput, setKeyInput] = useState("");
  const [keyError, setKeyError] = useState<string | null>(null);

  useRemoteProfile({ scene: "app.installed", activeAppName: t("store.title") });

  useAIContext({
    mode: "commercial-store",
    edition: ent.edition,
    plan: ent.plan,
    systemAppIds: systemApps.map((a) => a.id),
    externalApps: externalCatalog.map((a) => ({
      id: a.id,
      name: a.name,
      kind: a.kind,
      installed: isExternalInstalled(a.id)
    }))
  });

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
            icon={<RefreshCw />}
            aiLabel={t("store.btnScan")}
            onSelect={() => {
              void refreshApps().then(() => toast(t("store.toastScan")));
            }}
          >
            {t("store.btnScan")}
          </TVButton>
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
        </FocusGroup>
      </div>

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
              <span className="store-tier-chip is-free">GPLv3 / OEM</span>
            </div>
            <div className="store-arch-path">LICENSE + COMMERCIAL_LICENSE.md</div>
            <div className="store-arch-desc">{t("store.perkOemDesc")}</div>
          </div>
        </FocusGroup>
      </div>

      <div className="store-section">
        <div className="store-section-head">
          <div className="store-section-title">{t("store.externalTitle")}</div>
          <div className="store-section-meta">{t("store.externalMeta", { count: externalCatalog.length })}</div>
        </div>

        <FocusGroup id="store-external-list" className="store-cards-grid">
          {externalCatalog.map((app) => {
            const installed = isExternalInstalled(app.id);
            return (
              <StoreCard
                key={app.id}
                app={app}
                badge={app.category || t("home.tierExternalTag")}
                priceTag={installed ? t("common.installed") : t("common.free")}
              >
                {installed ? (
                  <>
                    <TVButton aiLabel={`${t("common.open")} ${app.name}`} onSelect={() => launch(app.id)}>
                      {t("common.open")}
                    </TVButton>
                    <TVButton
                      icon={<Trash2 />}
                      aiLabel={`${t("common.remove")} ${app.name}`}
                      onSelect={() => {
                        uninstallExternalApp(app.id);
                        toast(t("store.toastRemoved", { name: app.name }));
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
