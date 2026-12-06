const { extractAppleTrackId, extractNeteaseSongId, extractQQSongId, extractSpotifyTrackSegment } = require("../shared/song-url-identity");
const {
  APPLE_MANUAL_IDENTITY_HOSTS,
  MANUAL_SAVE_STRING_LIMITS,
  NETEASE_MANUAL_IDENTITY_HOSTS,
  QQ_MANUAL_IDENTITY_HOSTS,
  SPOTIFY_MANUAL_IDENTITY_HOSTS,
  asciiLowercase,
  boundedString,
  normalizeHttpUrl
} = require("./import-history-primitives");

function normalizeManualHttpUrl(value) {
  return normalizeManualHttpUrlDetails(value).url;
}

function normalizeManualHttpUrlDetails(value) {
  const normalized = normalizeHttpUrl(value);
  if (!normalized) return { url: "", identityKey: "", identityState: "absent" };
  const url = new URL(normalized);
  const identity = manualUrlIdentity(value, url);
  if (identity.state === "ambiguous") {
    return { url: "", identityKey: "", identityState: "ambiguous" };
  }
  // Drop arbitrary query/hash data, then restore only provider-specific identity fields.
  url.search = "";
  for (const [key, identityValue] of identity.parameters) {
    url.searchParams.set(key, identityValue);
  }
  if (identity.pathname) url.pathname = identity.pathname;
  const sanitized = url.toString();
  return sanitized.length <= MANUAL_SAVE_STRING_LIMITS.originalUrl
    ? { url: sanitized, identityKey: identity.key, identityState: identity.state }
    : { url: "", identityKey: "", identityState: "absent" };
}

function normalizeManualSongUrls(original, final) {
  if (original.identityState === "ambiguous" || final.identityState === "ambiguous") {
    return null;
  }
  if (original.identityKey && final.identityKey && original.identityKey !== final.identityKey) {
    return null;
  }
  // Store one sanitized provenance URL; conflicting original/final song identities are rejected above.
  const selected = original.identityState === "unique"
    ? original
    : final.identityState === "unique"
      ? final
      : original.url
        ? original
        : final;
  const provenanceUrl = selected.url;
  return { originalUrl: provenanceUrl, finalUrl: provenanceUrl };
}

// Recognize identities only on exact provider hosts/routes and canonical, non-duplicated parameters.
function manualUrlIdentity(value, normalizedUrl) {
  const absentIdentity = { state: "absent", key: "", parameters: [], pathname: "" };
  const ambiguousIdentity = { state: "ambiguous", key: "", parameters: [], pathname: "" };
  let original;
  try {
    original = new URL(boundedString(value, 8192));
  } catch {
    return absentIdentity;
  }

  if (
    original.protocol !== "https:" ||
    original.port ||
    normalizedUrl.protocol !== "https:" ||
    normalizedUrl.port
  ) {
    return absentIdentity;
  }

  const host = normalizedUrl.hostname.toLowerCase();
  const originalPath = original.pathname;
  const hashRoute = original.hash.startsWith("#/") ? original.hash.slice(1) : "";
  const hashQueryIndex = hashRoute.indexOf("?");
  const hashPath = hashQueryIndex >= 0 ? hashRoute.slice(0, hashQueryIndex) : hashRoute;
  const hashParameters = new URLSearchParams(hashQueryIndex >= 0 ? hashRoute.slice(hashQueryIndex + 1) : "");
  const parameters = (names) => {
    const canonicalNames = new Set(names);
    const foldedNames = new Set(names.map(asciiLowercase));
    return [original.searchParams, hashParameters].flatMap((searchParameters) => (
      Array.from(searchParameters.entries())
        .filter(([name]) => foldedNames.has(asciiLowercase(name)))
        .map(([name, parameterValue]) => ({
          name,
          value: parameterValue,
          canonical: canonicalNames.has(name)
        }))
    ));
  };
  const exactPath = (candidate, expected) => candidate.replace(/\/+$/u, "") === expected;

  if (
    NETEASE_MANUAL_IDENTITY_HOSTS.has(host) &&
    (exactPath(originalPath, "/song") || exactPath(hashPath, "/song"))
  ) {
    const identityParameters = parameters(["id"]);
    if (identityParameters.length > 1) return ambiguousIdentity;
    if (
      identityParameters.length === 1 &&
      identityParameters[0].canonical &&
      /^\d{1,32}$/.test(identityParameters[0].value) &&
      extractNeteaseSongId(value) === identityParameters[0].value
    ) {
      const id = extractNeteaseSongId(value);
      return {
        state: "unique",
        key: `netease:${id}`,
        parameters: [["id", id]],
        pathname: exactPath(originalPath, "/song") ? "" : "/song"
      };
    }
    return absentIdentity;
  }

  if (APPLE_MANUAL_IDENTITY_HOSTS.has(host)) {
    const trackParameters = parameters(["i"]);
    const albumMatch = originalPath.match(/^\/[a-z]{2}\/album\/[^/]+\/\d+\/?$/iu);
    if (albumMatch) {
      if (trackParameters.length > 1) return ambiguousIdentity;
      const parsedTrack = extractAppleTrackId(value);
      if (
        trackParameters.length === 1 &&
        trackParameters[0].canonical &&
        /^\d{1,32}$/.test(trackParameters[0].value) &&
        parsedTrack?.id === trackParameters[0].value
      ) {
        const id = parsedTrack.id;
        return { state: "unique", key: `apple:${id}`, parameters: [["i", id]], pathname: "" };
      }
      return absentIdentity;
    }
    const songMatch = originalPath.match(/^\/[a-z]{2}\/song\/[^/]+\/(\d{1,32})\/?$/iu);
    if (songMatch) {
      if (trackParameters.length !== 0) return ambiguousIdentity;
      const parsedTrack = extractAppleTrackId(value);
      return parsedTrack?.id === songMatch[1]
        ? { state: "unique", key: `apple:${parsedTrack.id}`, parameters: [], pathname: "" }
        : absentIdentity;
    }
  }

  if (QQ_MANUAL_IDENTITY_HOSTS.has(host)) {
    const identityParameters = parameters(["songid", "songmid"]);
    const pathCandidate = hashPath || originalPath;
    const pathMatch = pathCandidate.match(/^\/(?:n\/ryqq\/)?songDetail\/([A-Za-z0-9]{1,64})\/?$/iu);
    const parsedSong = extractQQSongId(value);
    if (pathMatch) {
      if (identityParameters.length !== 0) return ambiguousIdentity;
      if (!parsedSong || parsedSong.value !== pathMatch[1]) return absentIdentity;
      const id = parsedSong.value;
      const kind = parsedSong.type;
      return {
        state: "unique",
        key: `qq:${kind}:${id}`,
        parameters: [],
        pathname: hashPath ? pathCandidate : ""
      };
    }
    const permitsQueryIdentity = ["/song", "/portal/player.html", "/player"].some((candidate) => (
      exactPath(originalPath, candidate) || exactPath(hashPath, candidate)
    ));
    if (permitsQueryIdentity && identityParameters.length > 1) return ambiguousIdentity;
    if (permitsQueryIdentity && identityParameters.length === 1 && identityParameters[0].canonical) {
      const { name, value: id } = identityParameters[0];
      const valid = name === "songid" ? /^\d{1,32}$/u.test(id) : /^[A-Za-z0-9]{1,64}$/u.test(id);
      const expectedType = name === "songid" ? "songid" : "songmid";
      if (valid && parsedSong?.type === expectedType && parsedSong.value === id) {
        return {
          state: "unique",
          key: `qq:${name}:${id}`,
          parameters: [[name, id]],
          pathname: !exactPath(originalPath, pathCandidate) && hashPath ? pathCandidate : ""
        };
      }
    }
    if (permitsQueryIdentity) return absentIdentity;
  }

  if (SPOTIFY_MANUAL_IDENTITY_HOSTS.has(host)) {
    const trackMatch = originalPath.match(/^\/track\/([A-Za-z0-9]{1,64})\/?$/u);
    const track = extractSpotifyTrackSegment(value);
    if (trackMatch && track === trackMatch[1]) {
      return { state: "unique", key: `spotify:${track}`, parameters: [], pathname: "" };
    }
  }

  return absentIdentity;
}


module.exports = { manualUrlIdentity, normalizeManualHttpUrl, normalizeManualHttpUrlDetails, normalizeManualSongUrls };
