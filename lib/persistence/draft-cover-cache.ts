export function isCacheableLocalCoverUrl(url?: string): url is string {
  return Boolean(url && /^(blob:|data:)/i.test(url));
}

export type DraftCoverAssetCache = {
  size: () => number;
  get: (url: string) => string | undefined;
  remember: (url: string, assetId: string) => void;
  invalidate: (url?: string) => void;
  clear: () => void;
  resolve: (
    url: string | undefined,
    persist: (url: string) => Promise<string>,
    options?: { forceRefresh?: boolean }
  ) => Promise<{ assetId?: string; fromCache: boolean }>;
};

export function createDraftCoverCache(maxEntries = 16): DraftCoverAssetCache {
  const entries = new Map<string, string>();
  const inflight = new Map<string, Promise<string>>();

  function remember(url: string, assetId: string) {
    if (!isCacheableLocalCoverUrl(url) || !assetId) return;
    if (entries.has(url)) entries.delete(url);
    entries.set(url, assetId);
    while (entries.size > maxEntries) {
      const oldestKey = entries.keys().next().value;
      if (oldestKey === undefined) break;
      entries.delete(oldestKey);
    }
  }

  function invalidate(url?: string) {
    if (!url) return;
    entries.delete(url);
    inflight.delete(url);
  }

  function clear() {
    entries.clear();
    inflight.clear();
  }

  async function resolve(
    url: string | undefined,
    persist: (url: string) => Promise<string>,
    options?: { forceRefresh?: boolean }
  ): Promise<{ assetId?: string; fromCache: boolean }> {
    if (!isCacheableLocalCoverUrl(url)) {
      return { assetId: undefined, fromCache: false };
    }
    const forceRefresh = options?.forceRefresh === true;
    if (forceRefresh) {
      entries.delete(url);
    } else {
      const cached = entries.get(url);
      if (cached) {
        // Refresh LRU recency on hit.
        entries.delete(url);
        entries.set(url, cached);
        return { assetId: cached, fromCache: true };
      }
    }

    let pending = inflight.get(url);
    if (!pending) {
      pending = persist(url).then(
        (assetId) => {
          inflight.delete(url);
          remember(url, assetId);
          return assetId;
        },
        (error) => {
          inflight.delete(url);
          throw error;
        }
      );
      inflight.set(url, pending);
    }
    const assetId = await pending;
    return { assetId, fromCache: false };
  }

  return {
    size: () => entries.size,
    get: (url: string) => entries.get(url),
    remember,
    invalidate,
    clear,
    resolve
  };
}
