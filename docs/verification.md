# Lotus Next verification

Run the local static, Unit and built-browser checks from the repository root.

```sh
npm ci
npx playwright install chromium
npm run verify
npm run test:e2e:built
```

[Feature CI](../.github/workflows/ci.yml) retains browser reports and per-shard
results. [Artifact manifest](../scripts/artifact-manifest.mjs) · [Bundle budget](../scripts/bundle-budget.mjs)

## Code renderer payload

Measure the production build with the isolated session fixture on desktop and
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

Use Docker and the clean Bamboo source required by the [runtime harness](../e2e/support/realBambooRuntime.ts).
The package diagnostic also needs openssl.

```sh
BAMBOO_E2E_SOURCE_DIR=/absolute/path/to/bamboo npm run test:e2e:real-bamboo
BAMBOO_E2E_SOURCE_DIR=/absolute/path/to/bamboo npm run test:e2e:published-bamboo
```

For a development binary and an isolated provider, use the paired chat lane.

```sh
LOTUS_REAL_CHAT_BINARY=/absolute/path/to/bamboo \
  LOTUS_REAL_BAMBOO_REVISION="$(git -C /path/to/bamboo rev-parse HEAD)" \
  npm run test:e2e:chat-pair
```

Set `LOTUS_REAL_CHAT_BROWSER_EXECUTABLE` to the executable used for the paired
chat check. To match Feature CI, prepare its pinned browser from a clean
checkout and use the `executablePath` in the resulting `browser-identity.json`.
Chromium 157 fixes incorrect abort reports for completed `no-store` response
streams. [Upstream report](https://github.com/microsoft/playwright/issues/42742)

```sh
browser_parent="$(mktemp -d)"
browser_parent="$(cd "$browser_parent" && pwd -P)"
node scripts/verification-browser.mjs prepare "$PWD" "$browser_parent/verification-browser"
```

[Published artifact configuration](../scripts/published-real-bamboo-acceptance.mjs) · [Delivery](delivery.md)
