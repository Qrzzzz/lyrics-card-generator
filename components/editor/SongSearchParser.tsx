"use client";

import { Search, Music2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { AdaptiveAlbumArtwork } from "@/components/preview/AdaptiveAlbumArtwork";
import { ActionButton, Input, Label, Section } from "@/components/ui/controls";
import { createAppRequestHeaders } from "@/lib/app-request";
import { getLocalizedAppApiError } from "@/lib/app-request";
import type { createT } from "@/lib/i18n";
import type {
  ResolveSearchedSongResponse,
  SearchSongResponse,
  SongSearchResult
} from "@/lib/music-search/types";
import type { ParsedSongData } from "@/lib/types";
import type { DocumentImportIntent } from "@/lib/editor/document-transactions";
import type { SearchImportHistoryContext } from "@/lib/import-history";
import { cn } from "@/lib/utils";

type SearchStatus = "idle" | "typing" | "loading" | "success" | "partial" | "empty" | "error";

export function SongSearchParser({
  idPrefix,
  onResolved,
  beginImport,
  t
}: {
  idPrefix: string;
  beginImport: (signal?: AbortSignal) => Promise<DocumentImportIntent | null>;
  onResolved: (
    song: ParsedSongData,
    lyrics: string | undefined,
    intent: DocumentImportIntent,
    context: SearchImportHistoryContext
  ) => boolean;
  t: ReturnType<typeof createT>;
}) {
  // The editor owns a stable namespace so server-rendered input attributes and
  // lazily mounted results keep the same association through hydration.
  const listboxId = `${idPrefix}-results`;
  const statusId = `${idPrefix}-status`;
  const [query, setQuery] = useState("");
  const [suggestions, setSuggestions] = useState<SongSearchResult[]>([]);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [status, setStatus] = useState<SearchStatus>("idle");
  const [message, setMessage] = useState(t("songSearchNeedMoreInput"));
  const [expanded, setExpanded] = useState(false);
  const [isResolving, setIsResolving] = useState(false);
  const [isComposing, setIsComposing] = useState(false);
  const latestRequestRef = useRef(0);
  const skipNextSearchRef = useRef(false);
  const cacheRef = useRef(new Map<string, SongSearchResult[]>());
  const activeResolveRef = useRef<DocumentImportIntent | null>(null);
  const preparationRef = useRef<AbortController | null>(null);
  const popupRef = useRef<HTMLDivElement>(null);

  useEffect(() => () => {
    preparationRef.current?.abort();
    activeResolveRef.current?.cancel();
  }, []);

  useEffect(() => {
    // Selecting a resolved song updates the display query without starting another search.
    if (skipNextSearchRef.current) {
      skipNextSearchRef.current = false;
      latestRequestRef.current += 1;
      setSuggestions([]);
      setExpanded(false);
      return;
    }

    const keyword = query.trim();

    // Do not search incomplete IME composition text.
    if (isComposing) {
      latestRequestRef.current += 1;
      setSuggestions([]);
      setExpanded(false);
      return;
    }

    if (!keyword) {
      latestRequestRef.current += 1;
      setSuggestions([]);
      setExpanded(false);
      setStatus("idle");
      setMessage(t("songSearchNeedMoreInput"));
      return;
    }

    if (!shouldSearch(keyword)) {
      latestRequestRef.current += 1;
      setSuggestions([]);
      setExpanded(false);
      setStatus("typing");
      setMessage(t("songSearchNeedMoreInput"));
      return;
    }

    // Abort handles transport; the generation also rejects stale cache/network completions.
    const requestId = latestRequestRef.current + 1;
    latestRequestRef.current = requestId;
    const controller = new AbortController();
    const delay = containsCjk(keyword) && keyword.length === 1 ? 500 : 350;
    const timer = window.setTimeout(() => {
      void search(keyword, controller.signal, requestId, 8);
    }, delay);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [isComposing, query, t]);

  async function search(keyword: string, signal: AbortSignal, requestId: number, limit: number) {
    const cacheKey = `${keyword.toLowerCase()}::${limit}`;
    const cached = cacheRef.current.get(cacheKey);

    if (cached) {
      if (requestId !== latestRequestRef.current) return;
      setSuggestions(cached);
      setHighlightedIndex(0);
      setExpanded(cached.length > 0);
      setStatus(cached.length > 0 ? "success" : "empty");
      setMessage(cached.length > 0 ? t("songSearchSelectHint") : t("songSearchEmpty"));
      return;
    }

    setStatus("loading");
    setMessage(t("songSearchLoading"));

    try {
      const response = await fetch("/api/search-song", {
        method: "POST",
        headers: createAppRequestHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ keyword, limit }),
        signal
      });
      const payload = (await response.json()) as SearchSongResponse;

      if (requestId !== latestRequestRef.current) return;

      if (!payload.ok) {
        throw new Error(getLocalizedAppApiError(payload.code, t, payload.error));
      }

      cacheRef.current.set(cacheKey, payload.data);
      setSuggestions(payload.data);
      setHighlightedIndex(0);
      setExpanded(payload.data.length > 0);
      setStatus(payload.data.length > 0 ? "success" : "empty");
      setMessage(payload.data.length > 0 ? t("songSearchSelectHint") : t("songSearchEmpty"));
    } catch (error) {
      if (signal.aborted) return;
      setStatus("error");
      setMessage(error instanceof Error ? error.message : t("songSearchFailed"));
    }
  }

  async function searchMore() {
    if (isResolving) {
      return;
    }

    const keyword = query.trim();
    if (!shouldSearch(keyword)) {
      return;
    }

    const requestId = latestRequestRef.current + 1;
    latestRequestRef.current = requestId;
    const controller = new AbortController();
    await search(keyword, controller.signal, requestId, 20);
  }

  async function resolveSong(song: SongSearchResult) {
    if (isResolving) {
      return;
    }

    preparationRef.current?.abort();
    activeResolveRef.current?.cancel();
    const preparation = new AbortController();
    preparationRef.current = preparation;
    setIsResolving(true);
    setStatus("loading");
    setMessage(t("songSearchResolving"));

    let intent: DocumentImportIntent | null = null;
    try {
      intent = await beginImport(preparation.signal);
      if (preparation.signal.aborted) { intent?.cancel(); return; }
      if (!intent || intent.signal.aborted) {
        setStatus("idle");
        setMessage(t("songSearchNeedMoreInput"));
        return;
      }
      activeResolveRef.current = intent;
      const response = await fetch("/api/resolve-searched-song", {
        method: "POST",
        headers: createAppRequestHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ source: "netease", id: song.id }),
        signal: intent.signal
      });
      const payload = (await response.json()) as ResolveSearchedSongResponse;
      if (preparation.signal.aborted) return;

      if (!payload.ok) {
        throw new Error(getLocalizedAppApiError(payload.code, t, payload.error));
      }

      if (!onResolved(payload.data.song, payload.data.lyrics, intent, {
        query: query.trim(),
        platform: song.source,
        songId: song.id,
        pageUrl: song.pageUrl
      })) {
        intent.cancel();
        setStatus("idle");
        setMessage(t("songSearchNeedMoreInput"));
        return;
      }
      skipNextSearchRef.current = true;
      setQuery(`${payload.data.song.title} - ${payload.data.song.artist}`);
      setExpanded(false);
      setSuggestions([]);
      setStatus(payload.data.lyrics ? "success" : "partial");
      setMessage(payload.data.lyrics ? t("songSearchImportedWithLyrics") : t("songSearchImportedNoLyrics"));
    } catch (error) {
      const wasAborted = intent?.signal.aborted;
      intent?.cancel();
      if (preparation.signal.aborted) return;
      if (wasAborted) {
        setStatus("idle");
        setMessage(t("songSearchNeedMoreInput"));
        return;
      }
      setStatus("error");
      setMessage(error instanceof Error ? error.message : t("songSearchResolveFailed"));
    } finally {
      if (intent && activeResolveRef.current?.id === intent.id) activeResolveRef.current = null;
      if (preparationRef.current === preparation) {
        preparationRef.current = null;
        if (!preparation.signal.aborted) setIsResolving(false);
      }
    }
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Tab") {
      if (!event.shiftKey && expanded && suggestions.length >= 8) return;
      setExpanded(false);
      return;
    }

    if (event.key === "ArrowDown") {
      if (suggestions.length > 0) {
        event.preventDefault();
        setExpanded(true);
        setHighlightedIndex((index) => (index + 1) % suggestions.length);
      }
      return;
    }

    if (event.key === "ArrowUp") {
      if (suggestions.length > 0) {
        event.preventDefault();
        setExpanded(true);
        setHighlightedIndex((index) => (index - 1 + suggestions.length) % suggestions.length);
      }
      return;
    }

    if (event.key === "Enter") {
      if (event.nativeEvent.isComposing || isComposing) return;
      const selected = expanded ? suggestions[highlightedIndex] : suggestions[0];
      if (selected) {
        event.preventDefault();
        void resolveSong(selected);
      }
      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      setExpanded(false);
    }
  }

  const showResults = expanded && suggestions.length > 0;

  return (
    <Section
      title={t("songSearchTitle")}
      eyebrow={t("songSearchSourceNetease")}
      variant="plain"
      className="song-search-focus border-t-0 pt-0"
      contentClassName="gap-5"
    >
      <p className="app-text-subtle max-w-2xl text-sm leading-6">{t("songSearchDescription")}</p>
      <Label label={t("songSearchInput")} htmlFor={listboxId + "-input"}>
        <div className="song-search-input-wrap relative">
          <Search className="app-text-subtle pointer-events-none absolute left-4 top-1/2 z-10 size-5 -translate-y-1/2" />
          <Input
            id={listboxId + "-input"}
            value={query}
            onChange={(event) => {
              activeResolveRef.current?.cancel();
              activeResolveRef.current = null;
              setIsResolving(false);
              latestRequestRef.current += 1;
              setSuggestions([]);
              setExpanded(false);
              setQuery(event.target.value);
            }}
            onCompositionStart={() => setIsComposing(true)}
            onCompositionEnd={(event) => {
              setQuery(event.currentTarget.value);
              setIsComposing(false);
            }}
            onKeyDown={handleKeyDown}
            onFocus={() => setExpanded(suggestions.length > 0)}
            onBlur={(event) => {
              if (event.relatedTarget instanceof Node && popupRef.current?.contains(event.relatedTarget)) return;
              window.setTimeout(() => setExpanded(false), 150);
            }}
            role="combobox"
            aria-expanded={expanded}
            aria-controls={listboxId}
            aria-activedescendant={
              expanded && suggestions[highlightedIndex]
                ? `${listboxId}-option-${highlightedIndex}`
                : undefined
            }
            aria-autocomplete="list"
            aria-haspopup="listbox"
            aria-label={t("songSearchInput")}
            aria-describedby={statusId}
            aria-busy={status === "loading"}
            placeholder={t("songSearchPlaceholder")}
            disabled={isResolving}
            className="song-search-input h-14 rounded-xl pl-12 pr-4 text-base shadow-[0_18px_48px_rgba(0,0,0,0.18)]"
          />
        </div>
        {showResults ? (
          <div
            ref={popupRef}
            className="song-search-results mt-3 overflow-hidden rounded-xl"
            data-testid="song-search-popup"
            onBlur={(event) => {
              if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
              setExpanded(false);
            }}
          >
            <div className="song-search-results__header">
              <div className="flex min-w-0 items-center gap-2">
                <span className="app-text-primary truncate text-sm font-semibold">{t("songSearchResults")}</span>
                <span className="song-search-results__count" aria-label={String(suggestions.length)}>
                  {suggestions.length}
                </span>
              </div>
              <span className="song-search-results__source">{t("songSearchSourceNetease")}</span>
            </div>
            <div className="song-search-results__body">
              <div
                id={listboxId}
                role="listbox"
                tabIndex={-1}
                aria-label={t("songSearchTitle")}
                className="song-search-results__list overscroll-contain"
                data-testid="song-search-listbox"
              >
                {/* Pointer selection keeps combobox focus stable until the click commits the option. */}
                {suggestions.map((song, index) => (
                  <button
                    key={song.id}
                    id={`${listboxId}-option-${index}`}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    aria-selected={index === highlightedIndex}
                    onMouseEnter={() => setHighlightedIndex(index)}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => void resolveSong(song)}
                    disabled={isResolving}
                    className={cn(
                      "song-search-result control-focus control-disabled",
                      index === highlightedIndex && "song-search-result--selected"
                    )}
                  >
                    {song.coverUrl ? (
                      <AdaptiveAlbumArtwork
                        sourceUrl={song.coverUrl}
                        baseSize={48}
                        maxWidth={72}
                        maxHeight={72}
                        borderRadius={6}
                        crossOrigin={false}
                        loading="lazy"
                      />
                    ) : (
                      <span className="control-surface inline-flex size-12 shrink-0 items-center justify-center rounded-md">
                        <Music2 className="size-5" />
                      </span>
                    )}
                    <span className="song-search-result__copy min-w-0 flex-1">
                      <span className="song-search-result__headline">
                        <span className="app-text-primary truncate text-sm font-semibold">{song.title}</span>
                        {song.artist ? (
                          <span className="app-text-subtle truncate text-xs">{song.artist}</span>
                        ) : null}
                      </span>
                      <span className="app-text-subtle block truncate text-xs">
                        {[song.album, formatDuration(song.durationMs)].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
              {suggestions.length >= 8 ? (
                <div className="song-search-results__footer">
                  <ActionButton
                    variant="ghost"
                    size="sm"
                    className="w-full"
                    loading={status === "loading"}
                    disabled={isResolving}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => void searchMore()}
                    data-testid="song-search-more"
                  >
                    {t("songSearchMore")}
                  </ActionButton>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
      </Label>
      <p
        id={statusId}
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className={cn(
          showResults || status === "idle" ? "sr-only" : "rounded-lg border px-3 py-2 text-sm",
          status === "success" && "status-success",
          status === "partial" && "status-warning",
          status === "error" && "status-danger",
          status === "loading" && "status-info",
          (status === "idle" || status === "typing" || status === "empty") && "status-idle"
        )}
      >
        {message}
      </p>
    </Section>
  );
}

function containsCjk(text: string) {
  return /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(text);
}

function shouldSearch(keyword: string) {
  if (!keyword.trim()) return false;
  if (containsCjk(keyword)) return keyword.trim().length >= 1;
  return keyword.trim().length >= 2;
}

function formatDuration(durationMs?: number) {
  if (!durationMs || durationMs <= 0) return "";
  const totalSeconds = Math.round(durationMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}
