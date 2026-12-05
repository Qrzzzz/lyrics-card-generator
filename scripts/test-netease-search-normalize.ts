import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { rankLyricsCandidate, stripLrcTimestamps } from "../lib/lyrics";
import { POST as parseLocalAudio } from "../app/api/parse-local-audio/route";
import {
  buildNeteaseSongUrl,
  normalizeNeteaseDetail,
  normalizeNeteaseLyrics,
  normalizeNeteaseSearchSongs,
  searchNeteaseSongs
} from "../lib/music-search/netease";

function rawSearchSong(id: number, name: string, artists: string[]) {
  return {
    id,
    name,
    ar: artists.map((artist) => ({ name: artist })),
    al: { name: `Album ${id}` }
  };
}

// Keep legacy and current upstream payload shapes covered because NetEase has
// shipped both field conventions in otherwise successful responses.
const legacyShape = normalizeNeteaseSearchSongs(
  {
    result: {
      songs: [
        {
          id: 186016,
          name: "晴天",
          artists: [{ name: "周杰伦" }],
          album: { name: "叶惠美", picUrl: "https://example.com/a.jpg" },
          duration: 269000
        }
      ]
    }
  },
  8
);

assert.equal(legacyShape.length, 1);
assert.equal(legacyShape[0].id, "186016");
assert.equal(legacyShape[0].title, "晴天");
assert.equal(legacyShape[0].artist, "周杰伦");
assert.deepEqual(legacyShape[0].artists, ["周杰伦"]);
assert.equal(legacyShape[0].album, "叶惠美");
assert.equal(legacyShape[0].durationMs, 269000);
assert.equal(legacyShape[0].coverUrl, "https://example.com/a.jpg");
assert.equal(legacyShape[0].pageUrl, "https://music.163.com/song?id=186016");

const modernShape = normalizeNeteaseSearchSongs(
  {
    result: {
      songs: [
        {
          id: "123",
          name: "Song",
          ar: [{ name: "Artist A" }, { name: "Artist B" }],
          al: { name: "Album", blurPicUrl: "https://example.com/blur.jpg" },
          dt: 1000
        },
        { name: "Missing ID" },
        { id: 456 }
      ]
    }
  },
  8
);

assert.equal(modernShape.length, 1);
assert.equal(modernShape[0].artist, "Artist A / Artist B");
assert.equal(modernShape[0].durationMs, 1000);
assert.equal(modernShape[0].coverUrl, "https://example.com/blur.jpg");

const limited = normalizeNeteaseSearchSongs(
  { result: { songs: [{ id: 1, name: "A" }, { id: 2, name: "B" }] } },
  1
);
assert.equal(limited.length, 1);

const canonicalRanking = normalizeNeteaseSearchSongs(
  {
    result: {
      songs: [
        rawSearchSong(101, "晴天", ["周杰伦-", "A-LNK"]),
        rawSearchSong(102, "晴天", ["周杰伦."]),
        rawSearchSong(103, "晴天（正式版）", ["周杰伦、"]),
        rawSearchSong(186016, "晴天", ["周杰伦"]),
        rawSearchSong(104, "晴天", ["周杰伦、"]),
        rawSearchSong(105, "晴天", ["周杰伦", "A-LNK"])
      ]
    }
  },
  6,
  "晴天 周杰伦"
);
assert.equal(canonicalRanking[0].id, "186016");
assert.deepEqual(
  canonicalRanking.map((song) => song.id),
  ["186016", "105", "101", "102", "104", "103"]
);

const unicodeRanking = normalizeNeteaseSearchSongs(
  {
    result: {
      songs: [
        rawSearchSong(201, "Café", ["THE BAND."]),
        rawSearchSong(202, "Ｃａｆｅ\u0301", ["The  Band"])
      ]
    }
  },
  2,
  "  Café   THE BAND  "
);
assert.equal(unicodeRanking[0].id, "202");
assert.deepEqual(
  unicodeRanking.map((song) => song.id),
  ["202", "201"]
);

const versionCandidates = [
  rawSearchSong(301, "Orbit", ["Artist"]),
  rawSearchSong(302, "Orbit (Acoustic)", ["Artist"]),
  rawSearchSong(303, "Orbit (Live)", ["Artist"])
];
assert.equal(
  normalizeNeteaseSearchSongs({ result: { songs: versionCandidates } }, 3, "Orbit Artist")[0].id,
  "301"
);
assert.equal(
  normalizeNeteaseSearchSongs({ result: { songs: versionCandidates } }, 3, "Orbit (Live) Artist")[0]
    .id,
  "303"
);

const multiArtistRanking = normalizeNeteaseSearchSongs(
  {
    result: {
      songs: [
        rawSearchSong(401, "Duet", ["Artist A"]),
        rawSearchSong(402, "Duet", ["Artist A", "Artist B."]),
        rawSearchSong(403, "Duet", ["Artist A", "Artist B"])
      ]
    }
  },
  3,
  "Artist B / DUET / Artist A"
);
assert.deepEqual(
  multiArtistRanking.map((song) => song.id),
  ["403", "401", "402"]
);

const artistOnlyRanking = normalizeNeteaseSearchSongs(
  {
    result: {
      songs: [
        rawSearchSong(501, "First", ["Artist A."]),
        rawSearchSong(502, "Second", ["Artist A", "Artist B"]),
        rawSearchSong(503, "Third", ["Artist A"])
      ]
    }
  },
  3,
  " artist a "
);
assert.deepEqual(
  artistOnlyRanking.map((song) => song.id),
  ["503", "502", "501"]
);

const titleOnlyRanking = normalizeNeteaseSearchSongs(
  {
    result: {
      songs: [
        rawSearchSong(601, "Orbit (Live)", ["First"]),
        rawSearchSong(602, "Orbit", ["Second"]),
        rawSearchSong(603, "Orbit", ["Third"])
      ]
    }
  },
  3,
  " orbit "
);
assert.deepEqual(
  titleOnlyRanking.map((song) => song.id),
  ["602", "603", "601"]
);

const weakFallback = normalizeNeteaseSearchSongs(
  {
    result: {
      songs: [
        rawSearchSong(701, "Alpha", ["One"]),
        rawSearchSong(702, "Beta", ["Two"]),
        rawSearchSong(703, "Gamma", ["Three"])
      ]
    }
  },
  3,
  "no semantic overlap"
);
assert.deepEqual(
  weakFallback.map((song) => song.id),
  ["701", "702", "703"]
);

const rankedThenLimited = normalizeNeteaseSearchSongs(
  {
    result: {
      songs: [
        rawSearchSong(801, "Other", ["Else"]),
        rawSearchSong(802, "晴天", ["周杰伦."]),
        rawSearchSong(803, "晴天", ["周杰伦"]),
        rawSearchSong(804, "晴天 (Live)", ["周杰伦"])
      ]
    }
  },
  2,
  "晴天 周杰伦"
);
assert.deepEqual(
  rankedThenLimited.map((song) => song.id),
  ["803", "802"]
);

const lyrics = normalizeNeteaseLyrics({
  lrc: {
    lyric: "[ar:周杰伦]\n[ti:晴天]\n[00:01.00]故事的小黄花\n[00:02.12][00:03.12]从出生那年就飘着"
  }
});
assert.equal(lyrics, "故事的小黄花\n从出生那年就飘着");

const detail = normalizeNeteaseDetail(
  {
    songs: [
      {
        name: "晴天",
        artists: [{ name: "周杰伦" }],
        album: { name: "叶惠美", picUrl: "https://example.com/a.jpg" }
      }
    ]
  },
  "186016"
);
assert.equal(detail.source, "netease");
assert.equal(detail.title, "晴天");
assert.equal(detail.artist, "周杰伦");
assert.equal(detail.album, "叶惠美");
assert.equal(detail.originalUrl, buildNeteaseSongUrl("186016"));
assert.equal(detail.finalUrl, buildNeteaseSongUrl("186016"));
assert.equal(detail.parseMethod, "netease-search");

async function testCandidatePool() {
  // Ranking may promote a strong canonical match, but weak matches must preserve
  // the provider's original order.
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  let requestedLimit = "";

  globalThis.fetch = (async (_input, init) => {
    fetchCalls += 1;
    const form = init?.body;
    assert.ok(form instanceof URLSearchParams);
    requestedLimit = form.get("limit") || "";
    assert.equal(form.get("s"), "晴天 周杰伦");
    assert.equal(form.get("offset"), "0");
    assert.equal(form.get("type"), "1");

    return Response.json({
      result: {
        songs: [
          rawSearchSong(901, "晴天", ["周杰伦."]),
          rawSearchSong(186016, "晴天", ["周杰伦"]),
          rawSearchSong(902, "Other", ["Else"])
        ]
      }
    });
  }) as typeof fetch;

  try {
    const results = await searchNeteaseSongs("晴天 周杰伦", 2);
    assert.equal(requestedLimit, "100");
    assert.deepEqual(
      results.map((song) => song.id),
      ["186016", "901"]
    );
    assert.equal(fetchCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

void testCandidatePool()
  .then(() => {
    console.log(JSON.stringify({ ok: true, neteaseSearchNormalizeTests: 40 }, null, 2));
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });

// Boundary checks for unified LRC cleaning across LRCLIB, NetEase, and local audio imports.
const boundaryLrc = [
  "[ar:周杰伦]",
  "[ti:晴天]",
  "[al:叶惠美]",
  "[by:LRC]",
  "[offset:+500]",
  "[length:04:29]",
  "[00:01.00][Chorus]",
  "[00:02.50] [合] Hello <00:03.00>world [00:03.50]again",
  "[00:04.00]你<00:04.20>好<00:04.50>世界",
  "[00:05.00]",
  "[00:06.00]",
  "[Verse 1]",
  "[00:07.12][00:08.12][男] 第一句",
  "[00:09.00][女] 第二句"
].join("\n");

const expectedCleanedLrc = [
  "[Chorus]",
  "[合] Hello world again",
  "你好世界",
  "",
  "[Verse 1]",
  "[男] 第一句",
  "[女] 第二句"
].join("\n");

assert.equal(stripLrcTimestamps(boundaryLrc), expectedCleanedLrc);

const lrclibCandidate = rankLyricsCandidate(
  { trackName: "晴天", artistName: "周杰伦", syncedLyrics: boundaryLrc },
  "晴天",
  "周杰伦"
);
assert.ok(lrclibCandidate, "LRCLIB candidate with bracketed lyric markers should be ranked");
assert.equal(lrclibCandidate.lyrics, expectedCleanedLrc);

const neteaseBoundaryLyrics = normalizeNeteaseLyrics({ lrc: { lyric: boundaryLrc } });
assert.equal(neteaseBoundaryLyrics, expectedCleanedLrc);

function buildMp3WithUsltLyrics(title: string, lyricsText: string): ArrayBuffer {
  const toSynchsafe = (value: number) => [
    (value >> 21) & 0x7f,
    (value >> 14) & 0x7f,
    (value >> 7) & 0x7f,
    value & 0x7f
  ];
  const makeFrame = (id: string, payload: Buffer) => {
    const header = Buffer.alloc(10);
    header.write(id, 0, "ascii");
    header.writeUInt32BE(payload.length, 4);
    return Buffer.concat([header, payload]);
  };
  const tit2 = makeFrame("TIT2", Buffer.concat([Buffer.from([0x03]), Buffer.from(title, "utf8")]));
  const uslt = makeFrame(
    "USLT",
    Buffer.concat([Buffer.from([0x03]), Buffer.from("zho", "ascii"), Buffer.from([0x00]), Buffer.from(lyricsText, "utf8")])
  );
  const body = Buffer.concat([tit2, uslt]);
  const tagHeader = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, ...toSynchsafe(body.length)]);
  const mpegFrame = Buffer.from([0xff, 0xfb, 0x90, 0x64, ...new Array(413).fill(0)]);
  const bytes = Buffer.concat([tagHeader, body, mpegFrame]);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

async function verifyLocalAudioBoundaryConsistency() {
  const previousOrigin = process.env.LYRICS_CARD_APP_ORIGIN;
  process.env.LYRICS_CARD_APP_ORIGIN = "http://localhost:3000";
  try {
  const form = new FormData();
  form.set("file", new File([buildMp3WithUsltLyrics("晴天", boundaryLrc)], "sample.mp3", { type: "audio/mpeg" }));
  const response = await parseLocalAudio(
    new Request("http://localhost:3000/api/parse-local-audio", {
      method: "POST",
      headers: {
        origin: "http://localhost:3000",
        "sec-fetch-site": "same-origin",
        "x-lyrics-card-request": "1"
      },
      body: form
    })
  );
  assert.equal(response.status, 200);
  const payload = (await response.json()) as { ok?: boolean; data?: { lyrics?: string } };
  assert.equal(payload.ok, true);
  assert.equal(payload.data?.lyrics, expectedCleanedLrc);
  } finally {
    if (previousOrigin === undefined) delete process.env.LYRICS_CARD_APP_ORIGIN;
    else process.env.LYRICS_CARD_APP_ORIGIN = previousOrigin;
  }
}

for (const file of ["lib/music-search/netease.ts", "app/api/parse-local-audio/route.ts"]) {
  assert.doesNotMatch(
    readFileSync(file, "utf8"),
    /function\s+stripLrcTimestamps\b/,
    `${file} must reuse shared stripLrcTimestamps from lib/lyrics.ts`
  );
}

verifyLocalAudioBoundaryConsistency().catch((error) => {
  console.error(error);
  process.exit(1);
});
