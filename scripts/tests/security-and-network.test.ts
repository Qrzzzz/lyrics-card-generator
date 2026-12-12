import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { once } from "node:events";
import { safeFetch, SafeFetchError, type SafeFetchTransport } from "../../lib/safe-fetch";
import type { PublicUrlResolver } from "../../lib/url-safety";
import { extractFirstUrl } from "../../lib/url-normalize";
import { detectSource, resolveRedirect } from "../../lib/song-parser";
import { proxiedImageUrl } from "../../lib/image-utils";
import { APP_CANONICAL_ORIGIN_ENV, createAppRequestHeaders } from "../../lib/app-request";
import { MAX_LOCAL_AUDIO_REQUEST_BYTES } from "../../lib/local-audio-limits";
import { resourceBudgets } from "../../shared/ai-stream";
import { POST as translate } from "../../app/api/ai/translate/route";
import { testAIProviderConnection } from "../../lib/ai/provider-request";
import { POST as testConnection } from "../../app/api/ai/test-connection/route";
import { POST as fetchLyrics } from "../../app/api/fetch-lyrics/route";
import { POST as parseLocalAudio } from "../../app/api/parse-local-audio/route";
import { POST as parseSong } from "../../app/api/parse-song/route";
import { POST as resolveSearchedSong } from "../../app/api/resolve-searched-song/route";
import { POST as searchSong } from "../../app/api/search-song/route";

test("cover URLs cannot bypass the remote proxy or load active content", () => {
  const origin = "http://127.0.0.1:43127";
  const remote = "https://localhost.attacker.example/cover.png";
  assert.equal(proxiedImageUrl(remote, origin), "/api/image-proxy?url=" + encodeURIComponent(remote));
  assert.equal(proxiedImageUrl("/local.png", origin), "/local.png");
  for (const url of ["file:///private.png", "javascript:alert(1)", "data:image/svg+xml;base64,YWJj"]) {
    assert.equal(proxiedImageUrl(url, origin), "");
  }
});

test("pasted share links can follow public redirects to a supported song", async () => {
  const input = extractFirstUrl("分享歌曲 https://example.com/share。");
  const target = "https://music.163.com/song?id=123";
  const resolved = await resolveRedirect(input, {
    resolver: async () => [{ address: "93.184.216.34", family: 4 }],
    transport: async ({ url }) => url.hostname === "example.com"
      ? { status: 302, headers: new Headers({ location: target }), body: new Uint8Array() }
      : { status: 200, headers: new Headers(), body: new Uint8Array() }
  });
  assert.equal(resolved, target);
  assert.equal(detectSource(resolved), "netease");
});

test("reject private redirects, mixed DNS, rebinding and oversized or non-image responses", async () => {
  const publicAddress = { address: "93.184.216.34", family: 4 as const };
  // Use a deterministic public answer so tests cover validation and connection
  // pinning without relying on live DNS.
  const publicResolver: PublicUrlResolver = async () => [publicAddress];

  function response(status: number, headers: Record<string, string> = {}, body: string | Uint8Array = "") {
    return {
      status,
      headers: new Headers(headers),
      body: typeof body === "string" ? new TextEncoder().encode(body) : body
    };
  }

  async function expectCode(promise: Promise<unknown>, code: SafeFetchError["code"]) {
    await assert.rejects(promise, (error: unknown) => error instanceof SafeFetchError && error.code === code);
  }

  for (const target of [
    "http://127.0.0.1/admin",
    "http://169.254.169.254/latest/meta-data",
    "http://[::1]/admin",
    "http://[::ffff:127.0.0.1]/admin"
  ]) {
    const visited: string[] = [];
    const transport: SafeFetchTransport = async ({ url }) => {
      visited.push(url.toString());
      return response(302, { location: target });
    };
    await expectCode(safeFetch("https://public.example/start", { resolver: publicResolver, transport }), "UNSAFE_URL");
    assert.deepEqual(visited, ["https://public.example/start"], `${target} must receive zero requests`);
  }

  {
    let transportCount = 0;
    const resolver: PublicUrlResolver = async () => [
      { address: "8.8.8.8", family: 4 },
      { address: "127.0.0.1", family: 4 }
    ];
    await expectCode(safeFetch("https://mixed-addresses.example/card", {
      resolver,
      transport: async () => {
        transportCount += 1;
        return response(200);
      }
    }), "UNSAFE_URL");
    assert.equal(transportCount, 0, "one unsafe DNS candidate blocks the complete hop before networking");
  }

  {
    let resolveCount = 0;
    let transportCount = 0;
    const resolver: PublicUrlResolver = async () => {
      resolveCount += 1;
      return resolveCount === 1 ? [publicAddress] : [{ address: "127.0.0.1", family: 4 }];
    };
    const transport: SafeFetchTransport = async () => {
      transportCount += 1;
      return response(302, { location: "/again" });
    };
    await expectCode(safeFetch("https://rebind.example/start", { resolver, transport }), "UNSAFE_URL");
    assert.equal(transportCount, 1, "the rebound private target must receive zero requests");
  }
  {
    const largeTransport: SafeFetchTransport = async () => response(200, { "content-type": "text/plain" }, "12345");
    await expectCode(safeFetch("https://public.example/body", {
      resolver: publicResolver,
      transport: largeTransport,
      maxResponseBytes: 4
    }), "BODY_TOO_LARGE");

    const htmlTransport: SafeFetchTransport = async () => response(200, { "content-type": "text/html" }, "ok");
    await expectCode(safeFetch("https://public.example/type", {
      resolver: publicResolver,
      transport: htmlTransport,
      allowedContentTypes: ["image/"]
    }), "CONTENT_TYPE");
  }
});

const origin = "http://127.0.0.1:3210";

function post(path: string, body: string | FormData, from = origin) {
  const headers = createAppRequestHeaders();
  headers.set("origin", from);
  if (typeof body === "string") headers.set("content-type", "application/json");
  return new Request(origin + path, { method: "POST", headers, body });
}

test("app routes reject cross-site and oversized requests", async t => {
  const previous = process.env[APP_CANONICAL_ORIGIN_ENV];
  process.env[APP_CANONICAL_ORIGIN_ENV] = origin;
  t.after(() => {
    if (previous === undefined) delete process.env[APP_CANONICAL_ORIGIN_ENV];
    else process.env[APP_CANONICAL_ORIGIN_ENV] = previous;
  });
  const routes = [
    ["/api/parse-song", resourceBudgets.jsonRequestBytes.parseSong, parseSong],
    ["/api/fetch-lyrics", resourceBudgets.jsonRequestBytes.fetchLyrics, fetchLyrics],
    ["/api/search-song", resourceBudgets.jsonRequestBytes.searchSong, searchSong],
    ["/api/resolve-searched-song", resourceBudgets.jsonRequestBytes.resolveSearchedSong, resolveSearchedSong],
    ["/api/ai/translate", resourceBudgets.jsonRequestBytes.aiTranslate, translate],
    ["/api/ai/test-connection", resourceBudgets.jsonRequestBytes.aiConnectionTest, testConnection]
  ] as const;
  for (const [path, limit, route] of routes) {
    assert.equal((await route(post(path, "{}", "https://other.invalid"))).status, 403, path);
    assert.equal((await route(post(path, "x".repeat(limit + 1)))).status, 413, path);
  }
  const audio = "/api/parse-local-audio";
  assert.equal((await parseLocalAudio(post(audio, new FormData(), "https://other.invalid"))).status, 403);
  const oversized = post(audio, new FormData());
  oversized.headers.set("content-length", String(MAX_LOCAL_AUDIO_REQUEST_BYTES + 1));
  assert.equal((await parseLocalAudio(oversized)).status, 413);
});

test("AI credentials and lyrics stay on the configured provider", async t => {
  const require = createRequire(import.meta.url);
  const { streamAITranslationInMain } = require("../../dist-electron/electron/ai-translation.js");
  const previous = process.env[APP_CANONICAL_ORIGIN_ENV];
  process.env[APP_CANONICAL_ORIGIN_ENV] = origin;
  const prompt = "private text";
  const settings = { model: "fixture", temperature: 0, apiKey: "test-key" };
  const translateRequest = (baseUrl: string) =>
    translate(post("/api/ai/translate", JSON.stringify({ prompt, settings: { ...settings, baseUrl } })));

  let redirected = false;
  let direct = false;
  const server = createServer((request, response) => {
    request.resume();
    if (request.url === "/sink") redirected = true;
    if (direct || redirected) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ choices: [{ message: { content: "translation" } }] }));
    } else {
      response.writeHead(307, { location: "/sink" });
      response.end();
    }
  });
  t.after(() => {
    server.closeAllConnections();
    server.close();
    if (previous === undefined) delete process.env[APP_CANONICAL_ORIGIN_ENV];
    else process.env[APP_CANONICAL_ORIGIN_ENV] = previous;
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = "http://127.0.0.1:" + address.port;
  const desktop = () => streamAITranslationInMain({
    settings: { ...settings, baseUrl }, apiKey: settings.apiKey, prompt,
    signal: new AbortController().signal, onStatus() {}, onReasoningDelta() {}, onDelta() {}
  });
  assert.equal((await translateRequest("http://api.example.invalid/v1")).status, 400);
  assert.equal((await translateRequest(baseUrl)).ok, false);
  await assert.rejects(desktop());
  await assert.rejects(testAIProviderConnection({ ...settings, baseUrl }));
  assert.equal(redirected, false);

  direct = true;
  assert.equal((await translateRequest(baseUrl)).ok, true);
  await desktop();
  await testAIProviderConnection({ ...settings, baseUrl });
});
