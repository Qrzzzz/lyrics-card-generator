# Personal site synchronization

The public documentation page for this project is imported into [Qrzzzz.github.io](https://github.com/Qrzzzz/Qrzzzz.github.io). This repository sends a `repository_dispatch` event whenever `README.md` or `docs/**` changes on `main`.

## One-time setup

The source repository's default `GITHUB_TOKEN` cannot write to the separate website repository. Add a fine-grained personal access token as an Actions secret:

1. Create a fine-grained token scoped only to `Qrzzzz/Qrzzzz.github.io`.
2. Grant the target repository **Contents: Read and write** permission. This is the permission required by GitHub's repository-dispatch endpoint.
3. In this source repository, open **Settings → Secrets and variables → Actions → New repository secret**.
4. Name the secret `SITE_SYNC_TOKEN` and paste the token value.
5. Run **Actions → Notify personal site → Run workflow** once to verify the dispatch.

The token is used only by the notification step, is never printed, and is not granted to the source workflow's `GITHUB_TOKEN`. If the secret is absent, the workflow exits with a warning; the website's scheduled refresh remains the fallback.

## Refresh behavior

- A push changing `README.md` or `docs/**` on `main` triggers an immediate site refresh.
- The website also performs a scheduled upstream refresh.
- The website's manual deployment workflow defaults to fetching the latest upstream commits; its `refresh_sources` input can be disabled when a pinned snapshot is intentionally required.
- The website validates the complete imported snapshot before replacing generated files. A failed import leaves the last successful generated content intact.

The website workflow listens for the `lyrics-card-docs-updated` event. Its payload records the source repository and commit for diagnostics; the website resolves and validates the current upstream snapshot itself.
