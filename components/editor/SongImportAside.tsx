"use client";

import { motion } from "framer-motion";
import { Music2, PencilLine, Save } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { MotionPresence, useAppReducedMotion } from "@/components/motion/AppMotionProvider";
import { AdaptiveAlbumArtwork } from "@/components/preview/AdaptiveAlbumArtwork";
import { proxiedImageUrl } from "@/lib/image-utils";
import type { createT } from "@/lib/i18n";
import {
  motionDurations,
  motionEasings,
  reducedMotionTransition
} from "@/lib/motion/tokens";
import { settingsCopy } from "@/lib/settings/copy";
import type { Locale, SongInfo } from "@/lib/types";

export type SongImportAsideProps = {
  song: SongInfo;
  locale: Locale;
  manualForm: ReactNode;
  manualExpanded: boolean;
  manualRegionId: string;
  manualButtonRef: RefObject<HTMLButtonElement | null>;
  t: ReturnType<typeof createT>;
  manualSavePending?: boolean;
  onEdit: () => void;
  onSave: () => void;
  onCancel: () => void;
};

/**
 * Companion column for the focused song-search step. The metadata summary and
 * manual editor occupy the same panel so switching modes never appends a second
 * section below the preview.
 */
export function SongImportAside({
  song,
  locale,
  manualForm,
  manualExpanded,
  manualRegionId,
  manualButtonRef,
  t,
  manualSavePending = false,
  onEdit,
  onSave,
  onCancel
}: SongImportAsideProps) {
  const reduceMotion = useAppReducedMotion();
  const panelRef = useRef<HTMLElement | null>(null);
  const manualEditorRef = useRef<HTMLFormElement | null>(null);
  const coverPreviewHostRef = useRef<HTMLDivElement | null>(null);
  const [coverPreviewBaseSize, setCoverPreviewBaseSize] = useState(320);
  const copy = settingsCopy[locale];
  const coverUrl = song.proxiedCoverUrl || (song.coverUrl ? proxiedImageUrl(song.coverUrl) : "");
  const transition = reduceMotion
    ? reducedMotionTransition
    : { duration: motionDurations.slow, ease: motionEasings.emphasized };

  useEffect(() => {
    if (!manualExpanded) return;
    const frame = window.requestAnimationFrame(() => {
      panelRef.current?.scrollTo({ top: 0 });
      manualEditorRef.current
        ?.querySelector<HTMLInputElement>('input:not([type="file"])')
        ?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [manualExpanded]);

  useLayoutEffect(() => {
    // Returning from the manual form mounts a new artwork host.
    if (manualExpanded) return;
    const host = coverPreviewHostRef.current;
    if (!host) return;
    const measure = () => {
      if (host.clientWidth > 0) setCoverPreviewBaseSize(host.clientWidth);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    measure();
    return () => observer.disconnect();
  }, [manualExpanded]);

  return (
    <aside
      className="song-import-aside h-full min-w-0"
      data-testid="song-import-aside"
      aria-label={t("songInfo")}
    >
      <section
        ref={panelRef}
        id={manualRegionId}
        role="region"
        className="relative h-full min-w-0 overflow-x-hidden overflow-y-auto"
        data-song-import-panel="true"
        data-song-info-view={manualExpanded ? "editor" : "summary"}
        aria-label={manualExpanded ? t("manualOverride") : t("songInfo")}
      >
        <MotionPresence initial={false} mode="popLayout">
          {manualExpanded ? (
            <motion.form
              key="song-info-editor"
              ref={manualEditorRef}
              data-testid="song-info-editor"
              className="grid min-h-full min-w-0 content-start [&>section]:border-0 [&>section]:pt-0"
              initial={reduceMotion ? { opacity: 0, x: 0 } : { opacity: 0, x: 72 }}
              animate={{ opacity: 1, x: 0 }}
              exit={reduceMotion ? { opacity: 0, x: 0 } : { opacity: 0, x: 72 }}
              transition={transition}
              onSubmit={(event) => {
                event.preventDefault();
                if (!manualSavePending) onSave();
              }}
            >
              {manualForm}
              <div className="song-info-actions mt-5 flex flex-wrap items-center justify-end gap-2 border-t border-[rgb(var(--panel-border))]">
                <button
                  type="button"
                  data-testid="song-info-cancel"
                  className="app-button control-focus inline-flex h-10 items-center justify-center rounded-lg px-4 text-sm font-semibold"
                  disabled={manualSavePending}
                  onClick={onCancel}
                >
                  {copy.cancel}
                </button>
                <button
                  type="submit"
                  data-testid="song-info-save"
                  disabled={manualSavePending}
                  className="control-variant-primary control-focus control-disabled inline-flex h-10 items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold"
                >
                  <Save className="h-4 w-4" aria-hidden="true" />
                  {copy.save}
                </button>
              </div>
            </motion.form>
          ) : (
            <motion.div
              key="song-info-summary"
              data-testid="song-info-summary"
              className="flex min-h-full min-w-0 flex-col"
              initial={reduceMotion ? { opacity: 0, x: 0 } : { opacity: 0, x: -72 }}
              animate={{ opacity: 1, x: 0 }}
              exit={reduceMotion ? { opacity: 0, x: 0 } : { opacity: 0, x: -72 }}
              transition={transition}
            >
              <div className="mb-3 flex items-center justify-between gap-3">
                <div>
                  <h2 className="app-text-primary mt-1 text-sm font-bold">
                    {t("songInfo")}
                  </h2>
                </div>
              </div>

              <div
                ref={coverPreviewHostRef}
                className="song-info-cover mx-auto flex w-full items-center justify-center"
              >
                {coverUrl ? (
                  <AdaptiveAlbumArtwork
                    sourceUrl={coverUrl}
                    baseSize={coverPreviewBaseSize}
                    maxWidth={coverPreviewBaseSize}
                    maxHeight={coverPreviewBaseSize}
                    borderRadius={8}
                    className="control-surface"
                    testId="song-import-cover"
                  />
                ) : (
                  <div
                    className="control-surface flex items-center justify-center rounded-lg"
                    data-testid="song-import-cover"
                    style={{ width: coverPreviewBaseSize, height: coverPreviewBaseSize }}
                  >
                    <Music2 className="app-text-subtle size-10" aria-hidden="true" />
                  </div>
                )}
              </div>

              <dl className="my-4 grid min-w-0 gap-3 border-t border-[rgb(var(--panel-border))] pt-4">
                <div className="min-w-0">
                  <dt className="app-text-subtle text-[10px] font-semibold uppercase tracking-[0.14em]">{t("title")}</dt>
                  <dd className="app-text-primary mt-1 truncate text-base font-semibold" title={song.title || t("untitled")}>
                    {song.title || t("untitled")}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="app-text-subtle text-[10px] font-semibold uppercase tracking-[0.14em]">{t("artist")}</dt>
                  <dd
                    className="app-text-primary mt-1 truncate text-sm"
                    title={song.artist || t("unknownArtist")}
                  >
                    {song.artist || t("unknownArtist")}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="app-text-subtle text-[10px] font-semibold uppercase tracking-[0.14em]">{t("album")}</dt>
                  <dd className="app-text-primary mt-1 truncate text-sm" title={song.album || "—"}>
                    {song.album || "—"}
                  </dd>
                </div>
              </dl>

              <div className="song-info-actions mt-auto flex justify-end border-t border-[rgb(var(--panel-border))]">
                <button
                  ref={manualButtonRef}
                  type="button"
                  data-testid="song-info-toggle"
                  aria-expanded="false"
                  aria-controls={manualRegionId}
                  onClick={onEdit}
                  className="app-button control-focus inline-flex h-10 items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold"
                >
                  <PencilLine className="size-4" aria-hidden="true" />
                  {t("manualOverride")}
                </button>
              </div>
            </motion.div>
          )}
        </MotionPresence>
      </section>
    </aside>
  );
}
