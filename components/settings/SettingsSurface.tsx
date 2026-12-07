"use client";

import { motion, type Transition } from "framer-motion";
import { Loader2, RotateCcw, Search, Settings } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { recordRenderBoundary } from "@/components/editor/render-boundary-diagnostics";
import type { ToastNotifier } from "@/components/feedback/AppToast";
import { SurfaceCloseButton } from "@/components/layout/SurfaceCloseButton";
import { AboutSettingsSection } from "@/components/settings/AboutSettingsSection";
import { SupportAuthorSection } from "@/components/settings/SupportAuthorSection";
import { AiSettingsSection } from "@/components/settings/AiSettingsSection";
import { productivityCopy } from "@/lib/editor-productivity-copy";
import { AppearanceSettingsSection } from "@/components/settings/AppearanceSettingsSection";
import { ExportSettingsSection } from "@/components/settings/ExportSettingsSection";
import { GeneralSettingsSection } from "@/components/settings/GeneralSettingsSection";
import { ActionButton } from "@/components/ui/controls";
import { useAppReducedMotion } from "@/components/motion/AppMotionProvider";
import { SettingsHistoryBar, type SettingsBreadcrumb } from "@/components/settings/SettingsHistoryBar";
import { SettingsPageHeading } from "@/components/settings/SettingsLayout";
import { getSettingsTabs, SettingsNavigation } from "@/components/settings/SettingsNavigation";
import type { SettingsDestination, SettingsHistoryState, SettingsTabId } from "@/components/settings/settings-model";
import {
  createSettingsDestination,
  getSettingsRouteBreadcrumbs,
  normalizeSettingsDestination,
  sameSettingsDestination
} from "@/components/settings/settings-routing";
import { useSettingsWorkspace } from "@/components/settings/useSettingsWorkspace";
import type { AISettingsSummary } from "@/lib/ai/types";
import { getAIPromptUiCopy } from "@/lib/ai/prompt-ui-copy";
import { getAIUiCopy } from "@/lib/ai/ui-copy";
import { createT } from "@/lib/i18n";
import { opacityTransition, reducedMotionTransition, tabPanelVariants } from "@/lib/motion/tokens";
import { settingsCopy } from "@/lib/settings/copy";
import type { AppPreferencesPersistenceOptions } from "@/lib/settings/app-preferences";
import type { UserSettings } from "@/lib/settings/types";
import type { Locale } from "@/lib/types";
import type { SettingsPersistenceIssueChange } from "@/lib/settings/persistence-issue";

type SettingsSurfaceProps = {
  isActive: boolean;
  requestedTab?: SettingsTabId;
  locale: Locale;
  userSettings: UserSettings;
  isDesktopShell: boolean;
  transition: Transition;
  onLocaleChange: (locale: Locale) => void;
  onUserSettingsPreview: (settings: UserSettings) => void;
  onUserSettingsChange: (settings: UserSettings, options?: AppPreferencesPersistenceOptions) => void | Promise<void>;
  onClose: () => void;
  onSaved: (settings: AISettingsSummary, message?: string) => void;
  onNotify: ToastNotifier;
  onPersistenceIssueChange: SettingsPersistenceIssueChange;
};

export function SettingsSurface({
  isActive,
  requestedTab,
  locale,
  userSettings,
  isDesktopShell,
  transition,
  onLocaleChange,
  onUserSettingsPreview,
  onUserSettingsChange,
  onClose,
  onSaved,
  onNotify,
  onPersistenceIssueChange
}: SettingsSurfaceProps) {
  recordRenderBoundary("Settings");
  const copy = settingsCopy[locale];
  const aiCopy = getAIUiCopy(locale);
  const t = useMemo(() => createT(locale), [locale]);
  const reduceMotion = useAppReducedMotion();
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const contentScrollRef = useRef<HTMLDivElement | null>(null);
  const tabs = useMemo(() => getSettingsTabs(copy), [copy]);
  const [history, setHistory] = useState<SettingsHistoryState>(() => ({
    entries: [createSettingsDestination(requestedTab ?? "general")],
    index: 0
  }));
  const destination = history.entries[history.index] ?? createSettingsDestination("general");
  const workspace = useSettingsWorkspace({
    open: isActive,
    loadAI: isActive && destination.section === "ai",
    requestedTab,
    locale,
    userSettings,
    onLocaleChange,
    onUserSettingsPreview,
    onUserSettingsChange,
    onClose,
    onSaved,
    onNotify,
    onPersistenceIssueChange
  });
  const activeTab = tabs.find((tab) => tab.id === destination.section) ?? tabs[0];
  const destinationScrollKey = `${destination.section}:${destination.path.join("/")}`;
  const promptCopy = getAIPromptUiCopy(locale);
  const breadcrumbs = useMemo<SettingsBreadcrumb[]>(() => {
    return getSettingsRouteBreadcrumbs(destination, activeTab.label, {
      locale,
      settings: workspace.settings
    });
  }, [activeTab.label, destination, locale, workspace.settings]);
  const tabVariants = tabPanelVariants(reduceMotion);
  const tabTransition = reduceMotion ? reducedMotionTransition : opacityTransition;
  const showHistoryBar = history.entries.length > 1 || breadcrumbs.length > 1;
  const saveStatus = workspace.saveState === "saved"
    ? null
    : workspace.saveState === "pending"
      ? { label: aiCopy.changesPending, dotClass: "bg-amber-300" }
      : workspace.saveState === "saving"
        ? { label: aiCopy.saving, dotClass: "animate-pulse bg-amber-300" }
        : {
            label: workspace.syncErrorKind === "load" ? aiCopy.loadFailed : aiCopy.saveFailed,
            dotClass: "bg-rose-300"
          };

  const navigateDestination = useCallback((next: SettingsDestination, options?: { replace?: boolean }) => {
    setHistory((current) => {
      const normalized = normalizeSettingsDestination(next);
      const active = current.entries[current.index];
      if (sameSettingsDestination(active, normalized)) return current;
      if (options?.replace) {
        const entries = [...current.entries];
        entries[current.index] = normalized;
        return { entries, index: current.index };
      }
      // New navigation truncates the forward branch just like browser history.
      const entries = [...current.entries.slice(0, current.index + 1), normalized];
      return { entries, index: entries.length - 1 };
    });
  }, []);

  const moveHistory = useCallback((delta: number) => {
    setHistory((current) => ({
      ...current,
      index: Math.max(0, Math.min(current.entries.length - 1, current.index + delta))
    }));
  }, []);

  useEffect(() => {
    if (!isActive) return;
    // Each settings opening starts a fresh, discoverable local navigation session.
    const tab = requestedTab ?? workspace.activeTab;
    setHistory({ entries: [createSettingsDestination(tab)], index: 0 });
  }, [isActive]);

  useEffect(() => {
    if (!isActive || workspace.activeTab === destination.section) return;
    workspace.setActiveTab(destination.section);
  }, [destination.section, isActive, workspace.activeTab, workspace.setActiveTab]);

  useEffect(() => {
    if (!isActive) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !workspace.isClearingApiKey) {
        workspace.closeWorkspace();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isActive, workspace.isClearingApiKey, workspace.closeWorkspace]);

  useEffect(() => {
    if (!isActive) return;
    // Do not let focus scroll the transformed wing into place before its slide completes.
    const frame = window.requestAnimationFrame(() => closeButtonRef.current?.focus({ preventScroll: true }));
    return () => window.cancelAnimationFrame(frame);
  }, [isActive]);

  useEffect(() => {
    if (!isActive || !contentScrollRef.current) return;
    // Pages stay mounted, but a newly selected destination should not inherit
    // another page's scroll position and appear to open below its heading.
    contentScrollRef.current.scrollTop = 0;
  }, [destinationScrollKey, isActive]);

  return (
    <motion.section
      aria-hidden={!isActive}
      aria-labelledby="settings-surface-title"
      className={[
        "settings-surface settings-wing absolute inset-0 z-20 flex min-w-0 flex-col overflow-hidden",
        isActive ? "pointer-events-auto" : "pointer-events-none"
      ].join(" ")}
      data-testid="settings-surface"
      data-surface-state={isActive ? "open" : "closed"}
      animate={{
        x: reduceMotion ? "0%" : isActive ? "0%" : "100%",
        opacity: reduceMotion ? (isActive ? 1 : 0) : 1
      }}
      initial={false}
      inert={!isActive ? true : undefined}
      transition={transition}
    >
      <header className="settings-wing__header">
        <div className="settings-wing__identity min-w-0">
          <div className="flex min-w-0 items-center gap-3">
            <span className="settings-wing__icon" aria-hidden="true">
              <Settings className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <h1 id="settings-surface-title" className="app-text-primary truncate text-xl font-black tracking-normal sm:text-3xl">{copy.settings}</h1>
              <p className="app-text-subtle mt-1 hidden truncate text-sm md:block">{copy.description}</p>
            </div>
          </div>
        </div>
        <div className="settings-wing__actions flex shrink-0 items-center gap-2 sm:gap-3">
          {saveStatus ? (
            <span className="app-text-subtle hidden items-center gap-2 text-xs sm:flex" role="status" aria-live="polite">
              <span className={["h-1.5 w-1.5 rounded-full", saveStatus.dotClass].join(" ")} />
              {saveStatus.label}
            </span>
          ) : null}
          <button
            type="button"
            data-testid="settings-command-button"
            className="app-button control-focus inline-flex h-10 items-center justify-center gap-2 rounded-lg px-3 text-sm font-semibold"
            aria-label={productivityCopy[locale].commands}
            aria-keyshortcuts="Control+K Meta+K"
            title={`${productivityCopy[locale].commands} · Ctrl+K`}
            onClick={() => window.dispatchEvent(new Event("lyrics-card:open-commands"))}
          >
            <Search className="h-4 w-4" aria-hidden="true" />
            <span>{productivityCopy[locale].search}</span>
          </button>
          <SurfaceCloseButton
            buttonRef={closeButtonRef}
            onClick={workspace.closeWorkspace}
            disabled={workspace.isClearingApiKey}
            label={copy.close}
            testId="settings-close-button"
          />
        </div>
        {showHistoryBar ? (
          <SettingsHistoryBar
            backLabel={promptCopy.back}
            forwardLabel={promptCopy.forward}
            breadcrumbs={breadcrumbs}
            canGoBack={history.index > 0}
            canGoForward={history.index < history.entries.length - 1}
            onBack={() => moveHistory(-1)}
            onForward={() => moveHistory(1)}
            onNavigate={navigateDestination}
          />
        ) : null}
      </header>

      <div className="settings-wing__body">
        <SettingsNavigation
          tabs={tabs}
          active={destination.section}
          isActive={isActive}
          onChange={(tab) => navigateDestination(createSettingsDestination(tab))}
          ariaLabel={copy.settings}
        />

        <div ref={contentScrollRef} className="settings-wing__content-scroll">
          <div
            className={[
              "settings-wing__content settings-content-layout",
              activeTab.contentWidth === "wide" ? "settings-wing__content--wide" : "settings-wing__content--narrow"
            ].join(" ")}
          >
            {tabs.map((tab) => {
              const selected = tab.id === destination.section;
              const TabIcon = tab.icon;
              // Keep tab state mounted, but remove inactive panels from interaction and accessibility.
              return (
              <motion.div
                key={tab.id}
                hidden={!selected}
                aria-hidden={!selected}
                inert={!selected ? true : undefined}
                className="mt-2"
                data-settings-panel={tab.id}
                variants={tabVariants}
                initial={false}
                animate={selected ? "animate" : "initial"}
                transition={tabTransition}
              >
                <div className="settings-page-body">
                  {tab.id === "ai" ? (
                    workspace.isLoading ? (
                      <div className="app-text-subtle flex items-center gap-2 p-2 text-sm">
                        <Loader2 className="h-4 w-4 animate-spin" />
                        {copy.ai}
                      </div>
                    ) : workspace.aiInitialized ? (
                      <AiSettingsSection
                        open={isActive}
                        path={destination.path}
                        settings={workspace.settings}
                        apiKey={workspace.apiKey}
                        hasApiKey={workspace.hasApiKey}
                        locale={locale}
                        copy={aiCopy}
                        isClearingApiKey={workspace.isClearingApiKey}
                        onSettingsChange={workspace.setSettings}
                        onApiKeyChange={workspace.setApiKey}
                        onClearApiKey={workspace.handleClearApiKey}
                        onTestConnection={workspace.handleTestConnection}
                        onNavigate={(path, options) => navigateDestination(createSettingsDestination("ai", path), options)}
                      />
                    ) : workspace.syncErrorKind === "load" ? (
                      <div className="status-danger grid gap-3 rounded-xl border p-4" role="alert">
                        <p className="text-sm">{workspace.error || aiCopy.settingsLoadFailed}</p>
                        <ActionButton size="sm" onClick={workspace.retryAISettingsLoad} leftIcon={<RotateCcw className="h-4 w-4" />}>
                          {settingsCopy[locale].retryLoad}
                        </ActionButton>
                      </div>
                    ) : (
                      <div data-testid="ai-settings-not-loaded" />
                    )
                  ) : (
                    <>
                      {!(tab.id === "about" && destination.section === "about" && destination.path[0] === "support") ? <SettingsPageHeading
                        className="mb-5"
                        icon={<TabIcon className="h-5 w-5" />}
                        title={tab.label}
                        description={tab.description}
                        testId={`settings-page-heading-${tab.id}`}
                      /> : null}
                      {tab.id === "general" ? (
                        <GeneralSettingsSection
                          locale={locale}
                          copy={copy}
                          settings={workspace.draft}
                          showImportHistorySettings={isDesktopShell}
                          onLocaleChange={workspace.handleLocaleChange}
                          onChange={workspace.updateDraft}
                        />
                      ) : tab.id === "appearance" ? (
                        <AppearanceSettingsSection settings={workspace.draft} locale={locale} copy={copy} onChange={workspace.updateDraft} isDesktopShell={isDesktopShell} />
                      ) : tab.id === "export" ? (
                        <ExportSettingsSection settings={workspace.draft} copy={copy} onChange={workspace.updateDraft} />
                      ) : (
                        destination.section === "about" && destination.path[0] === "support" ? <SupportAuthorSection copy={copy} /> :
                        <AboutSettingsSection copy={copy} t={t} locale={locale} onSupport={() => navigateDestination(createSettingsDestination("about", ["support"]))} />
                      )}
                    </>
                  )}
                </div>
              </motion.div>
              );
            })}

            {workspace.error ? (
              <p role="alert" className="status-danger mt-4 rounded-xl border px-4 py-3 text-sm">{workspace.error}</p>
            ) : null}
          </div>
        </div>
      </div>
    </motion.section>
  );
}
