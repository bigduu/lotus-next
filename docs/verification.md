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
