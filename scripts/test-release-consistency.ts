import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import packageJson from "../package.json";

const releaseLocales = ["zh-CN", "zh-TW", "en", "fr", "ja", "es"] as const;
const releaseVersion = packageJson.version;
const unpublishedStatusMarkers: Record<(typeof releaseLocales)[number], string> = {
  "zh-CN": "尚未发布",
  "zh-TW": "尚未發布",
  en: "not yet released",
  fr: "pas encore publié",
  ja: "未公開",
  es: "aún no publicado"
};

const packageLock = JSON.parse(readFileSync(resolve("package-lock.json"), "utf8"));
assert.equal(packageLock.version, releaseVersion);
assert.equal(packageLock.packages[""].version, releaseVersion);

const releaseNoteSources = releaseLocales.map((locale) =>
  readFileSync(resolve(`docs/releases/v${releaseVersion}.${locale}.md`), "utf8")
);
for (const note of releaseNoteSources) assert.ok(note.trim(), "release notes must not be empty");
const candidateMarkerCount = releaseNoteSources.filter((source, index) =>
  source.includes(unpublishedStatusMarkers[releaseLocales[index]])
).length;
const requirePublishedReleaseNotes = process.env.REQUIRE_PUBLISHED_RELEASE_NOTES === "1";
assert.ok(
  candidateMarkerCount === 0 || candidateMarkerCount === releaseLocales.length,
  "all six release-note locales must agree on published or candidate status"
);
if (requirePublishedReleaseNotes) {
  assert.equal(
    candidateMarkerCount,
    0,
    "tag release quality gates require published wording in all six release-note locales"
  );
}
const isReleaseCandidate = candidateMarkerCount === releaseLocales.length;

console.log(JSON.stringify({
  ok: true,
  releaseCandidateVersion: releaseVersion,
  releaseStatus: isReleaseCandidate ? "local-candidate" : "published",
  releaseConsistencyLocales: releaseLocales.length
}, null, 2));
