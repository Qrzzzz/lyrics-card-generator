import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createDraftCoverCache, isCacheableLocalCoverUrl } from "../../lib/persistence/draft-cover-cache";

test("#333 draft cover cache avoids redundant encoding/IPC for unchanged local cover URLs", async () => {
  const cache = createDraftCoverCache(3);
  let encodeCount = 0;
  const persist = async (url: string) => {
    encodeCount += 1;
    return `asset-${encodeCount}-${url.slice(-4)}`;
  };

  assert.equal(isCacheableLocalCoverUrl("https://example.com/cover.jpg"), false);
  assert.equal(isCacheableLocalCoverUrl("blob:http://localhost/abc1"), true);
  assert.equal(isCacheableLocalCoverUrl("data:image/png;base64,AAAA"), true);

  const remote = await cache.resolve("https://example.com/cover.jpg", persist);
  assert.deepEqual(remote, { assetId: undefined, fromCache: false });
  assert.equal(encodeCount, 0);

  const first = await cache.resolve("blob:http://localhost/abc1", persist);
  assert.equal(first.fromCache, false);
  assert.ok(first.assetId);
  assert.equal(encodeCount, 1);

  // Subsequent autosaves with the same blob URL must reuse the cached asset ID without re-encoding.
  const second = await cache.resolve("blob:http://localhost/abc1", persist);
  assert.deepEqual(second, { assetId: first.assetId, fromCache: true });
  assert.equal(encodeCount, 1);

  // Pre-populated restored cover assets are reused directly.
  cache.remember("blob:http://localhost/rest", "restored-asset-id");
  const restored = await cache.resolve("blob:http://localhost/rest", persist);
  assert.deepEqual(restored, { assetId: "restored-asset-id", fromCache: true });
  assert.equal(encodeCount, 1);

  // Forced refresh (e.g. after asset eviction) re-uploads cleanly.
  const refreshed = await cache.resolve("blob:http://localhost/abc1", persist, { forceRefresh: true });
  assert.equal(refreshed.fromCache, false);
  assert.notEqual(refreshed.assetId, first.assetId);
  assert.equal(encodeCount, 2);

  // LRU capacity bound prevents unbounded cache growth.
  await cache.resolve("blob:http://localhost/ddd2", persist);
  await cache.resolve("blob:http://localhost/eee3", persist);
  assert.equal(cache.size(), 3);
  assert.equal(cache.get("blob:http://localhost/rest"), undefined);
});

test("#333 AppMotionProvider uses LazyMotion+domAnimation, next.config optimizes package imports, and LyricEditor does not hide initial shell", () => {
  const provider = readFileSync("components/motion/AppMotionProvider.tsx", "utf8");
  assert.match(provider, /LazyMotion/);
  assert.match(provider, /domAnimation/);
  assert.match(provider, /<m\.div\b/);

  const nextConfig = readFileSync("next.config.mjs", "utf8");
  assert.match(nextConfig, /optimizePackageImports:\s*\[[^\]]*"lucide-react"[^\]]*"framer-motion"[^\]]*\]/);

  const editor = readFileSync("components/editor/LyricEditor.tsx", "utf8");
  assert.doesNotMatch(editor, /visibility:\s*preferencesLoaded\s*\?\s*undefined\s*:\s*"hidden"/);
});
