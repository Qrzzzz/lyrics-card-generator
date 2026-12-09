export interface QQSongIdentity {
  type: "songid" | "songmid";
  value: string;
}

export function extractNeteaseSongId(inputUrl: string): string {
  const normalized = inputUrl.replace(/\/#\/song\?/i, "/song?");
  try {
    const url = new URL(normalized);
    const directId = url.searchParams.get("id");
    if (directId && /^\d+$/.test(directId)) return directId;
    if (url.hash) {
      const hashId = url.hash.match(/[?&]id=(\d+)/);
      if (hashId?.[1]) return hashId[1];
    }
  } catch {
    // Fall through to regex parsing.
  }
  return normalized.match(/[?&]id=(\d+)/)?.[1] || "";
}

export function extractAppleTrackId(inputUrl: string): { id: string; country: string } | null {
  try {
    const url = new URL(inputUrl);
    const parts = url.pathname.split("/").filter(Boolean);
    const country = parts[0] && /^[a-z]{2}$/i.test(parts[0]) ? parts[0].toLowerCase() : "us";
    const iParam = url.searchParams.get("i");
    const pathId = [...parts].reverse().find((part) => /^\d+$/.test(part));
    const id = iParam || pathId || "";
    return id ? { id, country } : null;
  } catch {
    return null;
  }
}

export function extractQQSongId(inputUrl: string): QQSongIdentity | null {
  try {
    const url = new URL(inputUrl);
    const songId = url.searchParams.get("songid") || url.hash.match(/[?&]songid=([^&#]+)/i)?.[1];
    if (songId) return { type: "songid", value: songId };
    const songMid = url.searchParams.get("songmid") || url.hash.match(/[?&]songmid=([^&#]+)/i)?.[1];
    if (songMid) return { type: "songmid", value: songMid };
    const pathValue = url.pathname.match(/\/songDetail\/([^/?#]+)/i)?.[1];
    if (pathValue) return { type: /^\d+$/.test(pathValue) ? "songid" : "songmid", value: pathValue };
  } catch {
    // Fall through to regex parsing.
  }
  const regexSongId = inputUrl.match(/[?&]songid=([^&#]+)/i)?.[1];
  if (regexSongId) return { type: "songid", value: regexSongId };
  const regexSongMid = inputUrl.match(/[?&]songmid=([^&#]+)/i)?.[1];
  if (regexSongMid) return { type: "songmid", value: regexSongMid };
  const pathValue = inputUrl.match(/\/songDetail\/([^/?#]+)/i)?.[1];
  return pathValue
    ? { type: /^\d+$/.test(pathValue) ? "songid" : "songmid", value: pathValue }
    : null;
}

export function extractSpotifyTrackSegment(inputUrl: string): string {
  try {
    const url = new URL(inputUrl);
    const parts = url.pathname.split("/").filter(Boolean);
    const trackIndex = parts.findIndex((part) => part.toLowerCase() === "track");
    const id = trackIndex >= 0 ? parts[trackIndex + 1] : "";
    return /^[A-Za-z0-9]{1,64}$/.test(id) ? id : "";
  } catch {
    return inputUrl.match(/\/track\/([A-Za-z0-9]{1,64})(?:[/?#]|$)/)?.[1] || "";
  }
}

export function extractSpotifyTrackId(inputUrl: string): string {
  const id = extractSpotifyTrackSegment(inputUrl);
  return /^[A-Za-z0-9]{22}$/.test(id) ? id : "";
}
