import test from "node:test";
import assert from "node:assert/strict";
import { MAX_INLINE_COVER_BYTES, proxiedImageUrl } from "../../lib/image-utils";
import { createServer, type Server, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { nodeTransport, safeFetch, SafeFetchError, type SafeFetchTransport, type SafeFetchTransportRequest } from "../../lib/safe-fetch";
import { detectSource, resolveRedirect } from "../../lib/song-parser";
import { isPublicIpAddress, type PublicUrlResolver } from "../../lib/url-safety";
import dns from "node:dns";
import { createRequire } from "node:module";
import { POST as translate } from "../../app/api/ai/translate/route";
import { testAIProviderConnection } from "../../lib/ai/provider-request";
import { createAppRequestHeaders, APP_CANONICAL_ORIGIN_ENV, APP_REQUEST_HEADER_NAME, APP_REQUEST_HEADER_VALUE, APP_TRUST_PROXY_ENV, readLimitedJson, readResponseJsonBounded, readResponseTextBounded, ResponseBodyLimitExceededError } from "../../lib/app-request";
import { proxyImage } from "../../lib/image-proxy";
import { GET } from "../../app/api/image-proxy/route";
import { readFileSync } from "node:fs";
import { POST as testConnection } from "../../app/api/ai/test-connection/route";
import { POST as fetchLyrics } from "../../app/api/fetch-lyrics/route";
import { POST as parseLocalAudio } from "../../app/api/parse-local-audio/route";
import { POST as parseSong } from "../../app/api/parse-song/route";
import { POST as resolveSearchedSong, POST as resolveSong } from "../../app/api/resolve-searched-song/route";
import { POST as searchSong } from "../../app/api/search-song/route";
import { LOCAL_AUDIO_MULTIPART_OVERHEAD_BYTES, MAX_LOCAL_AUDIO_BYTES, MAX_LOCAL_AUDIO_EMBEDDED_COVER_BYTES, MAX_LOCAL_AUDIO_LYRICS_CHARACTERS, MAX_LOCAL_AUDIO_REQUEST_BYTES, isLocalAudioFileTooLarge, MAX_LOCAL_AUDIO_ALBUM_CHARACTERS, MAX_LOCAL_AUDIO_ARTIST_CHARACTERS, MAX_LOCAL_AUDIO_TITLE_CHARACTERS } from "../../lib/local-audio-limits";
import { localAudioFileSizeRejection, localAudioMetadataSizeRejection, readLocalAudioMultipart } from "../../lib/local-audio-request";
import { once } from "node:events";
import { gzipSync } from "node:zlib";
import { checkGitHubUpdate } from "../../lib/github-update";
import { ClientRequestCancelledError, UpstreamTimeoutError, withUpstreamDeadline } from "../../lib/upstream-control";
import { createLocalAudioMetadataObserver, limitLocalAudioMetadataTokenizer, LocalAudioMetadataLimitExceededError } from "../../lib/local-audio-metadata-budget";
import { AIStreamError, assertAICompletionBudgets, consumeOpenAICompatibleSSE, resourceBudgets } from "../../shared/ai-stream";
import { readProviderResponseBody } from "../../lib/ai/client";

test("image-url-policy", async () => {
  const origin = "http://127.0.0.1:43127";
  const proxy = (url: string) => "/api/image-proxy?url=" + encodeURIComponent(url);
  for (const url of [
    "https://localhost.attacker.example/large.png",
    "https://127.0.0.1.attacker.example/large.png",
    "https://example.com/cover.png",
    "http://localhost:43128/cover.png"
  ]) assert.equal(proxiedImageUrl(url, origin), proxy(url));
  assert.equal(proxiedImageUrl("//attacker.example/large.png", origin), proxy("http://attacker.example/large.png"));
  for (const url of ["file:///C:/private.png", "filesystem:https://example.com/x", "javascript:alert(1)",
    "https://localhost@attacker.example/x", "/\\\\attacker.example/x", "https://example.com/\ncover",
    "blob:https://attacker.example/id", "data:text/html;base64,YWJj", "data:image/svg+xml;base64,YWJj",
    "data:image/png;base64,abc", "http://["]) assert.equal(proxiedImageUrl(url, origin), "", url);
  for (const url of ["/covers/local.png", origin + "/covers/local.png", "blob:" + origin + "/id"])
    assert.equal(proxiedImageUrl(url, origin), url);
  assert.equal(proxiedImageUrl("https://localhost:443/x", "https://localhost"), "https://localhost:443/x");
  const atLimit = "data:image/png;base64," + Buffer.alloc(MAX_INLINE_COVER_BYTES).toString("base64");
  assert.equal(proxiedImageUrl(atLimit, origin), atLimit);
  assert.equal(proxiedImageUrl("data:image/png;base64," + Buffer.alloc(MAX_INLINE_COVER_BYTES + 1).toString("base64"), origin), "");
  assert.equal(proxiedImageUrl("data:image/png;base64,YWJj", origin), "data:image/png;base64,YWJj");
  const originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: {} });
  assert.equal(proxiedImageUrl("https://example.com/cover.png"), proxy("https://example.com/cover.png"));
  if (originalWindowDescriptor) Object.defineProperty(globalThis, "window", originalWindowDescriptor);
  else Reflect.deleteProperty(globalThis, "window");
  // These are routing assertions. Remote DNS, redirect, media-type and size
  // enforcement belongs to safeFetch; CSP/CORS may independently reject loading.
  console.log("image URL policy: proxy routing, exact origins, local uploads and inline budget passed");
});

test("safe-fetch", async () => {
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

  async function main() {
  // Reserved, documentation, transition, and IPv4-mapped ranges all remain
  // blocked even when their textual representation looks globally routable.
  assert.equal(isPublicIpAddress("8.8.8.8"), true);
  for (const address of [
    "127.0.0.1",
    "10.0.0.1",
    "169.254.169.254",
    "192.0.2.10",
    "198.18.0.1",
    "224.0.0.1",
    "::1",
    "fe80::1",
    "fc00::1",
    "2001:100::1",
    "2001:db8::1",
    "2001:20::1",
    "2d00::1",
    "3000::1",
    "::ffff:127.0.0.1",
    "64:ff9b::a9fe:a9fe",
    "2002:7f00:0001::"
  ]) {
    assert.equal(isPublicIpAddress(address), false, `${address} must be blocked`);
  }
  for (const address of [
    "2001:200::1",
    "2001:1200::1",
    "2001:1800::1",
    "2001:3::1",
    "2606:4700:4700::1111",
    "::ffff:8.8.8.8",
    "64:ff9b::808:808",
    "2002:0808:0808::"
  ]) {
    assert.equal(isPublicIpAddress(address), true, `${address} must remain public`);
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
    const visited: string[] = [];
    const transport: SafeFetchTransport = async ({ url, address }) => {
      visited.push(`${url.pathname}@${address.address}`);
      if (url.pathname === "/start") return response(307, { location: "/middle" });
      if (url.pathname === "/middle") return response(302, { location: "https://cdn.example/final" });
      return response(200, { "content-type": "text/plain" }, "ok");
    };
    const result = await safeFetch("https://public.example/start", {
      resolver: publicResolver,
      transport,
      allowedContentTypes: ["text/plain"]
    });
    assert.equal(result.text(), "ok");
    assert.equal(result.url, "https://cdn.example/final");
    assert.deepEqual(visited, [
      "/start@93.184.216.34",
      "/middle@93.184.216.34",
      "/final@93.184.216.34"
    ]);
  }

  {
    const attempts: string[] = [];
    const resolver: PublicUrlResolver = async () => [
      { address: "2606:4700:4700::1111", family: 6 },
      { address: "2606:4700:4700::1001", family: 6 },
      { address: "8.8.8.8", family: 4 },
      { address: "1.1.1.1", family: 4 }
    ];
    const transport: SafeFetchTransport = async ({ address }) => {
      attempts.push(address.address);
      if (address.family === 6) throw new Error("IPv6 route unavailable");
      return response(200, { "content-type": "text/plain" }, "fallback ok");
    };
    const result = await safeFetch("https://dual-stack.example/card", {
      resolver,
      transport,
      allowedContentTypes: ["text/plain"]
    });
    assert.equal(result.text(), "fallback ok");
    assert.deepEqual(
      attempts,
      ["2606:4700:4700::1111", "8.8.8.8"],
      "validated IPv6 and IPv4 candidates are interleaved so IPv4 can immediately recover"
    );
  }

  // A silent preferred route must leave time for the other validated family.
  for (const firstFamily of [6, 4] as const) {
    const candidates = [
      { address: "2606:4700:4700::1111", family: 6 as const },
      { address: "8.8.8.8", family: 4 as const }
    ].sort((a) => a.family === firstFamily ? -1 : 1);
    const attempts: number[] = [];
    const signals: AbortSignal[] = [];
    const result = await safeFetch("https://silent-route.example/card", {
      resolver: async () => candidates,
      timeoutMs: 200,
      transport: async ({ address, signal }) => {
        attempts.push(address.family);
        signals.push(signal);
        if (address.family === firstFamily) return new Promise(() => {});
        assert.ok(signals[0].aborted, "the silent candidate is closed before its replacement starts");
        return response(200, { "content-type": "text/plain" }, "healthy backup");
      }
    });
    assert.equal(result.text(), "healthy backup");
    assert.deepEqual(attempts, candidates.map(({ family }) => family));
    assert.ok(signals.every((signal) => signal.aborted), "settled attempts release their transport");
  }

  {
    const signals: AbortSignal[] = [];
    const start = performance.now();
    await expectCode(safeFetch("https://all-silent.example/card", {
      resolver: async () => [publicAddress, { address: "8.8.8.8", family: 4 }],
      timeoutMs: 150,
      transport: async ({ signal }) => { signals.push(signal); return new Promise(() => {}); }
    }), "TIMEOUT");
    assert.equal(signals.length, 2);
    assert.ok(signals.every((signal) => signal.aborted));
    assert.ok(performance.now() - start < 700, "fallbacks share one deadline");
  }

  {
    const caller = new AbortController();
    const signals: AbortSignal[] = [];
    await expectCode(safeFetch("https://cancel-silent.example/card", {
      resolver: async () => [publicAddress, { address: "8.8.8.8", family: 4 }],
      signal: caller.signal,
      timeoutMs: 500,
      transport: async ({ signal }) => {
        signals.push(signal);
        caller.abort();
        return new Promise(() => {});
      }
    }), "NETWORK");
    assert.equal(signals.length, 1, "caller cancellation never starts a fallback");
    assert.ok(signals[0].aborted);
  }

  await assertNativeCandidateBudgets();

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
    const candidates = [
      { address: "8.8.8.8", family: 4 as const },
      { address: "1.1.1.1", family: 4 as const }
    ];
    const error = await safeFetch("https://all-fail.example/card", {
      resolver: async () => candidates,
      transport: async ({ address }) => {
        throw new Error(`connect ${address.address} refused`);
      }
    }).then(
      () => undefined,
      (reason: unknown) => reason
    );
    assert.ok(error instanceof SafeFetchError);
    assert.equal(error.code, "ALL_ADDRESSES_FAILED");
    assert.deepEqual(error.candidateFailures.map(({ address }) => address), ["8.8.8.8", "1.1.1.1"]);
    assert.match(error.message, /8\.8\.8\.8.*1\.1\.1\.1/);
  }

  {
    let resolveCount = 0;
    const visited: string[] = [];
    const resolver: PublicUrlResolver = async () => {
      resolveCount += 1;
      return resolveCount === 1
        ? [{ address: "8.8.8.8", family: 4 }]
        : [{ address: "1.1.1.1", family: 4 }];
    };
    const transport: SafeFetchTransport = async ({ url, address }) => {
      visited.push(`${url.pathname}@${address.address}`);
      return url.pathname === "/start"
        ? response(302, { location: "/final" })
        : response(200, { "content-type": "text/plain" }, "redirect ok");
    };
    const result = await safeFetch("https://redirect-reresolve.example/start", { resolver, transport });
    assert.equal(result.text(), "redirect ok");
    assert.deepEqual(visited, ["/start@8.8.8.8", "/final@1.1.1.1"]);
    assert.equal(resolveCount, 2, "redirects must not reuse the previous hop's validated address");
  }

  {
    const fixtures = [
      {
        start: "https://spotify.link/card",
        middle: "https://spotify.link/r/song",
        final: "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC",
        source: "spotify"
      },
      {
        start: "https://163cn.tv/song",
        middle: "https://163cn.tv/r/song",
        final: "https://music.163.com/song?id=186016",
        source: "netease"
      },
      {
        start: "https://u.y.qq.com/card",
        middle: "https://u.y.qq.com/r/song",
        final: "https://y.qq.com/n/ryqq/songDetail/0039MnYb0qxYhV",
        source: "qq"
      }
    ] as const;

    for (const fixture of fixtures) {
      const visited: string[] = [];
      const transport: SafeFetchTransport = async ({ url }) => {
        visited.push(url.toString());
        if (url.toString() === fixture.start) return response(302, { location: "/r/song" });
        if (url.toString() === fixture.middle) return response(307, { location: fixture.final });
        return response(200, { "content-type": "text/html" });
      };
      const finalUrl = await resolveRedirect(fixture.start, { resolver: publicResolver, transport });
      assert.equal(finalUrl, fixture.final);
      assert.equal(detectSource(fixture.start), fixture.source, `${fixture.start} shortlink platform`);
      assert.equal(detectSource(finalUrl), fixture.source, `${fixture.final} final platform`);
      assert.deepEqual(visited, [fixture.start, fixture.middle, fixture.final]);
    }
  }

  {
    const expectedBytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02, 0x03]);
    const visited: string[] = [];
    const transport: SafeFetchTransport = async ({ url }) => {
      visited.push(url.toString());
      if (url.toString() === "https://i.scdn.co/image/cover") {
        return response(302, { location: "/image/cover-middle" });
      }
      if (url.toString() === "https://i.scdn.co/image/cover-middle") {
        return response(307, { location: "https://p.scdn.co/image/cover-final" });
      }
      return response(200, { "content-type": "image/jpeg" }, expectedBytes);
    };
    const cover = await safeFetch("https://i.scdn.co/image/cover", {
      resolver: publicResolver,
      transport,
      allowedContentTypes: ["image/"],
      maxResponseBytes: 32
    });
    assert.equal(cover.url, "https://p.scdn.co/image/cover-final");
    assert.equal(cover.headers.get("content-type"), "image/jpeg");
    assert.deepEqual(cover.body, expectedBytes);
    assert.deepEqual(visited, [
      "https://i.scdn.co/image/cover",
      "https://i.scdn.co/image/cover-middle",
      "https://p.scdn.co/image/cover-final"
    ]);
  }

  {
    const visited: string[] = [];
    const transport: SafeFetchTransport = async ({ url }) => {
      visited.push(url.toString());
      return response(302, { location: "http://169.254.169.254/latest/meta-data" });
    };
    await expectCode(resolveRedirect("https://spotify.link/private", {
      resolver: publicResolver,
      transport
    }), "UNSAFE_URL");
    assert.deepEqual(visited, ["https://spotify.link/private"], "platform shortlink private target receives zero requests");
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
    assert.equal(resolveCount, 2, "the hostname must be resolved again before the redirect hop");
    assert.equal(transportCount, 1, "the rebound private target must receive zero requests");
  }

  {
    const transport: SafeFetchTransport = async () => response(302, { location: "/loop" });
    await expectCode(safeFetch("https://public.example/loop", {
      resolver: publicResolver,
      transport,
      maxRedirects: 2
    }), "TOO_MANY_REDIRECTS");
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

  {
    const transport: SafeFetchTransport = ({ signal }) => new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    await expectCode(safeFetch("https://public.example/slow", {
      resolver: publicResolver,
      transport,
      timeoutMs: 10
    }), "TIMEOUT");
  }

  {
    const startedAt = Date.now();
    const resolver: PublicUrlResolver = async () => new Promise(() => undefined);
    await withTestDeadline(
      expectCode(safeFetch("https://resolver-hangs.example/slow", {
        resolver,
        timeoutMs: 20
      }), "TIMEOUT"),
      500,
      "the resolver deadline did not settle"
    );
    assert.ok(Date.now() - startedAt < 500, "the hard deadline must cover a resolver that ignores cancellation");
  }

  {
    const startedAt = Date.now();
    const transport: SafeFetchTransport = async () => new Promise(() => undefined);
    await withTestDeadline(
      expectCode(safeFetch("https://transport-hangs.example/slow", {
        resolver: publicResolver,
        transport,
        timeoutMs: 20
      }), "TIMEOUT"),
      500,
      "the transport deadline did not settle"
    );
    assert.ok(Date.now() - startedAt < 500, "the hard deadline must cover a transport that ignores cancellation");
  }

  await assertBodylessNativeTransportCloses("redirect", 302, "GET", false);
  await assertBodylessNativeTransportCloses("head", 200, "HEAD", false);
  await assertBodylessNativeTransportCloses("discard", 200, "GET", true);

  console.log("safe-fetch security tests passed");
  }

  async function assertNativeCandidateBudgets() {
    let mode: "silent" | "slow-body" = "silent";
    let firstFamily = 6;
    const closed: number[] = [];
    const timers = new Set<NodeJS.Timeout>();
    const server = createServer((request, outgoing) => {
      assert.match(request.headers.host ?? "", /^native-budget\.example:/);
      const family = request.socket.remoteAddress === "::1" ? 6 : 4;
      outgoing.on("close", () => closed.push(family));
      if (mode === "silent" && family === firstFamily) return;
      outgoing.writeHead(200, { "content-type": "text/plain" });
      outgoing.flushHeaders();
      if (mode === "slow-body") {
        const timer = setTimeout(() => { outgoing.end("slow body completed"); timers.delete(timer); }, 240);
        timers.add(timer);
      } else outgoing.end("native backup");
    });
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "::", resolve); });
    try {
      const port = (server.address() as AddressInfo).port;
      for (firstFamily of [6, 4]) {
        const attempts: number[] = [];
        const candidates = [
          { address: "2606:4700:4700::1111", family: 6 as const },
          { address: "8.8.8.8", family: 4 as const }
        ].sort((a) => a.family === firstFamily ? -1 : 1);
        for (mode of ["silent", "slow-body"] as const) {
          attempts.length = 0;
          closed.length = 0;
          const result = await safeFetch(`http://native-budget.example:${port}/card`, {
            resolver: async () => candidates,
            timeoutMs: 400,
            transport: (request) => {
              assert.ok(candidates.some((candidate) => candidate.address === request.address.address));
              attempts.push(request.address.family);
              // Only the physical socket is mapped into this isolated loopback fixture.
              return nodeTransport({ ...request, address: {
                address: request.address.family === 6 ? "::1" : "127.0.0.1",
                family: request.address.family
              } });
            }
          });
          assert.equal(result.text(), mode === "silent" ? "native backup" : "slow body completed");
          assert.deepEqual(attempts, mode === "silent" ? candidates.map(({ family }) => family) : [firstFamily]);
          if (mode === "silent") assert.ok(closed.includes(firstFamily), "silent socket was destroyed");
        }
      }
    } finally {
      timers.forEach(clearTimeout);
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  async function assertBodylessNativeTransportCloses(
    label: string,
    status: number,
    method: "GET" | "HEAD",
    discardResponseBody: boolean
  ) {
    let resolveClosed: () => void = () => undefined;
    const responseClosed = new Promise<void>((resolve) => {
      resolveClosed = resolve;
    });
    const intervals = new Set<NodeJS.Timeout>();
    const server = createServer((_request, response) => {
      response.writeHead(status, status === 302 ? { location: "/next" } : { "content-type": "text/plain" });
      response.flushHeaders();
      const interval = setInterval(() => response.write(Buffer.alloc(1024)), 2);
      intervals.add(interval);
      response.on("close", () => {
        clearInterval(interval);
        intervals.delete(interval);
        resolveClosed();
      });
    });

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });

    try {
      const port = (server.address() as AddressInfo).port;
      const controller = new AbortController();
      const request: SafeFetchTransportRequest = {
        url: new URL(`http://public.example:${port}/${label}`),
        address: { address: "127.0.0.1", family: 4 },
        method,
        headers: new Headers(),
        signal: controller.signal,
        maxResponseBytes: 1,
        allowedContentTypes: [],
        discardResponseBody
      };
      const result = await nodeTransport(request);
      assert.equal(result.status, status);
      assert.equal(result.body.byteLength, 0);
      await withTestDeadline(
        responseClosed,
        500,
        `${label} response was drained instead of closed`
      );
    } finally {
      intervals.forEach(clearInterval);
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  async function withTestDeadline<T>(promise: Promise<T>, timeoutMs: number, message: string) {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    });
    return Promise.race([promise, timeout]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  }

  await main();
});

test("ai-provider-redirects", async () => {
  const require = createRequire(import.meta.url);
  const provider = { ...require("../../dist-electron/shared/provider-request.js"), ...require("../../dist-electron/shared/provider-response.js") };
  const { streamAITranslationInMain: desktopTranslate } = require("../../dist-electron/electron/ai-translation.js");

  const fakeKey = "REDIRECT_TEST_FAKE_KEY";
  const fakePrompt = "REDIRECT_TEST_SYNTHETIC_LYRICS";
  const originalLookup = dns.lookup;
  const originalOrigin = process.env[APP_CANONICAL_ORIGIN_ENV];
  const appOrigin = "http://127.0.0.1:3210";
  const settings = { model: "fixture-model", temperature: 0, apiKey: fakeKey };
  const received: { path: string; body: string; authorization?: string }[] = [];
  let sourceRequests = 0;
  let redirectStatus = 307;
  let location = "";
  let successful = false;
  const sink = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      received.push({ path: request.url ?? "", body, authorization: request.headers.authorization });
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ choices: [{ message: { content: "fixture translation" } }] }));
    });
  });
  const server = createServer((request, response) => {
    sourceRequests++;
    if (request.url !== "/chat/completions") received.push({ path: request.url ?? "", body: "unexpected next hop" });
    request.resume();
    if (successful) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ choices: [{ message: { content: "fixture translation" } }] }));
    } else {
      response.writeHead(redirectStatus, { location });
      response.end();
    }
  });

  async function listen(target: Server) {
    await new Promise<void>((resolve, reject) => { target.once("error", reject); target.listen(0, "127.0.0.1", resolve); });
    return (target.address() as AddressInfo).port;
  }

  async function main() {
    const sourcePort = await listen(server);
    const sinkPort = await listen(sink);
    const baseUrl = `http://127.0.0.1:${sourcePort}`;
    // Native fetch still handles redirects; only this reserved fixture hostname
    // is mapped to a local socket, without changing system DNS or using the web.
    dns.lookup = ((hostname: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
      if (hostname === "redirect-sink.invalid") {
        if (options.all) callback(null, [{ address: "127.0.0.1", family: 4 }]);
        else callback(null, "127.0.0.1", 4);
        return;
      }
      return originalLookup(hostname, options, callback);
    }) as typeof dns.lookup;
    process.env[APP_CANONICAL_ORIGIN_ENV] = appOrigin;
    try {
      location = `http://redirect-sink.invalid:${sinkPort}/sink`;
      const control = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST", body: fakePrompt, headers: { authorization: `Bearer ${fakeKey}` }
      });
      await control.text();
      assert.equal(received[0]?.body, fakePrompt, "negative control really forwards the body without the policy");
      assert.equal(received[0]?.authorization, undefined, "native cross-origin redirect strips Authorization");
      received.length = 0;

      const paths: [string, () => Promise<unknown>][] = [
        ["Next translation", async () => {
          const headers = createAppRequestHeaders({ "content-type": "application/json" });
          headers.set("origin", appOrigin);
          const response = await translate(new Request(`${appOrigin}/api/ai/translate`, {
            method: "POST",
            headers,
            body: JSON.stringify({ prompt: fakePrompt, settings: { ...settings, baseUrl } })
          }));
          const body = await response.json();
          if (!response.ok) throw new Error(body.error.code);
          return body;
        }],
        ["Electron translation", () => desktopTranslate({
          settings: { ...settings, baseUrl }, apiKey: fakeKey, prompt: fakePrompt,
          signal: new AbortController().signal,
          onStatus() {}, onReasoningDelta() {}, onDelta() {}
        })],
        ["TypeScript connection", () => testAIProviderConnection({ ...settings, baseUrl })],
        ["Electron connection", () => provider.testProviderConnection({ ...settings, baseUrl })]
      ];
      let cases = 0;
      for (const [label, run] of paths) {
        for (redirectStatus of [301, 302, 303, 307, 308]) {
          for (location of [
            `http://redirect-sink.invalid:${sinkPort}/sink`,
            `http://127.0.0.1:${sinkPort}/sink`,
            "/middle", // also a redirect loop/multi-hop: the first hop must stop
            "/chat/completions"
          ]) {
            const before = sourceRequests;
            await assert.rejects(run(), /network/, `${label}: ${redirectStatus} ${location}`);
            assert.equal(sourceRequests, before + 1, `${label}: no relative/multi-hop follow-up`);
            assert.deepEqual(received, [], `${label}: no target request, prompt or credentials`);
            cases++;
          }
        }
        successful = true;
        await run();
        successful = false;
      }
      console.log(`AI provider redirect regressions passed: ${cases} redirect cases and 4 direct loopback successes`);
    } finally {
      dns.lookup = originalLookup;
      if (originalOrigin === undefined) delete process.env[APP_CANONICAL_ORIGIN_ENV];
      else process.env[APP_CANONICAL_ORIGIN_ENV] = originalOrigin;
      for (const target of [server, sink]) {
        target.closeAllConnections();
        await new Promise<void>((resolve) => target.close(() => resolve()));
      }
    }
  }

  await main();
});

test("image-proxy-cancellation", async () => {
  const request = (signal: AbortSignal) => new Request("http://localhost/api/image-proxy?url=https%3A%2F%2Fpublic.example%2Fcover.png", { signal });
  const addresses = [{ address: "8.8.8.8", family: 4 as const }];

  async function main() {
    const pre = new AbortController();
    pre.abort();
    assert.equal((await GET(request(pre.signal))).status, 499, "route propagates pre-cancellation before DNS");
    for (const stage of ["dns", "headers"] as const) {
      const caller = new AbortController();
      let reached: () => void = () => {};
      const ready = new Promise<void>((resolve) => { reached = resolve; });
      let transportSignal: AbortSignal | undefined;
      const result = proxyImage(request(caller.signal), (url, options) => {
        assert.equal(options?.signal?.aborted, false);
        return safeFetch(url, { ...options,
          resolver: async () => { if (stage === "dns") { reached(); return new Promise(() => {}); } return addresses; },
          transport: async ({ signal }) => { transportSignal = signal; reached(); return new Promise(() => {}); }
        });
      });
      await ready;
      caller.abort();
      assert.equal((await result).status, 499);
      if (stage === "headers") assert.equal(transportSignal?.aborted, true);
    }
    let bytesSent = 0;
    let started: () => void = () => {};
    const bodyStarted = new Promise<void>((resolve) => { started = resolve; });
    let closed: () => void = () => {};
    const bodyClosed = new Promise<void>((resolve) => { closed = resolve; });
    const server = createServer((_incoming, outgoing) => {
      outgoing.writeHead(200, { "content-type": "image/png" });
      outgoing.write(Buffer.alloc(1024));
      bytesSent += 1024;
      started();
      const interval = setInterval(() => { outgoing.write(Buffer.alloc(1024)); bytesSent += 1024; }, 10);
      outgoing.on("close", () => { clearInterval(interval); closed(); });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const caller = new AbortController();
      const port = (server.address() as AddressInfo).port;
      const result = proxyImage(request(caller.signal), (_url, options) => safeFetch(`http://public.example:${port}/cover.png`, {
        ...options, resolver: async () => addresses,
        transport: (transportRequest) => nodeTransport({ ...transportRequest, address: { address: "127.0.0.1", family: 4 } })
      }));
      await bodyStarted;
      caller.abort();
      assert.equal((await result).status, 499);
      await bodyClosed;
      assert.ok(bytesSent < 8 * 1024 * 1024, "cancelled body stops before the response budget");
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    const normal = await proxyImage(request(new AbortController().signal), (url, options) => safeFetch(url, {
      ...options, resolver: async () => addresses,
      transport: async () => ({ status: 200, headers: new Headers({ "content-type": "image/png" }), body: Buffer.from("image") })
    }));
    assert.equal(normal.status, 200);
    assert.equal(await normal.text(), "image");
    console.log("Image proxy cancellation passed at pre-request, DNS, headers and native body stages.");
  }

  await main();
});

test("app-api-request-boundary", async () => {
  const APP_ORIGIN = "http://127.0.0.1:3210";
  const CROSS_SITE_ORIGIN = "https://example.invalid";
  const originalFetch = globalThis.fetch;
  const originalAppOrigin = process.env[APP_CANONICAL_ORIGIN_ENV];
  const originalTrustProxy = process.env[APP_TRUST_PROXY_ENV];
  const originalNodeEnv = process.env.NODE_ENV;
  let providerCalls = 0;

  const jsonRoutes = [
    ["search-song", searchSong],
    ["resolve-searched-song", resolveSearchedSong],
    ["fetch-lyrics", fetchLyrics],
    ["parse-song", parseSong]
  ] as const;

  async function main() {
  try {
    setAppOriginEnvironment(APP_ORIGIN, "0");
    // Replace outbound provider traffic so a boundary rejection is observable as
    // both an HTTP result and the absence of any upstream call.
    globalThis.fetch = async (input, init) => {
      providerCalls += 1;
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const providerUrl = new URL(url);
      const isExpectedHttpsProvider = providerUrl.protocol === "https:" && providerUrl.hostname === "api.example.com";
      const isExpectedLoopbackProvider = providerUrl.protocol === "http:"
        && ["127.0.0.1", "localhost", "[::1]"].includes(providerUrl.hostname);
      assert.ok(isExpectedHttpsProvider || isExpectedLoopbackProvider, `unexpected provider target: ${url}`);
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer local-key");
      assert.equal(init?.redirect, "error", "translation and connection tests refuse provider redirects");
      return Response.json({ choices: [{ message: { content: "translated" } }] });
    };

    for (const [route, handler] of [["translate", translate], ["test-connection", testConnection]] as const) {
      const badSettings = [null, [], 42, { apiKey: 123 }, { model: [] }, { baseUrl: false },
        { temperature: "1" }, { temperature: -1 }, { temperature: 3 }, { model: "x".repeat(257) },
        { apiKey: "x".repeat(8193) }, { baseUrl: "x".repeat(2049) }];
      for (const body of [null, [], 12, ...badSettings.map((settings) => ({ settings })),
        ...(route === "translate" ? [{ prompt: 123 }, { prompt: [] }, { reasoning: "yes" }, { prompt: "x".repeat(262145) }] : [])]) {
        const result = await handler(jsonRequest('/api/ai/' + route, body));
        assert.equal(result.status, 400, route + " rejects malformed transport input");
        assert.equal((await result.json()).error.code, "invalid_request");
      }
    }
    assert.equal(providerCalls, 0, "schema rejection never contacts a provider");
    const malformedSongBodies = {
      "search-song": [{ keyword: 1 }, { keyword: "" }, { keyword: "x".repeat(121) },
        ...[0, 21, 1.5, "8", null].map(limit => ({ keyword: "fixture", limit }))],
      "resolve-searched-song": [{ id: 1 }, { id: "1a" }, { id: "1".repeat(33) }, { id: "1", source: "qq" }],
      "fetch-lyrics": [{ source: "invalid", title: "fixture" }, { source: "qq", title: "" },
        { source: "qq", title: "x".repeat(241) }, { source: "qq", title: "fixture", artist: 1 }],
      "parse-song": [{ url: 1 }, { url: "" }, { url: "x".repeat(8193) }]
    };
    for (const [route, handler] of jsonRoutes) {
      for (const body of [null, [], ...malformedSongBodies[route]]) {
        const result = await handler(jsonRequest('/api/' + route, body));
        assert.equal(result.status, 400, route + " preserves transport field constraints after the schema upgrade");
        assert.equal((await result.json()).code, "invalid_request");
      }
    }
    assert.equal(providerCalls, 0, "malformed song schemas never contact a provider");
    const rejectedCrossSite = await translate(jsonRequest("/api/ai/translate", aiBody("http://127.0.0.1:11434/v1"), {
      origin: CROSS_SITE_ORIGIN
    }));
    assert.equal(rejectedCrossSite.status, 403);
    assert.equal((await rejectedCrossSite.json() as { error: { code: string } }).error.code, "cross_origin_request");

    const rejectedMediaType = await translate(jsonRequest(
      "/api/ai/translate",
      aiBody("http://127.0.0.1:11434/v1"),
      { contentType: "text/plain" }
    ));
    assert.equal(rejectedMediaType.status, 415);
    assert.equal((await rejectedMediaType.json() as { error: { code: string } }).error.code, "unsupported_media_type");
    assert.equal(providerCalls, 0, "rejected AI requests must not contact a provider");

    for (const baseUrl of [
      "http://api.example.com/v1",
      "http://192.168.1.20:11434/v1",
      "http://localhost.evil.example/v1"
    ]) {
      const response = await translate(jsonRequest("/api/ai/translate", aiBody(baseUrl)));
      assert.equal(response.status, 400, `${baseUrl} is rejected before provider fetch`);
      assert.equal((await response.json() as { error: { code: string } }).error.code, "insecure_base_url");
    }
    assert.equal(providerCalls, 0, "remote HTTP rejection sends no credential or prompt bytes");

    const remoteHttps = await translate(jsonRequest("/api/ai/translate", aiBody("https://api.example.com/v1")));
    assert.equal(remoteHttps.status, 200, "remote HTTPS remains supported");
    assert.deepEqual(await remoteHttps.json(), { choices: [{ message: { content: "translated" } }] });

    for (const baseUrl of [
      "http://127.0.0.1:11434/v1",
      "http://localhost:11434/v1",
      "http://[::1]:11434/v1"
    ]) {
      const response = await translate(jsonRequest("/api/ai/translate", aiBody(baseUrl)));
      assert.equal(response.status, 200, `${baseUrl} remains available as a custom provider`);
      assert.deepEqual(await response.json(), { choices: [{ message: { content: "translated" } }] });
    }
    assert.equal(providerCalls, 4);

    const connectionCallsBefore = providerCalls;
    const rejectedConnectionOrigin = await testConnection(jsonRequest(
      "/api/ai/test-connection",
      connectionBody("https://api.example.com/v1"),
      { origin: CROSS_SITE_ORIGIN }
    ));
    assert.equal(rejectedConnectionOrigin.status, 403);
    assert.equal(
      (await rejectedConnectionOrigin.json() as { error: { code: string } }).error.code,
      "cross_origin_request"
    );
    for (const baseUrl of [
      "http://api.example.com/v1",
      "http://localhost.evil.example/v1"
    ]) {
      const response = await testConnection(jsonRequest(
        "/api/ai/test-connection",
        connectionBody(baseUrl)
      ));
      assert.equal(response.status, 400, `${baseUrl} connection test is rejected before provider fetch`);
      assert.equal((await response.json() as { error: { code: string } }).error.code, "insecure_base_url");
    }
    assert.equal(providerCalls, connectionCallsBefore, "unsafe connection tests have zero upstream effects");

    const successfulConnection = await testConnection(jsonRequest(
      "/api/ai/test-connection",
      connectionBody("https://api.example.com/v1")
    ));
    assert.equal(successfulConnection.status, 200);
    assert.deepEqual(await successfulConnection.json(), { ok: true });
    assert.equal(providerCalls, connectionCallsBefore + 1);

    for (const [name, route] of jsonRoutes) {
      const providerCallsBefore: number = providerCalls;
      const crossSite = await route(jsonRequest(`/api/${name}`, {}, { origin: CROSS_SITE_ORIGIN }));
      await assertStandardRejection(crossSite, 403, "cross_origin_request", `${name} cross-site origin`);

      const wrongMediaType = await route(jsonRequest(`/api/${name}`, {}, { contentType: "text/plain" }));
      await assertStandardRejection(wrongMediaType, 415, "unsupported_media_type", `${name} media type`);

      const acceptedBoundary = await route(jsonRequest(`/api/${name}`, {}));
      assert.equal(acceptedBoundary.status, 400, `${name} accepts same-origin app JSON before body validation`);
      const acceptedBody = await acceptedBoundary.json() as { code?: string };
      assert.equal(acceptedBody.code, "invalid_request", `${name} reaches body validation after the boundary`);
      assert.equal(providerCalls, providerCallsBefore, `${name} boundary cases do not contact an upstream service`);
    }

    await assertAppOriginBoundary();

    const crossSiteForm = new FormData();
    const rejectedCrossSiteForm = await parseLocalAudio(formRequest(crossSiteForm, CROSS_SITE_ORIGIN));
    await assertStandardRejection(rejectedCrossSiteForm, 403, "cross_origin_request", "parse-local-audio cross-site origin");

    const rejectedJsonForm = await parseLocalAudio(jsonRequest("/api/parse-local-audio", {}));
    await assertStandardRejection(rejectedJsonForm, 415, "unsupported_media_type", "parse-local-audio media type");

    const acceptedForm = await parseLocalAudio(formRequest(new FormData(), APP_ORIGIN));
    assert.equal(acceptedForm.status, 400, "parse-local-audio accepts same-origin app multipart before form validation");
    assert.equal((await acceptedForm.json() as { code?: string }).code, "local_audio_missing_file");

    await assertLocalAudioUploadLimits();

    const nextConfigSource = readFileSync("next.config.mjs", "utf8");
    assert.match(
      nextConfigSource,
      /images:\s*\{\s*unoptimized:\s*true\s*\}/,
      "Next image optimization stays disabled so image-proxy cannot reach sharp with untrusted bytes"
    );

    const missingMarker = new Request(`${APP_ORIGIN}/api/parse-song`, {
      method: "POST",
      headers: { origin: APP_ORIGIN, "content-type": "application/json" },
      body: "{}"
    });
    await assertStandardRejection(
      await parseSong(missingMarker),
      403,
      "missing_app_request_marker",
      "missing app request marker"
    );

    const missingOrigin = new Request(`${APP_ORIGIN}/api/parse-song`, {
      method: "POST",
      headers: createAppRequestHeaders({ "content-type": "application/json" }),
      body: "{}"
    });
    await assertStandardRejection(
      await parseSong(missingOrigin),
      403,
      "cross_origin_request",
      "missing Origin is rejected"
    );

    const fetchSiteMismatch = jsonRequest("/api/parse-song", {}, { secFetchSite: "cross-site" });
    await assertStandardRejection(
      await parseSong(fetchSiteMismatch),
      403,
      "cross_origin_request",
      "cross-site fetch metadata"
    );

    const browserHeaders = createAppRequestHeaders({ "content-type": "application/json" });
    assert.equal(browserHeaders.get(APP_REQUEST_HEADER_NAME), APP_REQUEST_HEADER_VALUE);
    assert.equal(browserHeaders.get("content-type"), "application/json");

    for (const [file, endpoints] of [
      ["lib/ai/client.ts", ["/api/ai/translate"]],
      ["components/editor/LocalAudioParser.tsx", ["/api/parse-local-audio"]],
      ["components/editor/LyricsFetchPanel.tsx", ["/api/fetch-lyrics"]],
      ["components/editor/SongLinkParser.tsx", ["/api/parse-song"]],
      ["components/editor/SongSearchParser.tsx", ["/api/search-song", "/api/resolve-searched-song"]],
      ["lib/editor/history-gateway.ts", ["/api/parse-song", "/api/resolve-searched-song", "/api/parse-local-audio"]]
    ] as const) {
      const source = readFileSync(file, "utf8");
      assert.match(source, /createAppRequestHeaders/, `${file} uses the shared app request marker`);
      for (const endpoint of endpoints) {
        assert.ok(source.includes(`fetch("${endpoint}"`), `${file} keeps the ${endpoint} call covered`);
      }
    }

    console.log("app API same-origin and media-type boundary tests passed");
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnvironment(APP_CANONICAL_ORIGIN_ENV, originalAppOrigin);
    restoreEnvironment(APP_TRUST_PROXY_ENV, originalTrustProxy);
    restoreEnvironment("NODE_ENV", originalNodeEnv);
  }
  }

  await main();
  function aiBody(baseUrl: string) {
    return {
      prompt: "Translate this line.",
      reasoning: false,
      settings: {
        baseUrl,
        model: "local-model",
        apiKey: "local-key",
        temperature: 0.2
      }
    };
  }

  function connectionBody(baseUrl: string) {
    return {
      settings: {
        baseUrl,
        model: "local-model",
        apiKey: "local-key"
      }
    };
  }

  async function assertAppOriginBoundary() {
    setAppOriginEnvironment(APP_ORIGIN, "0");

    await assertBoundaryAccepted(
      await parseSong(originBoundaryRequest({
        requestUrl: "http://localhost:3210/api/parse-song",
        origin: APP_ORIGIN,
        host: "attacker.invalid",
        forwardedHost: "attacker.invalid",
        forwardedProto: "https"
      })),
      "packaged Electron accepts its injected dynamic origin without trusting Host or forwarded headers"
    );

    const browserOrigin = "http://localhost:3000";
    setAppOriginEnvironment(browserOrigin, "0");
    await assertBoundaryAccepted(
      await parseSong(originBoundaryRequest({
        requestUrl: `${browserOrigin}/api/parse-song`,
        origin: browserOrigin
      })),
      "configured direct browser origin is accepted"
    );

    const ignoredForwarded = await parseSong(originBoundaryRequest({
      requestUrl: `${browserOrigin}/api/parse-song`,
      origin: browserOrigin,
      host: "127.0.0.1:3000",
      forwardedHost: "evil.example",
      forwardedProto: "https"
    }));
    await assertBoundaryAccepted(ignoredForwarded, "untrusted forwarded headers are ignored");

    await assertStandardRejection(
      await parseSong(originBoundaryRequest({
        requestUrl: `${browserOrigin}/api/parse-song`,
        origin: "https://evil.example",
        host: "evil.example",
        forwardedHost: "evil.example",
        forwardedProto: "https"
      })),
      403,
      "cross_origin_request",
      "forged Host, forwarded host, Origin, and static marker cannot replace the configured origin"
    );

    delete process.env[APP_CANONICAL_ORIGIN_ENV];
    process.env[APP_TRUST_PROXY_ENV] = "0";
    setEnvironment("NODE_ENV", "production");
    await assertStandardRejection(
      await parseSong(originBoundaryRequest({
        requestUrl: `${APP_ORIGIN}/api/parse-song`,
        origin: APP_ORIGIN,
        host: "127.0.0.1:3210",
        forwardedHost: "127.0.0.1:3210",
        forwardedProto: "http"
      })),
      503,
      "app_origin_configuration_error",
      "production does not treat a loopback-looking request URL, Host, matching Origin, or marker as configuration"
    );

    const providerCallsBeforeConfigurationFailure = providerCalls;
    const aiConfigurationFailure = await translate(jsonRequest(
      "/api/ai/translate",
      aiBody("http://127.0.0.1:11434/v1")
    ));
    assert.equal(aiConfigurationFailure.status, 503, "AI route reports the shared origin configuration failure");
    assert.equal(
      (await aiConfigurationFailure.json() as { error: { code: string } }).error.code,
      "app_origin_configuration_error"
    );
    assert.equal(providerCalls, providerCallsBeforeConfigurationFailure, "origin configuration failures never reach AI providers");

    const proxyOrigin = "https://lyrics.example.com";
    setAppOriginEnvironment(proxyOrigin, "1");
    await assertBoundaryAccepted(
      await parseSong(originBoundaryRequest({
        requestUrl: "http://127.0.0.1:3000/api/parse-song",
        origin: proxyOrigin,
        host: "internal.invalid:3000",
        forwardedHost: "lyrics.example.com",
        forwardedProto: "https"
      })),
      "trusted proxy accepts the exact configured canonical origin"
    );

    for (const [label, options] of [
      ["forwarded host mismatch", { origin: proxyOrigin, forwardedHost: "evil.example", forwardedProto: "https" }],
      ["forwarded protocol mismatch", { origin: proxyOrigin, forwardedHost: "lyrics.example.com", forwardedProto: "http" }],
      ["origin mismatch", { origin: "https://evil.example", forwardedHost: "lyrics.example.com", forwardedProto: "https" }],
      ["missing forwarded host", { origin: proxyOrigin, forwardedProto: "https" }],
      ["missing forwarded protocol", { origin: proxyOrigin, forwardedHost: "lyrics.example.com" }],
      ["multiple forwarded hosts", { origin: proxyOrigin, forwardedHost: "lyrics.example.com, evil.example", forwardedProto: "https" }],
      ["multiple forwarded protocols", { origin: proxyOrigin, forwardedHost: "lyrics.example.com", forwardedProto: "https, http" }]
    ] as const) {
      await assertStandardRejection(
        await parseSong(originBoundaryRequest({
          requestUrl: "http://127.0.0.1:3000/api/parse-song",
          host: "internal.invalid:3000",
          ...options
        })),
        403,
        "cross_origin_request",
        `trusted proxy ${label}`
      );
    }

    for (const [label, canonicalOrigin, forwardedHost, forwardedProto] of [
      ["IPv4 port mismatch", "http://127.0.0.1:4321", "127.0.0.1:4322", "http"],
      ["IPv4 alternate spelling", "http://127.0.0.1:4321", "127.1:4321", "http"],
      ["IPv6 alternate spelling", "http://[::1]:4321", "[0:0:0:0:0:0:0:1]:4321", "http"],
      ["default HTTPS port spelling", proxyOrigin, "lyrics.example.com:443", "https"],
      ["protocol mismatch", proxyOrigin, "lyrics.example.com", "http"]
    ] as const) {
      setAppOriginEnvironment(canonicalOrigin, "1");
      await assertStandardRejection(
        await parseSong(originBoundaryRequest({
          origin: canonicalOrigin,
          forwardedHost,
          forwardedProto
        })),
        403,
        "cross_origin_request",
        label
      );
    }

    for (const [canonicalOrigin, forwardedHost] of [
      ["http://127.0.0.1:4321", "127.0.0.1:4321"],
      ["http://[::1]:4321", "[::1]:4321"]
    ] as const) {
      setAppOriginEnvironment(canonicalOrigin, "1");
      await assertBoundaryAccepted(
        await parseSong(originBoundaryRequest({
          origin: canonicalOrigin,
          forwardedHost,
          forwardedProto: "http"
        })),
        `${canonicalOrigin} remains supported through an exact trusted proxy origin`
      );
    }

    for (const [label, canonicalOrigin, suppliedOrigin, forwardedHost] of [
      ["origin default port spelling", proxyOrigin, "https://lyrics.example.com:443", "lyrics.example.com"],
      ["origin IPv4 alternate spelling", "http://127.0.0.1:4321", "http://127.1:4321", "127.0.0.1:4321"],
      ["origin IPv6 alternate spelling", "http://[::1]:4321", "http://[0:0:0:0:0:0:0:1]:4321", "[::1]:4321"]
    ] as const) {
      setAppOriginEnvironment(canonicalOrigin, "1");
      await assertStandardRejection(
        await parseSong(originBoundaryRequest({
          origin: suppliedOrigin,
          forwardedHost,
          forwardedProto: canonicalOrigin.startsWith("https:") ? "https" : "http"
        })),
        403,
        "cross_origin_request",
        label
      );
    }

    for (const invalidOrigin of [
      "",
      " https://lyrics.example.com",
      "HTTPS://lyrics.example.com",
      "https://lyrics.example.com/",
      "https://lyrics.example.com:443",
      "https://user@lyrics.example.com",
      "ftp://lyrics.example.com"
    ]) {
      setAppOriginEnvironment(invalidOrigin, "0");
      await assertStandardRejection(
        await parseSong(originBoundaryRequest({ origin: proxyOrigin })),
        503,
        "app_origin_configuration_error",
        `invalid canonical origin ${JSON.stringify(invalidOrigin)}`
      );
    }

    setAppOriginEnvironment(proxyOrigin, "true");
    await assertStandardRejection(
      await parseSong(originBoundaryRequest({ origin: proxyOrigin })),
      503,
      "app_origin_configuration_error",
      "invalid trusted proxy setting"
    );

    delete process.env[APP_CANONICAL_ORIGIN_ENV];
    process.env[APP_TRUST_PROXY_ENV] = "1";
    await assertStandardRejection(
      await parseSong(originBoundaryRequest({
        origin: proxyOrigin,
        forwardedHost: "lyrics.example.com",
        forwardedProto: "https"
      })),
      503,
      "app_origin_configuration_error",
      "trusted proxy mode requires an explicit canonical origin"
    );

    setAppOriginEnvironment(APP_ORIGIN, "0");
  }

  function originBoundaryRequest(options: {
    origin: string;
    requestUrl?: string;
    host?: string;
    forwardedHost?: string;
    forwardedProto?: string;
  }) {
    const headers = createAppRequestHeaders({
      origin: options.origin,
      "content-type": "application/json"
    });
    if (options.host !== undefined) headers.set("host", options.host);
    if (options.forwardedHost !== undefined) headers.set("x-forwarded-host", options.forwardedHost);
    if (options.forwardedProto !== undefined) headers.set("x-forwarded-proto", options.forwardedProto);
    return new Request(options.requestUrl ?? "http://next.internal:3000/api/parse-song", {
      method: "POST",
      headers,
      body: "{}"
    });
  }

  async function assertBoundaryAccepted(response: Response, label: string) {
    assert.equal(response.status, 400, label);
    assert.equal((await response.json() as { code?: string }).code, "invalid_request", label);
  }

  function setAppOriginEnvironment(origin: string, trustProxy: string) {
    process.env[APP_CANONICAL_ORIGIN_ENV] = origin;
    process.env[APP_TRUST_PROXY_ENV] = trustProxy;
  }

  function setEnvironment(name: string, value: string) {
    process.env[name] = value;
  }

  function restoreEnvironment(name: string, value: string | undefined) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }

  function jsonRequest(
    path: string,
    body: unknown,
    options: { origin?: string; contentType?: string; secFetchSite?: string } = {}
  ) {
    const headers = new Headers({
      origin: options.origin ?? APP_ORIGIN,
      "content-type": options.contentType ?? "application/json; charset=utf-8",
      [APP_REQUEST_HEADER_NAME]: APP_REQUEST_HEADER_VALUE
    });
    if (options.secFetchSite) {
      headers.set("sec-fetch-site", options.secFetchSite);
    }
    return new Request(`${APP_ORIGIN}${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body)
    });
  }

  function formRequest(body: FormData, origin: string) {
    return new Request(`${APP_ORIGIN}/api/parse-local-audio`, {
      method: "POST",
      headers: {
        origin,
        [APP_REQUEST_HEADER_NAME]: APP_REQUEST_HEADER_VALUE
      },
      body
    });
  }

  async function assertStandardRejection(
    response: Response,
    status: number,
    code: string,
    label: string
  ) {
    assert.equal(response.status, status, label);
    const body = await response.json() as { ok: boolean; error: string; code: string };
    assert.equal(body.ok, false, label);
    assert.ok(body.error, `${label} preserves the error field`);
    assert.equal(body.code, code, label);
  }

  async function assertLocalAudioUploadLimits() {
    // Exercise declared, missing, and deceptive content lengths because only the
    // streaming counter can enforce the latter two cases safely.
    assert.equal(MAX_LOCAL_AUDIO_BYTES, 100 * 1024 * 1024, "the exact file limit remains 100 MiB");
    assert.equal(
      MAX_LOCAL_AUDIO_REQUEST_BYTES,
      MAX_LOCAL_AUDIO_BYTES + LOCAL_AUDIO_MULTIPART_OVERHEAD_BYTES,
      "the request limit only adds the explicit multipart allowance"
    );

    const knownOversizedContentLength = 101 * 1024 * 1024;
    assert.ok(knownOversizedContentLength > MAX_LOCAL_AUDIO_REQUEST_BYTES);
    const knownOversized = countingMultipartRequest(
      new Uint8Array([1, 2, 3, 4]),
      "multipart/form-data; boundary=known-oversized",
      { contentLength: String(knownOversizedContentLength) }
    );
    await assertStandardRejection(
      await parseLocalAudio(knownOversized.request),
      413,
      "local_audio_too_large",
      "known oversized local-audio request"
    );
    assert.equal(knownOversized.stats.pulledBytes, 0, "known oversized Content-Length is rejected before body reads");
    assert.equal(knownOversized.stats.cancelled, true, "known oversized request actively cancels its body");

    const scaledOversized = await serializedAudioMultipart(101);
    const streamingLimit = scaledOversized.bytes.byteLength - 32;
    const missingLength = countingMultipartRequest(
      scaledOversized.bytes,
      scaledOversized.contentType,
      { chunkSize: 7 }
    );
    const missingLengthResult = await readLocalAudioMultipart(missingLength.request, streamingLimit);
    assert.equal(missingLengthResult.ok, false, "missing Content-Length still uses the streaming limit");
    if (missingLengthResult.ok) assert.fail("missing-length oversized multipart unexpectedly passed");
    await assertStandardRejection(
      missingLengthResult.response,
      413,
      "local_audio_too_large",
      "missing-length oversized multipart"
    );
    assert.ok(
      missingLength.stats.pulledBytes <= streamingLimit + 7,
      "streaming enforcement reads at most one source chunk beyond the limit"
    );
    assert.ok(
      missingLength.stats.pulledBytes < scaledOversized.bytes.byteLength,
      "streaming enforcement does not pull the complete scaled 101 MiB request"
    );
    assert.equal(missingLength.stats.cancelled, true, "streaming overflow cancels the upstream body");

    const deceptiveLength = countingMultipartRequest(
      scaledOversized.bytes,
      scaledOversized.contentType,
      { chunkSize: 7, contentLength: "1" }
    );
    const deceptiveLengthResult = await readLocalAudioMultipart(deceptiveLength.request, streamingLimit);
    assert.equal(deceptiveLengthResult.ok, false, "a deceptive small Content-Length cannot bypass streaming enforcement");
    if (deceptiveLengthResult.ok) assert.fail("deceptive-length oversized multipart unexpectedly passed");
    await assertStandardRejection(
      deceptiveLengthResult.response,
      413,
      "local_audio_too_large",
      "deceptive-length oversized multipart"
    );
    assert.ok(
      deceptiveLength.stats.pulledBytes < scaledOversized.bytes.byteLength,
      "deceptive-length enforcement stops before the complete request"
    );
    assert.equal(deceptiveLength.stats.cancelled, true, "deceptive-length overflow cancels the upstream body");

    const legal = await serializedAudioMultipart(100);
    assert.ok(
      legal.bytes.byteLength - 100 < LOCAL_AUDIO_MULTIPART_OVERHEAD_BYTES,
      "normal browser multipart metadata fits inside the explicit allowance"
    );
    const legalRequest = countingMultipartRequest(legal.bytes, legal.contentType, { chunkSize: 11 });
    const legalResult = await readLocalAudioMultipart(legalRequest.request, legal.bytes.byteLength);
    assert.equal(legalResult.ok, true, "a legal multipart body at its injected request limit is accepted");
    if (!legalResult.ok) assert.fail("legal multipart unexpectedly failed");
    assert.equal(legalResult.file.size, 100, "the legal file reaches the exact file-size check unchanged");
    assert.equal(localAudioFileSizeRejection(legalResult.file, 100), null, "an exact-limit file is not rejected");
    assert.equal(legalRequest.stats.pulledBytes, legal.bytes.byteLength, "legal multipart is consumed completely");

    const exactSizeRequest = countingMultipartRequest(
      scaledOversized.bytes,
      scaledOversized.contentType,
      { chunkSize: 13 }
    );
    const exactSizeResult = await readLocalAudioMultipart(exactSizeRequest.request, scaledOversized.bytes.byteLength);
    assert.equal(exactSizeResult.ok, true, "the scaled 101 MiB file reaches the exact file-size check");
    if (!exactSizeResult.ok) assert.fail("scaled oversized multipart failed before the file-size check");
    const exactSizeRejection = localAudioFileSizeRejection(exactSizeResult.file, 100);
    assert.ok(exactSizeRejection, "the scaled 101 MiB file is rejected by the exact file limit");
    await assertStandardRejection(
      exactSizeRejection,
      413,
      "local_audio_too_large",
      "exact local-audio file-size limit"
    );

    const malformed = countingMultipartRequest(
      new TextEncoder().encode("--malformed\r\nnot-a-form-field"),
      "multipart/form-data; boundary=malformed",
      { chunkSize: 8 }
    );
    const malformedResult = await readLocalAudioMultipart(malformed.request, 1024);
    assert.equal(malformedResult.ok, false, "malformed non-oversized multipart remains an error");
    if (malformedResult.ok) assert.fail("malformed multipart unexpectedly passed");
    await assertStandardRejection(
      malformedResult.response,
      400,
      "local_audio_invalid_multipart",
      "non-oversized malformed multipart"
    );

    const validAudio = new FormData();
    validAudio.set("file", new File([createId3AudioFixture()], "fixture.mp3", { type: "audio/mpeg" }));
    const parsedAudio = await parseLocalAudio(formRequest(validAudio, APP_ORIGIN));
    assert.equal(parsedAudio.status, 200, "a valid local-audio multipart request still parses");
    const parsedPayload = await parsedAudio.json() as {
      ok: boolean;
      data?: { title?: string; artist?: string; album?: string; lyrics?: string };
    };
    assert.equal(parsedPayload.ok, true);
    assert.equal(parsedPayload.data?.title, "Fixture Title");
    assert.equal(parsedPayload.data?.artist, "Fixture Artist");
    assert.equal(parsedPayload.data?.album, "Fixture Album");
    assert.equal(parsedPayload.data?.lyrics, "Fixture lyric");

    const validM4aAudio = new FormData();
    validM4aAudio.set("file", new File([createM4aAudioFixture()], "fixture.m4a", { type: "audio/mp4" }));
    const parsedM4aAudio = await parseLocalAudio(formRequest(validM4aAudio, APP_ORIGIN));
    assert.equal(parsedM4aAudio.status, 200, "a valid M4A multipart request parses iTunes metadata");
    const parsedM4aPayload = await parsedM4aAudio.json() as {
      ok: boolean;
      data?: { title?: string; artist?: string; album?: string; lyrics?: string; originalUrl?: string };
    };
    assert.equal(parsedM4aPayload.ok, true);
    assert.equal(parsedM4aPayload.data?.title, "Fixture M4A Title");
    assert.equal(parsedM4aPayload.data?.artist, "Fixture M4A Artist");
    assert.equal(parsedM4aPayload.data?.album, "Fixture M4A Album");
    assert.equal(parsedM4aPayload.data?.lyrics, "Fixture M4A lyric");
    assert.equal(parsedM4aPayload.data?.originalUrl, "fixture.m4a");

    const mismatchedExtensionAudio = new FormData();
    mismatchedExtensionAudio.set(
      "file",
      new File([createId3AudioFixture()], "mislabeled.flac", { type: "audio/mpeg" })
    );
    const parsedMismatchedExtensionAudio = await parseLocalAudio(
      formRequest(mismatchedExtensionAudio, APP_ORIGIN)
    );
    assert.equal(
      parsedMismatchedExtensionAudio.status,
      200,
      "a recognized MIME type retains precedence over a conflicting extension"
    );
    const parsedMismatchedExtensionPayload = await parsedMismatchedExtensionAudio.json() as {
      ok: boolean;
      data?: { title?: string; lyrics?: string };
    };
    assert.equal(parsedMismatchedExtensionPayload.ok, true);
    assert.equal(parsedMismatchedExtensionPayload.data?.title, "Fixture Title");
    assert.equal(parsedMismatchedExtensionPayload.data?.lyrics, "Fixture lyric");

    const apeAudio = new FormData();
    apeAudio.set("file", new File([createApeV2AudioFixture()], "ape-fixture.mp3", { type: "audio/mpeg" }));
    const parsedApeAudio = await parseLocalAudio(formRequest(apeAudio, APP_ORIGIN));
    assert.equal(parsedApeAudio.status, 200, "an MP3 with trailing APEv2 metadata still parses");
    const parsedApePayload = await parsedApeAudio.json() as {
      ok: boolean;
      data?: { title?: string; lyrics?: string };
    };
    assert.equal(parsedApePayload.ok, true);
    assert.equal(parsedApePayload.data?.title, "APE Fixture");
    assert.equal(parsedApePayload.data?.lyrics, "APE lyric");

    assert.equal(isLocalAudioFileTooLarge({ size: MAX_LOCAL_AUDIO_BYTES }), false);
    assert.equal(isLocalAudioFileTooLarge({ size: MAX_LOCAL_AUDIO_BYTES + 1 }), true);
    assert.equal(MAX_LOCAL_AUDIO_EMBEDDED_COVER_BYTES, 8 * 1024 * 1024);
    assert.equal(MAX_LOCAL_AUDIO_LYRICS_CHARACTERS, 256 * 1024);
    assert.equal(
      localAudioMetadataSizeRejection(
        [{ data: { byteLength: 40 } }, { data: { byteLength: 60 } }],
        "x".repeat(100),
        100,
        100
      ),
      null,
      "exact aggregate cover and lyrics budgets remain valid"
    );
    const oversizedCoverMetadata = localAudioMetadataSizeRejection(
      [{ data: { byteLength: 41 } }, { data: { byteLength: 60 } }],
      "",
      100,
      100
    );
    assert.ok(oversizedCoverMetadata);
    await assertStandardRejection(
      oversizedCoverMetadata,
      413,
      "local_audio_metadata_too_large",
      "aggregate embedded-cover budget"
    );
    const oversizedLyricsMetadata = localAudioMetadataSizeRejection([], "x".repeat(101), 100, 100);
    assert.ok(oversizedLyricsMetadata);
    await assertStandardRejection(
      oversizedLyricsMetadata,
      413,
      "local_audio_metadata_too_large",
      "embedded-lyrics budget"
    );
    console.log("local-audio upload byte-limit evidence", JSON.stringify({
      knownLengthPulledBytes: knownOversized.stats.pulledBytes,
      missingLengthPulledBytes: missingLength.stats.pulledBytes,
      deceptiveLengthPulledBytes: deceptiveLength.stats.pulledBytes,
      oversizedBodyBytes: scaledOversized.bytes.byteLength,
      knownLengthHeaderBytes: knownOversizedContentLength,
      injectedStreamingLimitBytes: streamingLimit,
      sourceChunkBytes: 7,
      browserMultipartOverheadBytes: legal.bytes.byteLength - 100
    }));
  }

  async function serializedAudioMultipart(fileBytes: number) {
    const formData = new FormData();
    formData.set("file", new File([new Uint8Array(fileBytes)], "scaled.mp3", { type: "audio/mpeg" }));
    const request = new Request(`${APP_ORIGIN}/api/parse-local-audio`, { method: "POST", body: formData });
    const contentType = request.headers.get("content-type");
    assert.ok(contentType, "serialized multipart request has a Content-Type boundary");
    return {
      bytes: new Uint8Array(await request.arrayBuffer()),
      contentType
    };
  }

  function countingMultipartRequest(
    bytes: Uint8Array,
    contentType: string,
    options: { chunkSize?: number; contentLength?: string } = {}
  ) {
    const chunkSize = options.chunkSize ?? 16;
    let offset = 0;
    let pulledBytes = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= bytes.byteLength) {
          controller.close();
          return;
        }
        const end = Math.min(offset + chunkSize, bytes.byteLength);
        const chunk = bytes.slice(offset, end);
        offset = end;
        pulledBytes += chunk.byteLength;
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      }
    }, { highWaterMark: 0 });
    const headers = createAppRequestHeaders({
      origin: APP_ORIGIN,
      "content-type": contentType
    });
    if (options.contentLength !== undefined) {
      headers.set("content-length", options.contentLength);
    }
    const init: RequestInit & { duplex: "half" } = {
      method: "POST",
      headers,
      body,
      duplex: "half"
    };

    return {
      request: new Request(`${APP_ORIGIN}/api/parse-local-audio`, init),
      stats: {
        get pulledBytes() {
          return pulledBytes;
        },
        get cancelled() {
          return cancelled;
        }
      }
    };
  }

  function createId3AudioFixture() {
    const encoder = new TextEncoder();
    const frame = (id: string, payload: Uint8Array) => {
      const header = new Uint8Array(10);
      header.set(encoder.encode(id));
      new DataView(header.buffer).setUint32(4, payload.byteLength);
      const result = new Uint8Array(header.byteLength + payload.byteLength);
      result.set(header);
      result.set(payload, header.byteLength);
      return result;
    };
    const textFrame = (id: string, value: string) => {
      const text = encoder.encode(value);
      const payload = new Uint8Array(text.byteLength + 1);
      payload[0] = 3;
      payload.set(text, 1);
      return frame(id, payload);
    };
    const lyricText = encoder.encode("[00:01.00]Fixture lyric");
    const lyricPayload = new Uint8Array(1 + 3 + 1 + lyricText.byteLength);
    lyricPayload[0] = 3;
    lyricPayload.set(encoder.encode("eng"), 1);
    lyricPayload.set(lyricText, 5);
    const frames = [
      textFrame("TIT2", "Fixture Title"),
      textFrame("TPE1", "Fixture Artist"),
      textFrame("TALB", "Fixture Album"),
      frame("USLT", lyricPayload)
    ];
    const payloadBytes = frames.reduce((total, value) => total + value.byteLength, 0);
    const header = new Uint8Array([
      0x49,
      0x44,
      0x33,
      3,
      0,
      0,
      (payloadBytes >> 21) & 0x7f,
      (payloadBytes >> 14) & 0x7f,
      (payloadBytes >> 7) & 0x7f,
      payloadBytes & 0x7f
    ]);
    const fixture = new Uint8Array(header.byteLength + payloadBytes + (417 * 3));
    fixture.set(header);
    let offset = header.byteLength;
    for (const value of frames) {
      fixture.set(value, offset);
      offset += value.byteLength;
    }
    for (let frameOffset = offset; frameOffset < fixture.byteLength; frameOffset += 417) {
      fixture.set([0xff, 0xfb, 0x90, 0x64], frameOffset);
    }
    return fixture;
  }

  function createApeV2AudioFixture() {
    const encoder = new TextEncoder();
    const item = (key: string, value: string) => {
      const encodedValue = encoder.encode(value);
      return concatBytes(
        uint32Le(encodedValue.byteLength),
        uint32Le(0),
        encoder.encode(key),
        new Uint8Array([0]),
        encodedValue
      );
    };
    const audioFrames = new Uint8Array(417 * 3);
    for (let offset = 0; offset < audioFrames.byteLength; offset += 417) {
      audioFrames.set([0xff, 0xfb, 0x90, 0x64], offset);
    }
    const items = [
      item("Title", "APE Fixture"),
      item("Lyrics", "[00:01.00]APE lyric")
    ];
    const itemBytes = items.reduce((total, value) => total + value.byteLength, 0);
    const footer = concatBytes(
      encoder.encode("APETAGEX"),
      uint32Le(2000),
      uint32Le(itemBytes + 32),
      uint32Le(items.length),
      uint32Le(0),
      new Uint8Array(8)
    );
    return concatBytes(audioFrames, ...items, footer);
  }

  function createM4aAudioFixture() {
    const encoder = new TextEncoder();
    const atom = (type: string, ...payloads: Uint8Array[]) => {
      const payload = concatBytes(...payloads);
      const header = new Uint8Array(8);
      new DataView(header.buffer).setUint32(0, header.byteLength + payload.byteLength);
      header.set(Array.from(type, (character) => character.charCodeAt(0)), 4);
      return concatBytes(header, payload);
    };
    const textAtom = (type: string, value: string) => atom(
      type,
      atom("data", new Uint8Array([0, 0, 0, 1, 0, 0, 0, 0]), encoder.encode(value))
    );

    return concatBytes(
      atom(
        "ftyp",
        new Uint8Array([0x4d, 0x34, 0x41, 0x20, 0, 0, 0, 0, 0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x32])
      ),
      atom(
        "moov",
        atom(
          "udta",
          atom(
            "meta",
            new Uint8Array(4),
            atom(
              "ilst",
              textAtom("©nam", "Fixture M4A Title"),
              textAtom("©ART", "Fixture M4A Artist"),
              textAtom("©alb", "Fixture M4A Album"),
              textAtom("©lyr", "[00:01.00]Fixture M4A lyric")
            )
          )
        )
      )
    );
  }

  function uint32Le(value: number) {
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setUint32(0, value, true);
    return bytes;
  }

  function concatBytes(...parts: Uint8Array[]) {
    const result = new Uint8Array(parts.reduce((total, value) => total + value.byteLength, 0));
    let offset = 0;
    for (const part of parts) {
      result.set(part, offset);
      offset += part.byteLength;
    }
    return result;
  }
});

test("resource-budgets", async () => {
  const APP_ORIGIN = "http://127.0.0.1:3000";
  process.env.LYRICS_CARD_APP_ORIGIN = APP_ORIGIN;
  process.env.LYRICS_CARD_TRUST_PROXY = "0";

  await main();

  async function main() {
    console.log("[resource-budget-test] json routes");
    await assertJsonRouteRequestBudgets();
    console.log("[resource-budget-test] decoded responses");
    await assertBoundedDecodedResponses();
    console.log("[resource-budget-test] control classification");
    await assertUpstreamControlClassification();
    console.log("[resource-budget-test] direct upstreams");
    await assertDirectUpstreamBudgetsAndCancellation();
    console.log("[resource-budget-test] SSE");
    await assertAIStreamTerminals();
    await assertAIStreamBudgets();
    console.log("[resource-budget-test] provider bodies");
    await assertProviderBodyBudgets();
    console.log("[resource-budget-test] local audio");
    await assertLocalAudioMetadataBudgets();

    console.log("Resource budget tests passed.");
    console.log(JSON.stringify(resourceBudgets));
  }

  async function assertJsonRouteRequestBudgets() {
    const routes = [
      ["/api/parse-song", resourceBudgets.jsonRequestBytes.parseSong, parseSong, false],
      ["/api/fetch-lyrics", resourceBudgets.jsonRequestBytes.fetchLyrics, fetchLyrics, false],
      ["/api/search-song", resourceBudgets.jsonRequestBytes.searchSong, searchSong, false],
      ["/api/resolve-searched-song", resourceBudgets.jsonRequestBytes.resolveSearchedSong, resolveSong, false],
      ["/api/ai/translate", resourceBudgets.jsonRequestBytes.aiTranslate, translate, true],
      ["/api/ai/test-connection", resourceBudgets.jsonRequestBytes.aiConnectionTest, testConnection, true]
    ] as const;

    for (const [path, limit, route, nestedError] of routes) {
      const fixture = countingJsonRequest(path, new Uint8Array(limit + 17), { chunkSize: 4096 });
      assert.equal(fixture.request.headers.has("content-length"), false, `${path} fixture is chunked/lengthless`);
      const response = await route(fixture.request);
      assert.equal(response.status, 413, `${path} rejects an oversized encoded body`);
      const payload = await response.json() as { code?: string; error?: { code?: string } };
      assert.equal(
        nestedError ? payload.error?.code : payload.code,
        nestedError ? "request_too_large" : "request_body_too_large",
        `${path} returns its stable size code`
      );
      assert.equal(fixture.stats.cancelled, true, `${path} cancels its request body on overflow`);
      assert.ok(fixture.stats.pulledBytes <= limit + 4096, `${path} reads at most one source chunk past the limit`);
    }

    const deceptive = countingJsonRequest("/api/test", new TextEncoder().encode('"oversized"'), {
      chunkSize: 2,
      contentLength: "1"
    });
    const deceptiveResult = await readLimitedJson(deceptive.request, 4);
    assert.deepEqual(deceptiveResult.ok, false);
    if (deceptiveResult.ok) assert.fail("deceptive JSON body unexpectedly passed");
    assert.equal(deceptiveResult.reason, "too_large");
    assert.equal(deceptive.stats.cancelled, true);

    const declared = countingJsonRequest("/api/test", new Uint8Array([123, 125]), {
      contentLength: "999999999999999999999999"
    });
    const declaredResult = await readLimitedJson(declared.request, 16);
    assert.equal(declaredResult.ok, false);
    assert.equal(declared.stats.pulledBytes, 0, "oversized declarations are rejected before a pull");
    assert.equal(declared.stats.cancelled, true);

    const multibyte = new TextEncoder().encode(JSON.stringify({ value: "边界🙂" }));
    const legal = countingJsonRequest("/api/test", multibyte, { chunkSize: 1 });
    const legalResult = await readLimitedJson(legal.request, multibyte.byteLength);
    assert.equal(legalResult.ok, true);
    if (legalResult.ok) assert.deepEqual(legalResult.value, { value: "边界🙂" });
  }

  async function assertBoundedDecodedResponses() {
    const decodedPayload = Buffer.from(JSON.stringify({ value: "x".repeat(4096) }));
    const compressed = gzipSync(decodedPayload);
    assert.ok(compressed.byteLength < 1024, "gzip fixture is smaller than the decoded response budget");

    await withLocalServer((request, response) => {
      if (request.url === "/gzip") {
        response.writeHead(200, {
          "content-type": "application/json",
          "content-encoding": "gzip",
          "content-length": compressed.byteLength
        });
        response.end(compressed);
        return;
      }
      response.writeHead(404).end();
    }, async (origin) => {
      const response = await fetch(`${origin}/gzip`);
      await assert.rejects(
        readResponseJsonBounded(response, 1024),
        ResponseBodyLimitExceededError,
        "the post-decompression bytes, not the small wire Content-Length, own the limit"
      );
    });

    let cancelled = false;
    const response = new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(7));
        controller.enqueue(new Uint8Array(7));
      },
      cancel() {
        cancelled = true;
      }
    }, { highWaterMark: 0 }));
    await assert.rejects(readResponseTextBounded(response, 10), ResponseBodyLimitExceededError);
    assert.equal(cancelled, true, "bounded response overflow cancels the source stream");
  }

  async function assertUpstreamControlClassification() {
    const startedAt = Date.now();
    await assert.rejects(
      withUpstreamDeadline(undefined, 10, async () => await new Promise<never>(() => {})),
      UpstreamTimeoutError
    );
    assert.ok(Date.now() - startedAt < 500, "the deadline wins even when an upstream ignores abort");

    const controller = new AbortController();
    const cancelled = withUpstreamDeadline(controller.signal, 1000, (signal) => waitForAbort(signal));
    controller.abort(new Error("fixture client disconnected"));
    await assert.rejects(cancelled, ClientRequestCancelledError);
  }

  async function assertDirectUpstreamBudgetsAndCancellation() {
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = async () => oversizedStreamedJsonResponse(
        resourceBudgets.upstreamResponseBytes.lrclibSearch
      );
      const lyricsResponse = await fetchLyrics(jsonRequest("/api/fetch-lyrics", {
        source: "unknown",
        title: "fixture",
        artist: ""
      }));
      assert.equal(lyricsResponse.status, 502);
      assert.equal((await lyricsResponse.json() as { code: string }).code, "upstream_response_too_large");

      globalThis.fetch = async () => oversizedStreamedJsonResponse(
        resourceBudgets.upstreamResponseBytes.neteaseSearch
      );
      const searchResponse = await searchSong(jsonRequest("/api/search-song", { keyword: "fixture" }));
      assert.equal(searchResponse.status, 502);
      assert.equal((await searchResponse.json() as { code: string }).code, "upstream_response_too_large");

      globalThis.fetch = async () => oversizedStreamedJsonResponse(
        resourceBudgets.upstreamResponseBytes.neteaseDetail
      );
      const detailResponse = await resolveSong(jsonRequest(
        "/api/resolve-searched-song",
        { source: "netease", id: "1" }
      ));
      assert.equal(detailResponse.status, 502);
      assert.equal((await detailResponse.json() as { code: string }).code, "upstream_response_too_large");

      let resolveFetches = 0;
      globalThis.fetch = async () => {
        resolveFetches += 1;
        if (resolveFetches === 1) {
          return new Response(JSON.stringify({
            songs: [{ name: "fixture", artists: [{ name: "artist" }], album: { name: "album" } }]
          }), { headers: { "content-type": "application/json" } });
        }
        return oversizedStreamedJsonResponse(resourceBudgets.upstreamResponseBytes.neteaseLyrics);
      };
      const lyricResponse = await resolveSong(jsonRequest(
        "/api/resolve-searched-song",
        { source: "netease", id: "1" }
      ));
      assert.equal(lyricResponse.status, 502);
      assert.equal((await lyricResponse.json() as { code: string }).code, "upstream_response_too_large");
      assert.equal(resolveFetches, 2, "the oversized lyric fixture is reached after bounded detail parsing");

      globalThis.fetch = async () => oversizedStreamedJsonResponse(
        resourceBudgets.upstreamResponseBytes.githubRelease
      );
      const update = await checkGitHubUpdate("6.2.2");
      assert.equal(update.status, "error");
      if (update.status === "error") assert.equal(update.code, "response_too_large");

      globalThis.fetch = async () => oversizedStreamedJsonResponse(
        resourceBudgets.upstreamResponseBytes.aiProviderBody
      );
      const aiResponse = await translate(jsonRequest("/api/ai/translate", {
        prompt: "fixture",
        settings: {
          apiKey: "fixture-key",
          baseUrl: "http://127.0.0.1:11434/v1",
          model: "fixture-model"
        }
      }));
      assert.equal(aiResponse.status, 502);
      assert.equal((await aiResponse.json() as { error: { code: string } }).error.code, "response_too_large");

      globalThis.fetch = async () => oversizedStreamedJsonResponse(
        resourceBudgets.upstreamResponseBytes.aiConnectionTest
      );
      const connectionResponse = await testConnection(jsonRequest("/api/ai/test-connection", {
        settings: {
          apiKey: "fixture-key",
          baseUrl: "http://127.0.0.1:11434/v1",
          model: "fixture-model"
        }
      }));
      assert.equal(connectionResponse.status, 502);
      assert.equal(
        (await connectionResponse.json() as { error: { code: string } }).error.code,
        "response_too_large"
      );

      let relayPulls = 0;
      let relayCancelled = false;
      const relayChunk = new TextEncoder().encode('data: {"choices":[{"delta":{"content":"ok"}}]}\n\n');
      globalThis.fetch = async () => new Response(new ReadableStream<Uint8Array>({
        pull(controller) {
          relayPulls += 1;
          controller.enqueue(relayChunk);
        },
        cancel() {
          relayCancelled = true;
        }
      }, { highWaterMark: 0 }), { headers: { "content-type": "text/event-stream" } });
      const relayResponse = await translate(jsonRequest("/api/ai/translate", {
        prompt: "fixture",
        settings: {
          apiKey: "fixture-key",
          baseUrl: "http://127.0.0.1:11434/v1",
          model: "fixture-model"
        }
      }));
      assert.equal(relayResponse.status, 200);
      assert.equal(relayPulls, 0, "the browser relay does not pull ahead of its downstream consumer");
      const relayReader = relayResponse.body?.getReader();
      assert.ok(relayReader);
      const firstRelayRead = await relayReader.read();
      assert.deepEqual(firstRelayRead.value, relayChunk);
      assert.equal(relayPulls, 1, "one downstream read causes exactly one upstream pull");
      await relayReader.cancel(new Error("fixture browser cancellation"));
      assert.equal(relayCancelled, true, "browser response cancellation reaches the provider body");

      globalThis.fetch = (_input, init) => new Promise((_resolve, reject) => {
        if (init?.signal?.aborted) {
          reject(init.signal.reason);
          return;
        }
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      });
      const requestController = new AbortController();
      const pendingSearch = searchSong(jsonRequest(
        "/api/search-song",
        { keyword: "fixture" },
        requestController.signal
      ));
      requestController.abort(new Error("fixture client disconnected"));
      const cancelledSearch = await pendingSearch;
      assert.equal(cancelledSearch.status, 499);
      assert.equal((await cancelledSearch.json() as { code: string }).code, "client_cancelled");

      const originalLrclibTimeout = resourceBudgets.upstreamTimeoutMs.lrclib;
      resourceBudgets.upstreamTimeoutMs.lrclib = 10;
      try {
        globalThis.fetch = async () => await new Promise<Response>(() => {});
        const timedOutLyrics = await fetchLyrics(jsonRequest("/api/fetch-lyrics", {
          source: "unknown",
          title: "fixture",
          artist: ""
        }));
        assert.equal(timedOutLyrics.status, 504);
        assert.equal((await timedOutLyrics.json() as { code: string }).code, "upstream_timeout");
      } finally {
        resourceBudgets.upstreamTimeoutMs.lrclib = originalLrclibTimeout;
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  }

  async function assertAIStreamBudgets() {
    const text = "边界🙂";
    const encoded = new TextEncoder().encode(
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "思", content: text } }] })}\n\n`
        + "data: [DONE]\n\n"
    );
    const chunks = Array.from(encoded, (byte) => new Uint8Array([byte]));
    const normal = streamResponse(chunks);
    let accumulated = "";
    let reasoning = "";
    const result = await consumeOpenAICompatibleSSE(normal.response, {
      onDelta(_delta, value) { accumulated = value; },
      onReasoningDelta(_delta, value) { reasoning = value; }
    }, {
      limits: testStreamLimits({ bufferBytes: 1024, singleEventBytes: 512 })
    });
    assert.equal(result.content, text, "multi-byte code points survive one-byte network chunks");
    assert.equal(accumulated, text);
    assert.equal(reasoning, "思");
    assert.equal(result.doneReceived, true, "[DONE] completes without waiting for EOF");
    assert.equal(normal.stats.cancelled, true, "[DONE] cancels any unread provider tail");

    const giantEvent = streamResponse([
      new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "x".repeat(100) } }] })}\n\n`)
    ]);
    await assertStreamCode(
      consumeOpenAICompatibleSSE(giantEvent.response, {}, {
        limits: testStreamLimits({ singleEventBytes: 64, bufferBytes: 1024 })
      }),
      "stream_event_too_large"
    );

    await assertStreamCode(
      consumeOpenAICompatibleSSE(streamResponse([new Uint8Array(80)]).response, {}, {
        limits: testStreamLimits({ bufferBytes: 64, singleEventBytes: 64 })
      }),
      "stream_buffer_too_large"
    );

    const outputEvents = ["1234567890", "abcdefghij"].map((content) => (
      new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`)
    ));
    await assertStreamCode(
      consumeOpenAICompatibleSSE(streamResponse(outputEvents).response, {}, {
        limits: testStreamLimits({ outputBytes: 15 })
      }),
      "stream_output_too_large"
    );

    const reasoningEvents = ["1234567890", "abcdefghij"].map((reasoning_content) => (
      new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content } }] })}\n\n`)
    ));
    await assertStreamCode(
      consumeOpenAICompatibleSSE(streamResponse(reasoningEvents).response, {}, {
        limits: testStreamLimits({ reasoningBytes: 15 })
      }),
      "stream_reasoning_too_large"
    );

    const idle = pendingStreamResponse();
    await assertStreamCode(
      consumeOpenAICompatibleSSE(idle.response, {}, {
        limits: testStreamLimits({ idleTimeoutMs: 10, totalDeadlineMs: 1000 })
      }),
      "stream_idle_timeout"
    );
    assert.equal(idle.stats.cancelled, true);

    const heartbeat = heartbeatStreamResponse(3);
    await assertStreamCode(
      consumeOpenAICompatibleSSE(heartbeat.response, {}, {
        deadlineAt: Date.now() + 18,
        limits: testStreamLimits({ idleTimeoutMs: 50, totalDeadlineMs: 18 })
      }),
      "stream_deadline_exceeded"
    );
    assert.equal(heartbeat.stats.cancelled, true);

    const userController = new AbortController();
    const infinite = heartbeatStreamResponse(3);
    const cancelled = consumeOpenAICompatibleSSE(infinite.response, {}, {
      signal: userController.signal,
      limits: testStreamLimits({ idleTimeoutMs: 100, totalDeadlineMs: 1000 })
    });
    setTimeout(() => userController.abort(new Error("fixture user cancellation")), 12);
    await assertStreamCode(cancelled, "cancelled");
    assert.equal(infinite.stats.cancelled, true);

    assert.throws(
      () => assertAICompletionBudgets("123456", "", testStreamLimits({ outputBytes: 5 })),
      (error: unknown) => error instanceof AIStreamError && error.code === "stream_output_too_large"
    );
  }

  async function assertAIStreamTerminals() {
    const event = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`;
    const content = event({ choices: [{ delta: { content: "complete translation" } }] });
    const stop = event({ choices: [{ delta: {}, finish_reason: "stop" }] });
    const done = "data: [DONE]\n\n";
    const providerError = event({ error: { code: "cancelled", message: "sk-secret-provider-detail" } });
    for (const ending of [stop + done, stop, done]) {
      const result = await consumeOpenAICompatibleSSE(new Response(content + ending));
      assert.equal(result.content, "complete translation");
      assert.equal(result.doneReceived, ending.includes(done));
    }
    for (const errorEvent of [providerError, "event: error\ndata: opaque failure\n\n",
      event({ choices: [{ delta: {}, finish_reason: "error" }] })]) {
      for (const tail of ["", done, content + stop + done]) {
        const deltas: string[] = [];
        await assert.rejects(consumeOpenAICompatibleSSE(new Response(content + errorEvent + tail), {
          onDelta: (delta) => { deltas.push(delta); }
        }), (error: unknown) => {
          assert.equal((error as { code: string }).code, "provider_error");
          assert.doesNotMatch(String(error), /sk-secret-provider-detail/);
          return true;
        });
        assert.deepEqual(deltas, ["complete translation"]);
      }
    }
    for (const body of [content, "", content + stop + providerError + done]) {
      await assert.rejects(consumeOpenAICompatibleSSE(new Response(body)),
        (error: unknown) => (error as { code: string }).code === (body.includes(providerError) ? "provider_error" : "stream_incomplete"));
    }
    for (const reason of ["length", "content_filter", "tool_calls", "function_call", "unexpected"]) {
      await assert.rejects(consumeOpenAICompatibleSSE(new Response(content + event({ choices: [{ finish_reason: reason }] }) + done)),
        (error: unknown) => (error as { code: string }).code === "stream_incomplete");
    }
    const controller = new AbortController();
    await assert.rejects(consumeOpenAICompatibleSSE(new Response(content + done), {
      onDelta: () => controller.abort()
    }, { signal: controller.signal }), (error: unknown) => (error as { code: string }).code === "cancelled");
    console.log("SSE terminal semantics passed: success, stop without DONE, sticky errors, incomplete EOF, cancellation");
  }

  async function assertProviderBodyBudgets() {
    const limit = resourceBudgets.upstreamResponseBytes.aiProviderBody;
    const declared = oversizedDeclaredJsonResponse(limit);
    await assert.rejects(readProviderResponseBody(declared), ResponseBodyLimitExceededError);

    const require = createRequire(import.meta.url);
    const electronProvider = { ...require("../../dist-electron/shared/provider-request.js"), ...require("../../dist-electron/shared/provider-response.js") } as {
      readProviderResponseBody(response: Response, signal?: AbortSignal): Promise<unknown>;
    };
    await assert.rejects(
      electronProvider.readProviderResponseBody(oversizedDeclaredJsonResponse(limit)),
      (error: unknown) => (error as { code?: string }).code === "response_too_large"
    );

    let electronBodyCancelled = false;
    const pendingElectronBody = new Response(new ReadableStream<Uint8Array>({
      pull() {},
      cancel() { electronBodyCancelled = true; }
    }, { highWaterMark: 0 }));
    const controller = new AbortController();
    const pendingRead = electronProvider.readProviderResponseBody(pendingElectronBody, controller.signal);
    controller.abort(new Error("fixture provider-body cancellation"));
    await assert.rejects(pendingRead, /fixture provider-body cancellation/);
    assert.equal(electronBodyCancelled, true, "Electron provider-body cancellation reaches the source stream");
  }

  async function assertLocalAudioMetadataBudgets() {
    let underlyingRead = false;
    const tokenizer = {
      readToken(token: { len: number }) {
        underlyingRead = true;
        return Promise.resolve(new Uint8Array(token.len));
      }
    };
    const limited = limitLocalAudioMetadataTokenizer(tokenizer, 64, 128);
    await assert.rejects(
      async () => limited.readToken({ len: 65 }),
      LocalAudioMetadataLimitExceededError,
      "the tokenizer rejects token.len before strtok3 can allocate it"
    );
    assert.equal(underlyingRead, false);

    const observer = createLocalAudioMetadataObserver();
    assert.throws(
      () => observer({
        tag: { type: "common", id: "title", value: "x".repeat(MAX_LOCAL_AUDIO_TITLE_CHARACTERS + 1) }
      }),
      LocalAudioMetadataLimitExceededError
    );
    const aggregateObserver = createLocalAudioMetadataObserver();
    aggregateObserver({
      tag: { type: "common", id: "artist", value: "x".repeat(700) }
    });
    assert.throws(
      () => aggregateObserver({
        tag: { type: "common", id: "artists", value: "x".repeat(400) }
      }),
      LocalAudioMetadataLimitExceededError,
      "repeated artist tags share one cumulative character budget"
    );
    assert.throws(
      () => observer({
        tag: { type: "common", id: "artist", value: "x".repeat(MAX_LOCAL_AUDIO_ARTIST_CHARACTERS + 1) }
      }),
      LocalAudioMetadataLimitExceededError
    );
    assert.throws(
      () => observer({
        tag: { type: "common", id: "album", value: "x".repeat(MAX_LOCAL_AUDIO_ALBUM_CHARACTERS + 1) }
      }),
      LocalAudioMetadataLimitExceededError
    );
    observer({
      tag: {
        type: "common",
        id: "picture",
        value: { data: new Uint8Array(MAX_LOCAL_AUDIO_EMBEDDED_COVER_BYTES) }
      }
    });
    assert.throws(
      () => observer({
        tag: { type: "common", id: "picture", value: { data: new Uint8Array(1) } }
      }),
      LocalAudioMetadataLimitExceededError,
      "multiple covers share one cumulative decoded-byte budget"
    );

    const longTitle = "题".repeat(MAX_LOCAL_AUDIO_TITLE_CHARACTERS + 1);
    const form = new FormData();
    form.set("file", new File([createId3TitleFixture(longTitle)], "long-title.mp3", { type: "audio/mpeg" }));
    const localResponse = await parseLocalAudio(formRequest(form));
    assert.equal(localResponse.status, 413);
    assert.equal(
      (await localResponse.json() as { code: string }).code,
      "local_audio_metadata_too_large"
    );
  }

  function countingJsonRequest(
    path: string,
    bytes: Uint8Array,
    options: { chunkSize?: number; contentLength?: string } = {}
  ) {
    const chunkSize = options.chunkSize ?? 16;
    let offset = 0;
    let pulledBytes = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= bytes.byteLength) {
          controller.close();
          return;
        }
        const end = Math.min(offset + chunkSize, bytes.byteLength);
        const chunk = bytes.slice(offset, end);
        offset = end;
        pulledBytes += chunk.byteLength;
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      }
    }, { highWaterMark: 0 });
    const headers = appHeaders("application/json");
    if (options.contentLength !== undefined) headers.set("content-length", options.contentLength);
    const init: RequestInit & { duplex: "half" } = { method: "POST", headers, body, duplex: "half" };
    return {
      request: new Request(`${APP_ORIGIN}${path}`, init),
      stats: {
        get pulledBytes() { return pulledBytes; },
        get cancelled() { return cancelled; }
      }
    };
  }

  function jsonRequest(path: string, body: unknown, signal?: AbortSignal) {
    return new Request(`${APP_ORIGIN}${path}`, {
      method: "POST",
      headers: appHeaders("application/json"),
      body: JSON.stringify(body),
      signal
    });
  }

  function formRequest(body: FormData) {
    return new Request(`${APP_ORIGIN}/api/parse-local-audio`, {
      method: "POST",
      headers: {
        origin: APP_ORIGIN,
        [APP_REQUEST_HEADER_NAME]: APP_REQUEST_HEADER_VALUE
      },
      body
    });
  }

  function appHeaders(contentType: string) {
    return new Headers({
      origin: APP_ORIGIN,
      "content-type": contentType,
      [APP_REQUEST_HEADER_NAME]: APP_REQUEST_HEADER_VALUE
    });
  }

  function oversizedDeclaredJsonResponse(limit: number) {
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("{}"));
        controller.close();
      }
    }), {
      status: 200,
      headers: {
        "content-type": "application/json",
        "content-length": String(limit + 1)
      }
    });
  }

  function oversizedStreamedJsonResponse(limit: number) {
    let remaining = limit + 1;
    return new Response(new ReadableStream<Uint8Array>({
      pull(controller) {
        if (remaining === 0) {
          controller.close();
          return;
        }
        const length = Math.min(64 * 1024, remaining);
        remaining -= length;
        controller.enqueue(new Uint8Array(length));
      }
    }, { highWaterMark: 0 }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  }

  function streamResponse(chunks: Uint8Array[]) {
    let index = 0;
    let cancelled = false;
    let pulls = 0;
    const response = new Response(new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (index >= chunks.length) {
          controller.close();
          return;
        }
        controller.enqueue(chunks[index++]);
      },
      cancel() {
        cancelled = true;
      }
    }, { highWaterMark: 0 }), { headers: { "content-type": "text/event-stream" } });
    return { response, stats: { get cancelled() { return cancelled; }, get pulls() { return pulls; } } };
  }

  function pendingStreamResponse() {
    let cancelled = false;
    const response = new Response(new ReadableStream<Uint8Array>({
      pull() {},
      cancel() { cancelled = true; }
    }, { highWaterMark: 0 }), { headers: { "content-type": "text/event-stream" } });
    return { response, stats: { get cancelled() { return cancelled; } } };
  }

  function heartbeatStreamResponse(delayMs: number) {
    let cancelled = false;
    const response = new Response(new ReadableStream<Uint8Array>({
      async pull(controller) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        if (!cancelled) controller.enqueue(new TextEncoder().encode(": fixture heartbeat\n\n"));
      },
      cancel() { cancelled = true; }
    }, { highWaterMark: 0 }), { headers: { "content-type": "text/event-stream" } });
    return { response, stats: { get cancelled() { return cancelled; } } };
  }

  function testStreamLimits(overrides: Partial<typeof resourceBudgets.aiStream>) {
    return {
      singleEventBytes: 512,
      bufferBytes: 1024,
      outputBytes: 1024,
      reasoningBytes: 1024,
      idleTimeoutMs: 100,
      totalDeadlineMs: 1000,
      ...overrides
    };
  }

  async function assertStreamCode(promise: Promise<unknown>, code: string) {
    await assert.rejects(
      promise,
      (error: unknown) => error instanceof AIStreamError && error.code === code,
      `expected AI stream error ${code}`
    );
  }

  function waitForAbort(signal: AbortSignal): Promise<never> {
    return new Promise((_resolve, reject) => {
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  }

  async function withLocalServer(
    handler: RequestListener,
    operation: (origin: string) => Promise<void>
  ) {
    const server: Server = createServer(handler);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    try {
      await operation(`http://127.0.0.1:${address.port}`);
    } finally {
      server.close();
      await once(server, "close");
    }
  }

  function createId3TitleFixture(title: string) {
    const encoder = new TextEncoder();
    const titleBytes = encoder.encode(title);
    const payload = new Uint8Array(titleBytes.byteLength + 1);
    payload[0] = 3;
    payload.set(titleBytes, 1);
    const frame = new Uint8Array(10 + payload.byteLength);
    frame.set(encoder.encode("TIT2"), 0);
    new DataView(frame.buffer).setUint32(4, payload.byteLength);
    frame.set(payload, 10);
    const header = new Uint8Array(10);
    header.set(encoder.encode("ID3"), 0);
    header.set([3, 0, 0], 3);
    header.set(toSynchsafe(frame.byteLength), 6);
    const fixture = new Uint8Array(header.byteLength + frame.byteLength + 8);
    fixture.set(header, 0);
    fixture.set(frame, header.byteLength);
    return fixture;
  }

  function toSynchsafe(value: number) {
    return new Uint8Array([
      (value >>> 21) & 0x7f,
      (value >>> 14) & 0x7f,
      (value >>> 7) & 0x7f,
      value & 0x7f
    ]);
  }
});
