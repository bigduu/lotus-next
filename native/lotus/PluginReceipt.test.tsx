import { expect, open, test, type App } from "nsh/test"

const base = "http://127.0.0.1:19351/api/v1/", plugins = base + "plugins"
const saved = "已保存并核对设置"
const labels = { url: "HTTPS 压缩包", local_dir: "本地目录路径", local_archive: "本地压缩包路径" }
const npm = { type: "npm", package: "test-notes", version: "1.2.3" }
const digest = "a".repeat(64)
const record = (source: unknown, version = "1.2.3") => ({
  id: "notes", name: "Notes", version, status: "installed", source,
})
const writes = (a: App) => a.requests().filter(r => r.method !== "GET")

async function review(update: boolean, reply: object, inventory: object) {
  const post = plugins + (update ? "/notes/update" : "/install")
  let sent = false
  const initial = update ? [record({ ...npm, version: "1.0.0" }, "1.0.0")] : []
  const a = await open("./CatalogFixture.tsx", {
    platform: "macos", width: 540, height: 820, network: {
      [base + "mcp/servers"]: { body: { servers: [] } },
      [plugins]: () => ({ body: { plugins: sent ? [inventory] : initial } }),
      ["POST " + post]: () => { sent = true; return { body: reply } },
    },
  })
  await a.waitFor("id:catalog-empty")
  await a.press("id:tab-plugins")
  if (update) {
    await a.waitFor("text:Notes")
    await a.press("id:catalog-card-0")
    await a.waitFor("id:catalog-action-update")
    await a.press("id:catalog-action-update")
  } else {
    await a.waitFor("id:catalog-create")
    await a.press("id:catalog-create")
  }
  await a.waitFor("id:catalog-field-package")
  return a
}

async function confirm(a: App, source: object, success: boolean) {
  await a.press("id:confirm")
  await a.waitUntil(() => !a.shows("id:catalog-field-type"))
  expect(writes(a).length).toBe(0)
  await a.press("id:confirm")
  await a.waitUntil(() => !a.shows("id:confirm"))
  expect(writes(a).map(r => JSON.parse(r.body!))).toEqual([{ source }])
  expect(a.texts().includes(saved)).toBe(success)
  expect(a.shows("id:catalog-error")).toBe(!success)
  expect(JSON.stringify([a.texts(), a.storage()]).includes("private-source")).toBe(false)
  await a.press("id:catalog-refresh")
  await a.waitFor("id:catalog-card-0")
  expect(writes(a).length).toBe(1)
  expect(a.texts().includes(saved)).toBe(false)
}

for (const update of [false, true]) {
  for (const phase of ["matching", "ack", "inventory", "missing", "bundle"]) {
    test("plugin source · " + (update ? "update " : "install ") + phase, async () => {
      const bundle = { sha256: digest, signed_by: "fixture", registry: "npm" }
      const prior = { ...npm, bundle }
      const other = { ...prior, package: "other-notes" }
      const observed = { bundle: { ...bundle, registry: phase === "bundle" ? "custom" : "npm" }, ...npm }
      const a = await review(update, record(phase === "missing" ? undefined : phase === "ack" ? other : prior),
        record(phase === "inventory" ? other : observed))
      if (!update) await a.type("id:catalog-field-package", npm.package)
      await a.type("id:catalog-field-version", npm.version)
      await confirm(a, npm, phase === "matching")
    })
  }
}

for (const type of ["url", "local_dir", "local_archive"] as const) {
  for (const changed of [false, true]) {
    test("plugin source · " + type + " retains the reviewed location and checksum · changed=" + changed, async () => {
      const url = "https://example.invalid/private-source.zip"
      const path = type === "local_archive" ? "/private-source.zip" : "/private-source"
      const spec = type === "url" ? { type, url, sha256: digest } : { type, path }
      const receipt = type === "url" ? { ...spec, signed_by: "fixture" } : spec
      const other = type === "url" ? { ...receipt, sha256: "b".repeat(64) } : { ...receipt, path: path + ".other" }
      // Matching POST and GET still cannot confirm something different from the user's selection.
      const result = record(changed ? other : receipt)
      const a = await review(false, result, result)
      await a.press("id:catalog-field-type")
      await a.press("text:" + labels[type])
      if (type === "url") {
        await a.type("id:catalog-field-url", url)
        await a.type("id:catalog-field-hash", digest)
      } else await a.type("id:catalog-field-path", path)
      await confirm(a, spec, !changed)
    })
  }
}
