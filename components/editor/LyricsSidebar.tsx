"use client";

import { motion } from "framer-motion";
import { Eraser, Languages, ListChecks, X } from "lucide-react";
import type { CSSProperties, ReactNode, Ref } from "react";
import type { LyricsCommandIntent } from "@/components/editor/LyricsCommandBar";
import {
  LyricsCleanupPanel,
  type LyricsSidebarPanelProps,
  LyricsTranslationPanel
} from "@/components/editor/LyricsSidebarPanels";
import {
  LYRICS_SIDEBAR_TABS,
  type LyricsSidebarPage,
  useLyricsSidebarNavigation
} from "@/components/editor/hooks/useLyricsSidebarNavigation";
import type { LyricsWorkspaceCopy } from "@/components/editor/lyrics-workspace-copy";
import type { LyricsSidebarTab } from "@/lib/lyrics-document";
import { reducedMotionTransition, sidebarPageTransition } from "@/lib/motion/tokens";
import { cn } from "@/lib/utils";

type LyricsSidebarProps = LyricsSidebarPanelProps & {
  reviewPanel: ReactNode;
  reviewCount: number;
  activeTab: LyricsSidebarTab;
  open: boolean;
  mobileDrawer: boolean;
  focusIntent: LyricsCommandIntent | null;
  aiPanel?: ReactNode;
  translationHome?: boolean;
  toolNavigation?: boolean;
  onTabChange: (tab: LyricsSidebarTab) => void;
  onCloseDrawer: () => void;
  onIntentHandled: () => void;
  onCloseAITranslate: () => void;
  onCancelAITranslate: () => void;
};

const SIDEBAR_PAGE_INDEX: Record<LyricsSidebarPage, number> = {
  cleanup: 0,
  translation: 1,
  review: 2,
  ai: 3
};

const SCROLLABLE_PAGE_CLASS = "overflow-x-hidden overflow-y-auto overscroll-contain p-3 [scrollbar-gutter:stable]";

const TAB_META: Record<LyricsSidebarTab, { label: (copy: LyricsWorkspaceCopy) => string; Icon: typeof Eraser }> = {
  cleanup: { label: (copy) => copy.cleanupTab, Icon: Eraser },
  translation: { label: (copy) => copy.translationTab, Icon: Languages },
  review: { label: (copy) => copy.reviewTab, Icon: ListChecks }
};

export function LyricsSidebar(props: LyricsSidebarProps) {
  const {
    copy,
    activeTab,
    open,
    mobileDrawer,
    focusIntent,
    aiPanel,
    translationHome = false,
    isAITranslating,
    onTabChange,
    onCloseDrawer,
    onIntentHandled,
    onCloseAITranslate,
    onCancelAITranslate
  } = props;

  const {
    activePage,
    aiButtonRef,
    aiPageRef,
    closeDrawerButtonRef,
    focusEnteredPage,
    onDrawerKeyDown,
    onTabKeyDown,
    reducedMotion,
    renderedAiPanel,
    viewportRef,
    visibleTransitionFrom
  } = useLyricsSidebarNavigation({
    activeTab,
    open,
    mobileDrawer,
    focusIntent,
    aiPanel,
    translationHome,
    toolNavigation: props.toolNavigation,
    isAITranslating,
    onTabChange,
    onCloseDrawer,
    onIntentHandled,
    onCloseAITranslate,
    onCancelAITranslate
  });

  const deckPages: Array<{
    page: LyricsSidebarPage;
    id?: string;
    labelledBy: string;
    testId?: string;
    className: string;
    pageRef?: Ref<HTMLElement>;
    content: ReactNode;
  }> = [
    {
      page: "cleanup",
      id: "lyrics-sidebar-panel-cleanup",
      labelledBy: "lyrics-sidebar-tab-cleanup",
      testId: "lyrics-sidebar-panel-cleanup",
      className: SCROLLABLE_PAGE_CLASS,
      content: <LyricsCleanupPanel {...props} />
    },
    {
      page: "translation",
      id: !aiPanel || translationHome ? "lyrics-sidebar-panel-translation" : undefined,
      labelledBy: "lyrics-sidebar-tab-translation",
      testId: "lyrics-translation-home-page",
      className: SCROLLABLE_PAGE_CLASS,
      content: <LyricsTranslationPanel {...props} aiButtonRef={aiButtonRef} />
    },
    {
      page: "review",
      id: "lyrics-sidebar-panel-review",
      labelledBy: "lyrics-sidebar-tab-review",
      testId: "lyrics-sidebar-panel-review",
      className: SCROLLABLE_PAGE_CLASS,
      content: props.reviewPanel
    },
    {
      page: "ai",
      id: aiPanel && !translationHome ? "lyrics-sidebar-panel-translation" : undefined,
      labelledBy: "lyrics-sidebar-tab-translation",
      testId: renderedAiPanel ? "lyrics-translation-ai-page" : undefined,
      className: "overflow-hidden",
      pageRef: aiPageRef,
      content: renderedAiPanel
    }
  ];

  return (
    <aside
      id="lyrics-workspace-sidebar"
      aria-label={copy.sidebar}
      aria-modal={mobileDrawer ? true : undefined}
      role={mobileDrawer ? "dialog" : undefined}
      hidden={!open}
      onKeyDown={onDrawerKeyDown}
      className={cn(
        "lyrics-sidebar settings-content-layout app-text-muted h-full min-h-0 min-w-0 overflow-hidden",
        mobileDrawer && "lyrics-sidebar--drawer"
      )}
      data-testid="lyrics-sidebar"
      data-mobile-drawer={mobileDrawer ? "true" : "false"}
      data-active-tab={activeTab}
    >
      <div className="flex h-full min-h-0 flex-col">
        <header className="lyrics-sidebar-header flex shrink-0 items-center gap-2 border-b border-[rgb(var(--panel-border))] p-2">
          <div
            role="tablist"
            aria-label={copy.sidebar}
            className="segmented-control lyrics-sidebar-tabs grid min-w-0 flex-1 grid-cols-3"
            style={{
              "--segmented-count": 3,
              "--segmented-active-translate": `${LYRICS_SIDEBAR_TABS.indexOf(activeTab) * 100}%`
            } as CSSProperties}
          >
            <span className="segmented-control__active-indicator" aria-hidden="true" />
            {LYRICS_SIDEBAR_TABS.map((tab) => {
              const { label, Icon } = TAB_META[tab];
              const text = label(copy);
              const selected = activeTab === tab;
              return (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-label={text}
                  aria-controls={`lyrics-sidebar-panel-${tab}`}
                  id={`lyrics-sidebar-tab-${tab}`}
                  className={cn(
                    "segmented-control__item lyrics-sidebar-tab control-focus relative flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-semibold transition",
                    selected ? "app-text-primary" : "app-text-subtle"
                  )}
                  data-selected={selected ? "true" : "false"}
                  onClick={() => onTabChange(tab)}
                  onKeyDown={(event) => onTabKeyDown(event, tab)}
                  tabIndex={selected ? 0 : -1}
                  data-testid={`lyrics-sidebar-tab-${tab}`}
                >
                  <Icon className="size-3.5" />
                  <span className="min-w-0 whitespace-normal break-words">{text}</span>
                  {tab === "review" && props.reviewCount > 0 ? (
                    <span aria-hidden="true" className="status-warning rounded px-1 text-[10px]">
                      {Math.min(99, props.reviewCount)}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
          {mobileDrawer ? (
            <button
              ref={closeDrawerButtonRef}
              type="button"
              className="app-button control-focus relative flex size-9 items-center justify-center rounded-md"
              onClick={onCloseDrawer}
              aria-label={copy.closeDrawer}
              title={copy.closeDrawer}
              aria-pressed={false}
              data-testid="lyrics-sidebar-close-drawer"
            >
              <X className="size-4" />
            </button>
          ) : null}
        </header>

        <div className="min-h-0 flex-1 overflow-hidden" data-testid="lyrics-sidebar-panels">
          <div
            ref={viewportRef}
            tabIndex={-1}
            className="relative h-full min-h-0 overflow-hidden focus:outline-none"
            data-testid="lyrics-translation-page-viewport"
            data-sidebar-page={activePage}
            data-translation-page={aiPanel && !translationHome ? "ai" : "home"}
            data-reduced-motion={reducedMotion ? "true" : "false"}
          >
            {deckPages.map((entry) => {
              const active = entry.page === activePage;
              const exiting = entry.page === visibleTransitionFrom;
              const visible = active || exiting;
              const offset = SIDEBAR_PAGE_INDEX[entry.page] - SIDEBAR_PAGE_INDEX[activePage];
              return (
                <motion.section
                  key={entry.page}
                  ref={entry.pageRef}
                  id={entry.id}
                  role="tabpanel"
                  tabIndex={-1}
                  aria-labelledby={entry.labelledBy}
                  aria-hidden={active ? undefined : true}
                  inert={active ? undefined : true}
                  hidden={!visible}
                  initial={false}
                  animate={{
                    opacity: reducedMotion ? (active ? 1 : 0) : (visible ? 1 : 0),
                    x: reducedMotion ? "0%" : offset < 0 ? "-100%" : offset > 0 ? "100%" : "0%"
                  }}
                  transition={reducedMotion ? reducedMotionTransition : sidebarPageTransition}
                  onAnimationComplete={() => {
                    if (active) focusEnteredPage(entry.page);
                  }}
                  className={cn("absolute inset-0 h-full min-h-0", entry.className)}
                  data-lyrics-sidebar-page={entry.page}
                  data-testid={entry.testId}
                  data-page-active={active ? "true" : "false"}
                  style={{
                    pointerEvents: active ? "auto" : "none",
                    zIndex: active ? 2 : exiting ? 1 : 0
                  }}
                >
                  {entry.content}
                </motion.section>
              );
            })}
          </div>
        </div>
      </div>
    </aside>
  );
}
