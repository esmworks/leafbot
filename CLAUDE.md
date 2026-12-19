# Leaf Bot

Notes for people and coding agents working on this repository.

This is the earlier TypeScript app (origin `esmworks/leafbot-legacy`). It is still released for the servers that run
it; the product has moved to OpenRustBot, in another repository.

## Rules

- Explain a decision by its reason. Commit messages, branch names, pull request titles and descriptions, code comments,
  test names and committed documents say why something is done, not which other project it resembles; they hold no
  paths into other repositories. Code adapted from elsewhere keeps the copyright and license notice its license
  requires. The local hooks in `.git/hooks` (`commit-msg`, `pre-push`, `reference-transaction`, names in
  `forbidden-names`) refuse the names they list in messages, branches and tags; they are not versioned, and they do
  not know every project name.
- Commit messages, pull request titles and descriptions are written in English.
- Text the person sees goes through the translation catalogs (`app/src/i18n`, `shared/src/i18n.ts`) in English and
  Turkish; `shared/src/hardcoded-text.test.ts` catches text written straight into the code. Other languages, such as
  German (`app/src/i18n/de.ts`), may lack newer keys; those show in English until translated.
- `shared/src/account.ts` and `shared/src/signal.ts` are the contract between Leaf Bot (app, server) and the
  account service and signalling relay, which run with the website and keep a copy of both files
  (`services/contract/src/` in the leafbot-web repository). Its `bots` image build stops when the copy differs from
  this repository's, so a change here is made there in the same step.
- `PRD.md`, `TASKS.md` and anything under `docs/notes/` are local working notes and stay out of the repository (they
  are in `.gitignore`).
- Pushing a `v*` tag starts the Release workflow (desktop installers and a draft GitHub release, published by hand)
  and the Images workflow (server and computer images, `latest` included, which the servers pull).

## Checks

CI (`.github/workflows/ci.yml`) runs format, lint, typecheck, build and the whole test suite on every push to `main` and
every pull request, so a whole run here adds nothing. Check what you changed:

Tests of the changed code, by file path; a change with no test runs none:

```bash
pnpm vitest run shared/src/example.test.ts
```

Types of the package that changed (`shared`, `client`, `server`, `app`, `desktop`, `computer`, `mobile`, `extension`):

```bash
pnpm --filter ./app typecheck
```

Lint and format of the changed files:

```bash
pnpm eslint app/src/example.ts
```

```bash
pnpm prettier --check app/src/example.ts
```

The `*.real.test.ts` files run against a real Claude account and are skipped unless `LEAFBOT_REAL_CLAUDE=1` is set.
`acp-conformance.real.test.ts` runs the coding agents installed on this computer and is skipped unless
`LEAFBOT_REAL_ACP=1` is set; `docs/acp-agents.md` says what it checks.

`.claude/workflows/after-change.js` reviews a finished branch before it is merged; it runs only when the person asks
for a workflow.
