# Lotus Next verification

Start in the root of a clean Lotus Next checkout with Node 24. Keep the
checkout and the `dist` produced by `npm run verify` unchanged through
`test:e2e:built` and the [real Bamboo checks](#real-bamboo). Both reuse that
build. For a standalone browser run that builds first, use `npm run test:e2e`.

```sh
npm ci
npx playwright install chromium
npm run verify
npm run test:e2e:built
```

[Feature CI](../.github/workflows/ci.yml) retains browser reports and per-shard
results. [Artifact manifest](../scripts/artifact-manifest.mjs) · [Bundle budget](../scripts/bundle-budget.mjs)

## What the architecture check covers

Run `npm run architecture:check` to catch accidental changes in reviewed web
code. The [checker](../scripts/check-architecture.mjs) inspects selected source
and root files, compares per-file counts of operations such as WebSocket
construction against the expected inventory and checks startup order.
A pass means those rules found no violations in the files read.
It assumes reviewers trust the build, dependencies and module layout. When
aliases, build hooks, symlinks or competing file, index and package names
change, verify which modules the production build actually loads.

For notification channels, keep the [editor](../src/solid/settings/notifications/ChannelsSection.tsx)
on the [dedicated service](../src/services/notification/notificationChannelsApi.ts).
The [fixtures](../scripts/check-architecture.test.mjs) check imports and direct
`apiClient` calls. They accept `get` and `putOnce` on
`bamboo/config/notifications` and `post` on `notifications/test`. They reject
whole-config calls and unresolved routes in that service. The
[browser tests](../e2e/notification-channels.spec.ts) also watch for requests
to `/api/v1/bamboo/config` during the flows they exercise.

Static rules cannot confine arbitrary JavaScript. Values can travel through
objects, descriptors or reflection, and a frame may expose another window
with browser APIs such as Beacon. Running untrusted code would require an
isolated runtime that restricts network and host access, with authorization
enforced by the host.

Extend a rule only for a concrete regression. Open a separate, focused issue
with a failing example and a nearby legitimate use that must still pass.
Keep ordinary uses of clipboard, browser metadata, local names, stream
descriptors and timers working. Avoid trying to model every way JavaScript
can reach a browser API.

## Code renderer payload

For a separate measurement, run the isolated session fixture on desktop and
phone Chromium. Each case begins in a separate browser context and uses the
built HTTP server for static files. The report includes asset filenames,
response sizes, and the time from navigation to observed renderer readiness.

```sh
npm run build
PLAYWRIGHT_JSON_OUTPUT_FILE="$PWD/renderer-payload-report.json" \
  npm run test:e2e:built -- e2e/renderer-payload.spec.ts \
  --project desktop-chromium --project phone-chromium --reporter=json
npm run package:contents
```

The comparison used Node 24 and the locked Chromium fixture on macOS arm64.
The baseline is
`4f297f243b7e10bd55813ac6f54fd7e58b26aef6`. The baseline and trimmed builds have
these `lotus-next-manifest.json` resource digests respectively. [Lotus #270](https://github.com/bigduu/lotus-next/issues/270)

- `212337bbadb6271c510eec806ef60071c862200d43a5ac564b6697de60d8ac75`
- `c22888c7079e8cc961c6e3ee17717a1cff081c1073bfc5d97e2c226e9535c203`

Desktop and phone requested the same JavaScript in each fixture. Size each
unique file in the `renderer-payload` attachment with level-6 deterministic
gzip. Use
`dist/bundle-ownership.json` and `dist/asset-manifest.json` for package and
import attribution. [Bundle budget](../scripts/bundle-budget.mjs)

| Fixture and counted JavaScript | Before raw / gzip bytes | After raw / gzip bytes |
| --- | ---: | ---: |
| Startup, all requested scripts | 2,065,528 / 673,088 | 2,065,528 / 673,089 |
| Plain Markdown, additional to startup | 194,338 / 59,322 | 194,338 / 59,322 |
| First TypeScript fence, additional to plain Markdown | 418,477 / 88,212 | 401,063 / 83,088 |
| First Mermaid flowchart, additional to plain Markdown | 762,356 / 199,926 | 762,356 / 199,926 |

The Shiki engine and registry chunk accounts for the TypeScript improvement,
moving from 211,731 / 66,378 to 194,317 / 61,254 bytes. The TypeScript grammar
body contributes 181,067 / 16,095 and both GitHub themes contribute
25,613 / 5,658. The highlighter imports two themes and the JavaScript regex
engine, and language grammars stay on demand. The first Mermaid flowchart
loads its renderer and graph layout dependencies in separate chunks.

In the recorded TypeScript runs, highlighted text was observed after 835 ms on
desktop and 804 ms on phone before the change, and after 667 ms and 749 ms
respectively with the trimmed build.

The code highlighter budget is 200,000 raw and 64,000 gzip bytes of additional
static JavaScript after startup and plain Markdown. The built-browser
regression also observes the selected grammar, themes, and Mermaid as their
respective content becomes visible.

## Real Bamboo

Continue in the same shell after the checks at the top of this page. Use
Docker, OpenSSL and a clean Bamboo checkout at `REAL_BAMBOO_REVISION` in the
[runtime harness](../e2e/support/realBambooRuntime.ts). Set the path below to
that checkout. Prepare the [pinned browser](../scripts/verification-browser.mjs)
in a fresh directory outside both repositories. On Linux x64, first run
`npx playwright install-deps chromium`. macOS arm64 needs no such step.

```sh
export BAMBOO_E2E_SOURCE_DIR=/absolute/path/to/bamboo
npx playwright install ffmpeg
browser_parent="$(mktemp -d)"
browser_root="$(cd "$browser_parent" && pwd -P)/verification-browser"
node scripts/verification-browser.mjs prepare "$(pwd -P)" "$browser_root"
node node_modules/@playwright/test/cli.js test \
  --config="$browser_root/real-bamboo.config.mjs"
node scripts/published-real-bamboo-acceptance.mjs --current-source \
  --verification-browser "$browser_root"
```

Playwright runs the real Bamboo suite against the verified `dist`. Then
`--current-source` packs it with `npm pack --ignore-scripts`, checks the
extracted files against the build, and tests the package over local HTTP
and remote HTTPS/WSS. Both commands use the same pinned browser. Feature CI
uses its own Bamboo candidate and runs the two package checks as separate
jobs against [one shared package](../scripts/feature-bamboo-package.mjs).

### Standalone and historical commands

- `npm run test:e2e:real-bamboo:built` reuses `dist` with the default
  [Playwright config](../playwright.real-bamboo.config.ts).
  `npm run test:e2e:real-bamboo` runs `npm run build` first. Both require
  `BAMBOO_E2E_SOURCE_DIR`.
- With no arguments, `npm run test:e2e:published-bamboo` downloads the fixed
  public package `@bigduu/lotus-next@2026.9.14` for historical diagnosis.
  It does not exercise the current checkout's `dist`.

### Paired chat

The standalone paired chat command builds first and uses a development
binary with an isolated provider. To use the pinned browser, set
`LOTUS_REAL_CHAT_BROWSER_EXECUTABLE` to the `executablePath` recorded in
`$browser_root/browser-identity.json` by the preparation step above.
Chromium 157 fixes incorrect abort reports for completed `no-store` response
streams. [Upstream report](https://github.com/microsoft/playwright/issues/42742)

```sh
LOTUS_REAL_CHAT_BINARY=/absolute/path/to/bamboo \
  LOTUS_REAL_BAMBOO_REVISION="$(git -C /path/to/bamboo rev-parse HEAD)" \
  npm run test:e2e:chat-pair
```

The binary-backed pair also checks reading position through local JSONL completion,
Stop across reload, and manual recovery from a provider rejection at 390 and 1440 px.
With the same binary and revision exported, compare paced Markdown and plain text
in a 390 × 844 viewport with 4× CPU slowdown. Run this after the regular checks.

```sh
LOTUS_PROFILE_READING=1 npx playwright test --config=playwright.chat-pair.config.ts -g 'local JSONL stream'
```

Each case writes `reading.trace.json` and `reading.json` under
`test-results-real-bamboo-local-pair`. Open the trace in Chromium’s Performance
panel. Compare Long Tasks before and after the wheel mark and inspect the task
containing the committed mark. The JSON summary includes event delivery delays
in milliseconds. Save both reports before running the suite again.

[Published artifact configuration](../scripts/published-real-bamboo-acceptance.mjs) · [Delivery](delivery.md)
