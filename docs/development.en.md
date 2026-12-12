# Development guide

[简体中文](./development.zh-CN.md) · [Documentation index](./README.md) · [Desktop maintenance](./desktop.md)

This is the English development entry point for Lyrics Card Generator and is linked from the English, French, Japanese, and Spanish READMEs. Run commands from the repository root; `package.json` is authoritative for script names.

## Requirements

- Git.
- Node.js 22, matching CI and release workflows, with the bundled npm.
- Windows 10/11 x64 for building and validating Windows desktop artifacts. The Web app and most pure Node.js tests can run elsewhere, but that does not validate desktop artifacts.

The project does not require a repository-level `.env` file. AI provider URLs, models, and API keys are managed in app settings. Never place real secrets in source files, fixtures, logs, or commits.

## Clone and install

```bash
git clone https://github.com/Qrzzzz/lyrics-card-generator.git
cd lyrics-card-generator
npm ci
```

Use `npm install` when intentionally changing dependencies in an existing checkout. Prefer `npm ci` for normal checkouts, CI reproduction, and clean verification because it follows `package-lock.json` exactly.

## Start development

### Desktop renderer development server

```bash
npm run dev
```

Open `http://localhost:3000`. If the `.next` cache appears stale or damaged, use:

```bash
node scripts/clean-next-cache.mjs
npm run dev
```


### Electron desktop interface

```bash
npm run desktop:dev
```

The launcher allocates an available `127.0.0.1` port for the checkout, starts Next.js and Electron together, and cleans up its children when the desktop window exits. Do not hard-code a development port around this launcher.

### Canonical origin and reverse proxies

Every runtime that serves the mutation API must establish one canonical browser origin. The supported browser-development and Electron launchers inject it automatically. A production standalone server must set `LYRICS_CARD_APP_ORIGIN` to the exact serialized HTTP(S) origin before `npm run start`; without it, mutation routes fail closed with HTTP 503 and `app_origin_configuration_error`.

Canonical values contain only scheme, host, and a non-default port when needed: use `https://lyrics.example.com`, not a trailing slash, path, credentials, an explicit `:443`, or a non-canonical IP spelling. For a direct deployment, leave `LYRICS_CARD_TRUST_PROXY` unset or set it to `0`. Client `Host`, `X-Forwarded-Host`, and `X-Forwarded-Proto` values never select the canonical origin.

Set `LYRICS_CARD_TRUST_PROXY=1` only when a reverse proxy is the backend's exclusive ingress. The proxy must replace, rather than append, `X-Forwarded-Host` and `X-Forwarded-Proto` with one canonical value each. The forwarded scheme and host must reconstruct the already configured `LYRICS_CARD_APP_ORIGIN` exactly; missing, multiple, alternate, or mismatched values are rejected. Do not enable this mode while the Next backend remains directly reachable.

PowerShell example for a proxy-terminated production deployment:

```powershell
npm run build
$env:LYRICS_CARD_APP_ORIGIN = "https://lyrics.example.com"
$env:LYRICS_CARD_TRUST_PROXY = "1"
npm run start
```

These variables govern only the app mutation origin. AI provider Base URL policy remains independent and continues to be configured in the app.

## Repository map

| Path | Purpose |
| --- | --- |
| `app/` | Next.js pages, layout, and local API routes |
| `components/` | Editor, preview, settings, and shared React components |
| `lib/` | Document transactions, parsers, export, safe fetch, layout, and style logic |
| `electron/` | Electron main process, preload, IPC, security boundaries, and desktop persistence |
| `config/` | TypeScript configuration |
| `scripts/` | Builds, regressions, audits, artifact checks, and maintenance tools |
| `public/` | Runtime icons, fonts, and matching licenses |
| `docs/` | Development, maintenance, security, testing, and release documentation |

## Daily checks

```bash
npm run lint
npm test
```

`npm test` builds the Electron modules first. For desktop import, editing, draft recovery or export changes, run `npm run desktop:pack` followed by `npm run desktop:smoke` on Windows. See [CI gate ownership](./testing/ci-gates.md) for dependency audits, packaged assets and release verification.

## Windows desktop builds

```bash
npm run desktop:pack
```

This command typechecks, builds Next.js, prepares the desktop distribution, and asks electron-builder for an inspectable `release/win-unpacked/` directory.

```bash
npm run desktop:build
```

This creates the sole Windows x64 NSIS Setup artifact, `release/Lyrics.Card.Generator.Setup.<version>.exe`. Portable builds are not produced from v6.2.2 onward. Intermediate outputs are:

- `.next/standalone/`: original Next.js standalone output.
- `dist-desktop/server/`: cleaned bundled local service.
- `dist-desktop/app/`: minimal Electron app and packaging manifest.
- `release/`: final or inspectable Windows artifacts.

See the [desktop maintenance guide](./desktop.md) for packaging and release checks.

## Commit and PR checklist

1. Keep the change focused; do not modify versions or release notes incidentally.
2. Run scope-appropriate checks and record expensive or platform-specific gates that were not run.
3. Check `git diff --check`, documentation links, generated files, and secrets.
4. In the PR body, state the change, verification results, and anything left for CI or Windows-only execution.
