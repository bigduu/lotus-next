// Manual refresh only. Builds and tests must also work offline.
import { readFile, writeFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"

const url = "https://models.dev/api.json"
const vendors = [
  "openai", "anthropic", "google", "deepseek", "moonshotai-cn", "moonshotai", "alibaba-cn", "alibaba",
  "zhipuai", "zhipuai-coding-plan", "zai", "zai-coding-plan", "minimax-cn", "minimax",
]
const path = fileURLToPath(new URL("../src/lib/settings/model-directory.json", import.meta.url))
async function readSource() {
  if (process.argv[2]) return JSON.parse(await readFile(process.argv[2], "utf-8"))
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(30000) })
  if (!response.ok) throw new Error("Could not load the public model directory")
  return response.json()
}
const data = await readSource()
const catalog = {}
for (const vendor of vendors) {
  const source = data[vendor]
  if (source?.id !== vendor || !Object.keys(source.models).length) throw new Error("Missing provider " + vendor)
  const models = {}
  for (const id of Object.keys(source.models).sort()) {
    const spec = source.models[id]
    if (spec.id !== id) throw new Error("Inconsistent model ID " + id)
    const { input, output, cache_read, cache_write, tiers } = spec.cost ?? {}
    models[id] = { id, limit: spec.limit, cost: { input, output, cache_read, cache_write, tiers } }
  }
  catalog[vendor] = { id: vendor, models }
}
const date = new Date().toISOString().slice(0, 10)
await writeFile(path, JSON.stringify({ url, date, catalog }) + "\n")
