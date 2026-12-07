import { extractNeteaseSongId } from "@/shared/song-url-identity";
import {
  buildSongInfo,
  extractMeta,
  fetchHtml,
  fetchJson,
  songInfoFromMeta,
  splitTitleAndArtist
} from "@/lib/parsers/shared";

export { extractNeteaseSongId };

type NeteaseApiSong = {
  name?: string;
  artists?: Array<{ name?: string }>;
  ar?: Array<{ name?: string }>;
  album?: {
    name?: string;
    picUrl?: string;
    blurPicUrl?: string;
  };
  al?: {
    name?: string;
    picUrl?: string;
  };
};

type NeteaseApiResponse = {
  songs?: NeteaseApiSong[];
};

export async function parseNetease(finalUrl: string, originalUrl: string, signal?: AbortSignal) {
  const songId = extractNeteaseSongId(finalUrl) || extractNeteaseSongId(originalUrl);

  if (songId) {
    try {
      return await parseNeteaseApi(songId, finalUrl, originalUrl, signal);
    } catch {
      if (signal?.aborted) throw signal.reason;
      // Continue to OG fallback below.
    }
  }

  return parseNeteaseOg(finalUrl, originalUrl, signal);
}


async function parseNeteaseApi(songId: string, finalUrl: string, originalUrl: string, signal?: AbortSignal) {
  const data = await fetchJson<NeteaseApiResponse>(
    `https://music.163.com/api/song/detail?ids=[${encodeURIComponent(songId)}]`,
    {
      headers: {
        referer: "https://music.163.com/"
      },
      signal
    }
  );
  const song = data.songs?.[0];

  if (!song?.name) {
    throw new Error("NetEase API did not return song metadata.");
  }

  const artists = song.artists || song.ar || [];
  const album = song.album || song.al;
  const coverUrl = album?.picUrl || song.album?.blurPicUrl || "";

  return buildSongInfo({
    source: "netease",
    title: song.name,
    artist: artists.map((artist) => artist.name).filter(Boolean).join(" / "),
    album: album?.name || "",
    coverUrl,
    originalUrl,
    finalUrl,
    parseMethod: "netease-api"
  });
}

async function parseNeteaseOg(finalUrl: string, originalUrl: string, signal?: AbortSignal) {
  const { html, finalUrl: fetchedFinalUrl } = await fetchHtml(finalUrl, { signal });
  const url = fetchedFinalUrl || finalUrl;

  try {
    const meta = extractMeta(html, url);
    const parsed = splitTitleAndArtist(meta.rawTitle, "netease");

    return buildSongInfo({
      source: "netease",
      title: parsed.title,
      artist: parsed.artist,
      coverUrl: meta.image,
      originalUrl,
      finalUrl: url,
      parseMethod: "netease-og"
    });
  } catch {
    return songInfoFromMeta({
      source: "netease",
      html,
      url,
      originalUrl,
      parseMethod: "netease-og"
    });
  }
}
