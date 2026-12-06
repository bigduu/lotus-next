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

[Published artifact configuration](../scripts/published-real-bamboo-acceptance.mjs) · [Delivery](delivery.md)
