import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

export const browserNodes = [24]
export const shardCount = 4
const projects = ["desktop-chromium", "tablet-chromium", "phone-chromium"]
const sorted = (values) => [...values].sort()
const json = (path) => JSON.parse(readFileSync(path, "utf8"))
const write = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + "\n")

const collectCases = (report, includeFile) => {
  assert.deepEqual(report.errors, [], "Playwright reported collection or runtime errors")
  const cases = []
  const visit = (suite) => {
    for (const spec of suite.specs ?? []) for (const test of spec.tests) {
      assert.ok(spec.id && projects.includes(test.projectName), "Unknown browser case identity")
      cases.push({
        id: `${spec.id}/${test.projectName}`,
        outcome: test.status,
        ...(includeFile ? { file: spec.file, project: test.projectName } : {}),
      })
    }
    for (const child of suite.suites ?? []) visit(child)
  }
  for (const suite of report.suites) visit(suite)
  assert.ok(cases.length > 0, "Empty browser inventory")
  assert.equal(new Set(cases.map((test) => test.id)).size, cases.length, "Duplicate browser case")
  return cases
}

export const reportCases = (report) => collectCases(report, false)

const caseDefaultMs = 2_000
// Shard 1 runs the three additional browser suites in ci.yml. Reserve their
// observed ~2.5-minute upper typical runtime without moving or skipping them.
const auxiliaryMs = 150_000
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0

export const balanceBrowserCases = (cases, timings) => {
  assert.deepEqual(timings.projects, projects, "Browser timing project order changed")
  const groups = new Map()
  for (const { id, file, project } of cases) {
    // Playwright --test-list uses paths relative to the config's rootDir.
    assert.match(file, /^(?:[a-zA-Z0-9_.-]+\/)*[a-zA-Z0-9_.-]+\.ts$/u)
    assert.ok(!file.split("/").some((part) => part === "." || part === ".."), "Invalid browser test path")
    const index = projects.indexOf(project)
    assert.ok(index >= 0, "Unknown browser test project")
    const selector = `[${project}] › ${file}`
    const entry = groups.get(selector) ?? { selector, ids: [], milliseconds: 0 }
    entry.ids.push(id)
    const rate = timings.medianMillisecondsPerCase[file]?.[index]
    entry.milliseconds += Number.isFinite(rate) && rate > 0 ? rate : caseDefaultMs
    groups.set(selector, entry)
  }
  const parts = Array.from({ length: shardCount }, (_, index) => ({
    selectors: [], ids: [], milliseconds: index === 0 ? auxiliaryMs : 0,
  }))
  // Keep a full project/file together (including serial groups and hooks).
  // Longest-first placement is deterministic even if discovery order changes.
  const ordered = [...groups.values()].sort((a, b) => b.milliseconds - a.milliseconds || compare(a.selector, b.selector))
  assert.ok(ordered.length >= shardCount, "Not enough project/file groups for four nonempty shards")
  for (const [index, group] of ordered.entries()) {
    const empty = parts.filter((part) => !part.selectors.length)
    const candidates = ordered.length - index === empty.length ? empty : parts
    const part = candidates.reduce((best, candidate) => candidate.milliseconds < best.milliseconds ? candidate : best)
    part.selectors.push(group.selector)
    part.ids.push(...group.ids)
    part.milliseconds += group.milliseconds
  }
  for (const part of parts) part.ids.sort(compare)
  verifyPartition(cases.map((test) => test.id), parts.map((part) => part.ids))
  return parts
}

const cli = ["node_modules/@playwright/test/cli.js", "test", "--config=playwright.feature.config.ts"]
const withTestList = (selectors, action) => {
  assert.ok(Array.isArray(selectors) && selectors.length > 0, "Empty browser test list")
  const dir = mkdtempSync(join(tmpdir(), "lotus-browser-shard-"))
  try {
    const file = join(dir, "tests.txt")
    writeFileSync(file, selectors.join("\n") + "\n")
    return action([`--test-list=${file}`])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
const list = (args = []) => JSON.parse(execFileSync(process.execPath, [
  ...cli, "--list", "--reporter=json", ...args,
], { env: { ...process.env, CI: "true" }, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }))

export const verifyPartition = (inventory, partitions) => {
  assert.equal(partitions.length, shardCount)
  assert.ok(partitions.every((part) => part.length > 0), "Empty browser shard")
  const union = partitions.flat()
  assert.equal(new Set(union).size, union.length, "Browser case occurs in multiple shards")
  assert.deepEqual(sorted(union), sorted(inventory), "Shards must cover exactly the original browser inventory")
}

export const summarizeShards = (receipts, { sourceSha, runId, runAttempt, verifyResult, browserResult }) => {
  assert.equal(verifyResult, "success", "Unit compatibility and canonical Node 24 verification must succeed")
  assert.equal(browserResult, "success", "Every browser shard must succeed")
  const latest = new Map()
  const attempts = new Set()
  for (const receipt of receipts) {
    assert.equal(receipt.schemaVersion, 2, "Feature browser receipts require the single-producer contract")
    assert.equal(receipt.sourceSha, sourceSha, "Browser shard source differs")
    assert.equal(receipt.runId, runId, "Browser shard run differs")
    assert.ok(Number.isSafeInteger(receipt.runAttempt) && receipt.runAttempt > 0 && receipt.runAttempt <= runAttempt)
    assert.ok(browserNodes.includes(receipt.node) && Number.isInteger(receipt.shard) && receipt.shard >= 1 && receipt.shard <= shardCount)
    const key = `${receipt.node}/${receipt.shard}`
    assert.ok(!attempts.has(`${key}/${receipt.runAttempt}`), "Duplicate browser shard attempt")
    attempts.add(`${key}/${receipt.runAttempt}`)
    if (!latest.has(key) || latest.get(key).runAttempt < receipt.runAttempt) latest.set(key, receipt)
  }
  assert.equal(latest.size, browserNodes.length * shardCount, "Missing browser shard")
  const shards = [...latest.values()].sort((a, b) => a.node - b.node || a.shard - b.shard)
  const inventory = shards[0].inventory
  assert.equal(inventory.schemaVersion, 2)
  assert.equal(inventory.producerNode, 24, "Feature browsers must consume the canonical Node 24 build")
  assert.deepEqual(inventory.projects, projects)
  verifyPartition(inventory.tests, inventory.shards)
  for (const receipt of shards) {
    assert.equal(receipt.status, "success", `Node ${receipt.node} shard ${receipt.shard} failed or was cancelled`)
    assert.equal(receipt.error, undefined, "Browser report could not be read")
    assert.deepEqual(receipt.inventory, inventory, "Browser shards used different inventories")
    assert.deepEqual(sorted(receipt.cases.map((test) => test.id)), sorted(inventory.shards[receipt.shard - 1]), "Shard omitted or duplicated browser cases")
    assert.ok(receipt.cases.every((test) => ["expected", "flaky", "skipped"].includes(test.outcome)), "Unaccepted browser result")
    assert.ok(Number.isFinite(receipt.durationMs) && receipt.durationMs > 0)
    assert.ok(Number.isFinite(Date.parse(receipt.startedAt)))
  }
  const lanes = browserNodes.map((node) => {
    const parts = shards.filter((receipt) => receipt.node === node)
    const start = Math.min(...parts.map((part) => Date.parse(part.startedAt)))
    const end = Math.max(...parts.map((part) => Date.parse(part.startedAt) + part.durationMs))
    const counts = { expected: 0, flaky: 0, skipped: 0 }
    for (const test of parts.flatMap((part) => part.cases)) counts[test.outcome]++
    return { node, cases: inventory.tests.length, ...counts, browserWallMs: end - start, browserRunnerMs: parts.reduce((sum, part) => sum + part.durationMs, 0) }
  })
  return { schemaVersion: 2, sourceSha, runId, runAttempt, lanes, shards: shards.map(({ node, shard, runAttempt, startedAt, durationMs }) => ({ node, shard, runAttempt, startedAt, durationMs })) }
}

const sourceSha = () => execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim()
const readInventory = () => {
  const inventory = json("browser-inventory.json")
  assert.equal(inventory.schemaVersion, 2)
  assert.equal(inventory.producerNode, 24)
  const manifest = json("dist/lotus-next-manifest.json")
  assert.equal(inventory.sourceSha, sourceSha())
  assert.equal(manifest.sourceRevision, inventory.sourceSha)
  assert.equal(manifest.sourceDirty, false, "CI must test a clean exact-source artifact")
  verifyPartition(inventory.tests, inventory.shards)
  return inventory
}
const receiptFiles = (directory) => readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
  const path = join(directory, entry.name)
  return entry.isDirectory() ? receiptFiles(path) : entry.name === "browser-shard.json" ? [path] : []
})

const main = () => {
  const command = process.argv[2]
  if (command === "inventory") {
    assert.equal(Number(process.versions.node.split(".")[0]), 24, "Only Node 24 produces the feature browser artifact")
    const full = list()
    assert.deepEqual(full.config.projects.map((project) => project.name), projects)
    const cases = collectCases(full, true)
    const tests = cases.map((test) => test.id)
    const plan = balanceBrowserCases(cases, json(fileURLToPath(new URL("./browser-shard-timings.json", import.meta.url))))
    const shards = plan.map((part) => withTestList(part.selectors, (args) => {
      const actual = reportCases(list(args)).map((test) => test.id)
      assert.deepEqual(sorted(actual), part.ids, "Playwright test list differs from the planned shard")
      return actual
    }))
    verifyPartition(tests, shards)
    write("browser-inventory.json", {
      schemaVersion: 2, producerNode: 24, sourceSha: sourceSha(), projects, tests, shards,
      selectors: plan.map((part) => part.selectors),
    })
    console.log(`${tests.length} cases partitioned exactly once: ${shards.map((shard) => shard.length).join(" / ")}`)
    console.log(`Estimated shard minutes including auxiliary suites: ${plan.map((part) => (part.milliseconds / 60_000).toFixed(2)).join(" / ")}`)
  } else if (command === "run") {
    const inventory = readInventory()
    const shard = Number(process.env.BROWSER_SHARD)
    assert.ok(Number.isInteger(shard) && shard >= 1 && shard <= shardCount, "Invalid browser shard number")
    // Keep the package-script environment so Playwright's webServer can resolve Vite.
    const result = withTestList(inventory.selectors?.[shard - 1], (args) => spawnSync("npm", [
      "run", "test:e2e:built", "--", ...args, "--reporter=line,html,json",
    ], { stdio: "inherit" }))
    if (result.error) throw result.error
    process.exitCode = result.status ?? 1
  } else if (command === "check-source") {
    readInventory()
  } else if (command === "receipt") {
    const receipt = { schemaVersion: 2, sourceSha: sourceSha(), runId: process.env.GITHUB_RUN_ID, runAttempt: Number(process.env.GITHUB_RUN_ATTEMPT), node: Number(process.versions.node.split(".")[0]), shard: Number(process.env.BROWSER_SHARD), status: process.env.SHARD_STATUS }
    try {
      receipt.inventory = readInventory()
      const report = json("browser-results.json")
      receipt.cases = reportCases(report)
      receipt.startedAt = report.stats.startTime
      receipt.durationMs = report.stats.duration
    } catch (error) {
      receipt.error = error.message
    }
    write("browser-shard.json", receipt)
  } else if (command === "summarize") {
    const summary = summarizeShards(receiptFiles("browser-receipts").map(json), { sourceSha: sourceSha(), runId: process.env.GITHUB_RUN_ID, runAttempt: Number(process.env.GITHUB_RUN_ATTEMPT), verifyResult: process.env.VERIFY_RESULT, browserResult: process.env.BROWSER_RESULT })
    write("browser-summary.json", summary)
    const minutes = (ms) => (ms / 60_000).toFixed(2)
    const markdown = ["## Browser acceptance", "", `Source: \`${summary.sourceSha}\`; run ${summary.runId}, attempt ${summary.runAttempt}.`, "", "| Node | Cases | Passed | Flaky | Skipped | Browser wall minutes | Browser runner minutes |", "| --- | ---: | ---: | ---: | ---: | ---: | ---: |", ...summary.lanes.map((lane) => `| ${lane.node} | ${lane.cases} | ${lane.expected} | ${lane.flaky} | ${lane.skipped} | ${minutes(lane.browserWallMs)} | ${minutes(lane.browserRunnerMs)} |`), "", "Browser timings include the all-surface Playwright invocations. Full job/workflow times and setup/auxiliary-suite runner cost must be measured from the Actions jobs API after completion.", "", "Rerun a failed shard with `gh api --method POST repos/bigduu/lotus-next/actions/jobs/JOB_ID/rerun`. GitHub also reruns dependent jobs, including this aggregate; successful unrelated shards retain their original receipts.", ""].join("\n")
    console.log(markdown)
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown)
  } else {
    throw new Error(`Unknown browser-shards command: ${command}`)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main() } catch (error) {
    console.error(error.message)
    if (process.env.GITHUB_STEP_SUMMARY && existsSync(resolve(".git"))) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Browser acceptance failed: ${error.message}\n`)
    process.exitCode = 1
  }
}
