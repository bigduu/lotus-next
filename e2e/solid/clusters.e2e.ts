import { expect, test, type Locator, type Page } from "@playwright/test"
import type {
  ClusterUpsertRequest, FabricCluster, FabricNode, NodeUpsertRequest,
} from "../../src/services/config/SettingsService"
import { installArtifactRuntime, standaloneScenario } from "../support/artifactRuntime.js"

const remoteId = "remote-node"
const backendSecretMarker = "unexpected-synthetic-credential"
const fingerprint = "SHA256:synthetic-fixture-host"
const artifactChecksum = "a".repeat(64)

function worker(): FabricNode {
  return {
    id: remoteId, label: "Remote fixture", enabled: true, trust_level: "trusted",
    placement: {
      type: "ssh", host: "worker.example.test", port: 2222, username: "fixture",
      auth: { method: "password" }, host_key_fingerprint: fingerprint,
    },
    deploy: { artifact_path: "/fixture/bamboo", artifact_sha256: artifactChecksum, auto_recover: true },
    state: { status: "running" },
  }
}

type RequestEntry = { method: string; path: string; body?: unknown }
const button = (view: Locator, name: string) => view.getByRole("button", { name, exact: true })
const settingsRoot = (page: Page) => page.locator('[data-slot="settings-page"]')
const nodeSection = (page: Page) => settingsRoot(page).getByRole("region", { name: "Nodes", exact: true })
const clusterSection = (page: Page) => settingsRoot(page).getByRole("region", { name: "Clusters", exact: true }).last()
const nodeRow = (page: Page, label: string) => nodeSection(page).getByRole("listitem").filter({ hasText: label })

async function installFixture(page: Page, baseURL: string | undefined, locale = "en-US") {
  const entryUrl = new URL("/", baseURL).href
  await page.addInitScript((language) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", language)
    localStorage.setItem("lotus_experience_mode_v1", "advanced")
  }, locale)
  const observed = await installArtifactRuntime(page, {
    ...standaloneScenario, origin: new URL(entryUrl).origin, entryUrl,
  }, [], { serveStaticFromLocalServer: true })
  const nodes: FabricNode[] = [worker()]
  const clusters: FabricCluster[] = []
  const requests: RequestEntry[] = []
  let refuseMembership = false
  let revision = 4
  await page.route("**/api/v1/bamboo/config/sections/cluster-fabric", (route) => {
    const ssh = nodes[0]?.placement
    const password = ssh?.type === "ssh" && ssh.auth.method === "password"
    requests.push({ method: "GET", path: "nodes" })
    return route.fulfill({ json: { revision, data: { nodes, clusters, credential_status: {
      [remoteId]: {
        password: { state: password ? "configured" : "missing" },
        private_key: { state: "missing" },
        passphrase: { state: password ? "missing" : "configured" },
      },
    } } } })
  })
  await page.route(/[/]api[/]v1[/]bamboo[/]settings[/](nodes|clusters)(?:[/][^/?]+)?(?:[?]expected_revision=4)?$/, (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.split("/").slice(5).join("/")
    const method = request.method()
    const body = request.postDataJSON()
    requests.push({ method, path, ...(body ? { body } : {}) })
    if (method === "POST" && path === "nodes") {
      const created = { ...(body as NodeUpsertRequest), id: "local-test-node", state: { status: "not_deployed" } } as FabricNode
      nodes.push(created)
      return route.fulfill({ json: created })
    }
    if (method === "PUT" && path === `nodes/${remoteId}`) {
      nodes[0] = { ...nodes[0], ...(body as NodeUpsertRequest) }
      return route.fulfill({ json: nodes[0] })
    }
    if (method === "DELETE" && path === "nodes/local-test-node") {
      const index = nodes.findIndex((node) => node.id === "local-test-node")
      if (index !== -1) nodes.splice(index, 1)
      return route.fulfill({ status: 204 })
    }
    if (method === "POST" && path === "clusters") {
      clusters.push(body as ClusterUpsertRequest)
      return route.fulfill({ json: { clusters } })
    }
    if (method === "PUT" && path === "clusters/fixture-pool") {
      if (refuseMembership) return route.fulfill({ status: 409, json: { message: "Synthetic membership conflict" } })
      clusters[0] = body as ClusterUpsertRequest
      return route.fulfill({ json: { clusters } })
    }
    if (method === "DELETE" && path === "clusters/fixture-pool") {
      clusters.splice(0)
      return route.fulfill({ json: { clusters } })
    }
    return route.fulfill({ status: 418, json: { message: `Unexpected fixture request ${method} ${path}` } })
  })
  return { entryUrl, nodes, requests, observed, revision: () => revision, advance: () => ++revision, refuseMembership: (value: boolean) => { refuseMembership = value } }
}

async function openClusters(page: Page, entryUrl: string, mobile: boolean, expectWorker = true) {
  await page.goto(entryUrl)
  if (mobile) await button(page.locator("body"), "Menu").click()
  await button(page.locator("body"), "System Settings").click()
  const settings = settingsRoot(page)
  if (mobile) await settings.getByRole("combobox", { name: "System Settings", exact: true }).selectOption("clusters")
  else await button(settings, "Clusters").click()
  if (expectWorker) await expect(nodeRow(page, "Remote fixture")).toBeVisible()
  return settings
}

async function select(dialog: Locator, label: string, value: string) {
  await dialog.locator(`[data-slot="select-trigger"][aria-label="${label}"]`).click()
  await dialog.getByRole("option", { name: value, exact: true }).click()
}

test("creates a local node, preserves a remote credential with keep, and confirms deletion", async ({ page, baseURL, isMobile }) => {
  const fixture = await installFixture(page, baseURL)
  const settings = await openClusters(page, fixture.entryUrl, isMobile)
  await button(nodeSection(page), "Add node").click()
  const create = page.getByRole("dialog", { name: "Add node", exact: true })
  await create.getByLabel("Name", { exact: true }).fill("Local fixture")
  await select(create, "Deployment location", "Local")
  await expect(create.getByLabel("Host", { exact: true })).toHaveCount(0)
  await button(create, "Save").click()
  const local = nodeRow(page, "Local fixture")
  await expect(local).toBeVisible()
  expect(fixture.requests.find((request) => request.method === "POST")).toMatchObject({
    path: "nodes", body: { label: "Local fixture", placement: { type: "local" }, trust_level: "trusted", enabled: true },
  })

  const remote = nodeRow(page, "Remote fixture")
  await button(remote, "Edit node").click()
  const edit = page.getByRole("dialog", { name: "Edit node", exact: true })
  const password = edit.getByLabel("Password", { exact: true }).and(edit.locator('input[type="password"]'))
  await expect(password).toHaveValue("")
  await expect(password).toHaveAttribute("type", "password")
  await expect(edit).not.toContainText(backendSecretMarker)
  await edit.getByLabel("Port", { exact: true }).fill("65536")
  await button(edit, "Save").click()
  await expect(edit.getByRole("alert")).toContainText("Port must be between 1 and 65535")
  expect(fixture.requests.filter((request) => request.method === "PUT")).toHaveLength(0)
  await edit.getByLabel("Port", { exact: true }).fill("2222")
  await edit.getByLabel("Name", { exact: true }).fill("Remote fixture updated")
  await button(edit, "Save").click()
  await expect(edit).toBeHidden()
  await expect(nodeRow(page, "Remote fixture updated")).toBeVisible()
  const writes = () => fixture.requests.filter((request) => request.method === "PUT")
  expect(writes()[0]).toMatchObject({
    path: `nodes/${remoteId}`, body: {
      label: "Remote fixture updated", expected_revision: 4, credential_changes: { password: { action: "keep" } }, placement: { auth: { method: "password" }, host_key_fingerprint: fingerprint },
      deploy: { artifact_sha256: artifactChecksum, auto_recover: true },
    },
  })
  await button(remote, "Edit node").click()
  await select(edit, "Authentication", "Use local SSH configuration")
  await expect(password).toHaveCount(0)
  await button(edit, "Save").click()
  await expect(edit).toBeHidden()
  expect((writes()[1].body as NodeUpsertRequest).placement).toEqual({
    type: "ssh", host: "worker.example.test", port: 2222, username: "fixture",
    auth: { method: "system_ssh_config" }, host_key_fingerprint: fingerprint,
  })
  await remote.getByRole("switch", { name: "Disable node", exact: true }).press("Space")
  await expect(remote.getByRole("switch", { name: "Enable node", exact: true })).toBeVisible()
  expect(writes()[2]).toMatchObject({ body: { enabled: false, placement: { auth: { method: "system_ssh_config" } } } })

  await button(local, "Delete node").click()
  await expect(local).toContainText("Confirm deletion?")
  expect(fixture.requests.filter((request) => request.method === "DELETE")).toHaveLength(0)
  await button(local, "Cancel").click()
  await button(local, "Delete node").click()
  await button(local, "Delete").click()
  await expect(local).toHaveCount(0)
  expect(fixture.requests.filter((request) => request.method === "DELETE")).toEqual([{ method: "DELETE", path: "nodes/local-test-node" }])
  await expect(settings).not.toContainText(backendSecretMarker)
  expect(fixture.observed.pageErrors).toEqual([])
})

test("round-trips cluster membership and removes the cluster without removing its node", async ({ page, baseURL, isMobile }) => {
  const fixture = await installFixture(page, baseURL)
  await openClusters(page, fixture.entryUrl, isMobile)
  const clusters = clusterSection(page)
  await button(clusters, "Add cluster").click()
  const create = page.getByRole("dialog", { name: "Add cluster", exact: true })
  await create.getByLabel("Name", { exact: true }).fill("fixture-pool")
  await create.getByLabel("Description (optional)", { exact: true }).fill("Synthetic deployment group")
  const member = (dialog: Locator) => dialog.getByRole("button", { name: /Remote fixture/ })
  await member(create).click()
  await expect(member(create)).toHaveAttribute("aria-pressed", "true")
  await button(create, "Save").click()
  const cluster = clusters.getByRole("listitem").filter({ hasText: "fixture-pool" })
  await expect(cluster).toContainText("1 node · Remote fixture")
  await expect(nodeRow(page, "Remote fixture")).toContainText("fixture-pool")
  expect(fixture.requests.find((entry) => entry.method === "POST")).toEqual({
    method: "POST", path: "clusters", body: { expected_revision: 4, name: "fixture-pool", description: "Synthetic deployment group", node_ids: [remoteId] },
  })

  fixture.refuseMembership(true)
  await button(cluster, "Edit cluster").click()
  const edit = page.getByRole("dialog", { name: "Edit cluster", exact: true })
  await expect(edit.getByLabel("Name", { exact: true })).toBeDisabled()
  await member(edit).click()
  await button(edit, "Save").click()
  await expect(edit.getByRole("alert")).toContainText("membership changes did not take effect")
  await expect(member(edit)).toHaveAttribute("aria-pressed", "false")
  fixture.refuseMembership(false)
  await button(edit, "Save").click()
  await expect(cluster).toContainText("0 nodes")
  expect(fixture.requests.filter((entry) => entry.method === "PUT")).toEqual([
    { method: "PUT", path: "clusters/fixture-pool", body: { expected_revision: 4, name: "fixture-pool", description: "Synthetic deployment group", node_ids: [] } },
    { method: "PUT", path: "clusters/fixture-pool", body: { expected_revision: 4, name: "fixture-pool", description: "Synthetic deployment group", node_ids: [] } },
  ])

  await button(cluster, "Edit cluster").click()
  await member(edit).click()
  await button(edit, "Save").click()
  await expect(cluster).toContainText("1 node")
  await button(cluster, "Delete cluster").click()
  await expect(cluster).toContainText("Confirm deletion?")
  await button(cluster, "Delete").click()
  await expect(cluster).toHaveCount(0)
  await expect(nodeRow(page, "Remote fixture")).toBeVisible()
  expect(fixture.requests.filter((entry) => entry.method === "DELETE")).toEqual([{ method: "DELETE", path: "clusters/fixture-pool" }])
  expect(fixture.observed.pageErrors).toEqual([])
})

test("checks a new local worker using fresh revisions without replaying stale or uncertain deployments", async ({ page, baseURL, isMobile }) => {
  const fixture = await installFixture(page, baseURL)
  const settings = await openClusters(page, fixture.entryUrl, isMobile)
  await button(nodeSection(page), "Add node").click()
  const create = page.getByRole("dialog", { name: "Add node", exact: true })
  await create.getByLabel("Name", { exact: true }).fill("Local fixture")
  await select(create, "Deployment location", "Local")
  await button(create, "Save").click()
  const local = nodeRow(page, "Local fixture")
  await expect(local).toBeVisible()
  const calls: string[] = []
  const id = "local-test-node"
  await page.route(/\/nodes\/local-test-node\/(test|deploy|stop)(\?.*)?$/, (route) => {
    const url = new URL(route.request().url())
    const action = url.pathname.split("/").at(-1)
    calls.push(route.request().method() + " " + action + url.search)
    const revision = fixture.revision()
    if (url.searchParams.get("expected_revision") !== String(revision)) {
      return route.fulfill({ status: 409, json: { message: backendSecretMarker } })
    }
    if (action === "test") {
      return route.fulfill({ json: { id, revision, ok: true, preflight: "local" } })
    }
    const node = fixture.nodes.find((item) => item.id === id)!
    node.state = action === "stop" ? { status: "stopped" } : { status: "running", worker_id: "fixture" }
    fixture.advance()
    // The Host may persist the change before losing the reply.
    if (action === "deploy" && !url.searchParams.has("echo")) {
      return route.fulfill({ status: 503, json: { message: backendSecretMarker } })
    }
    return route.fulfill({ json: { id, revision: fixture.revision(), state: node.state } })
  })
  await button(local, "Test connection").click()
  await expect(settings.getByRole("status")).toContainText("No worker started")
  await button(local, "Check worker").click()
  await expect(local).toContainText("without a model")
  await button(local, "Cancel").click()
  expect(calls).toEqual(["POST test?expected_revision=4"])
  fixture.advance()
  await button(local, "Check worker").click()
  await button(local, "Start check").click()
  await expect(settings.getByRole("alert")).toContainText("Node settings changed")
  await expect(button(local, "Check worker")).toBeEnabled()
  expect(calls).toHaveLength(2)
  await button(local, "Check worker").click()
  await button(local, "Start check").click()
  await expect(settings.getByRole("status")).toContainText("Echo received")
  await expect(local).toContainText("Running")
  await expect(button(local, "Check worker")).toBeDisabled()
  await expect(button(local, "Deploy")).toBeDisabled()
  await button(local, "Stop").click()
  await expect(local).toContainText("Stopped")
  await button(local, "Deploy").click()
  await expect(settings.getByRole("alert")).toContainText("Action unconfirmed")
  await expect(local).toContainText("Running")
  await expect(settings).not.toContainText(backendSecretMarker)
  expect(calls).toEqual([
    "POST test?expected_revision=4", "POST deploy?expected_revision=4&echo=true",
    "POST deploy?expected_revision=5&echo=true", "POST stop?expected_revision=6",
    "POST deploy?expected_revision=7",
  ])
  expect(fixture.observed.pageErrors).toEqual([])
})

test("refuses unconfirmed worker replies and blocks repeat actions until inventory recovers", async ({ page, baseURL, isMobile }) => {
  const fixture = await installFixture(page, baseURL)
  fixture.nodes[0].state = { status: "stopped" }
  const settings = await openClusters(page, fixture.entryUrl, isMobile)
  const remote = nodeRow(page, "Remote fixture")
  let posts = 0
  await page.route(`**/api/v1/bamboo/settings/nodes/${remoteId}/deploy?*`, (route) => {
    posts++
    return route.fulfill({ json: { id: "another-node", revision: 5, state: { status: "running", worker_id: "wrong" } } })
  })
  await page.route("**/api/v1/bamboo/config/sections/cluster-fabric", (route) =>
    route.fulfill({ status: 409, json: { message: backendSecretMarker } }), { times: 1 })
  await button(remote, "Check worker").click()
  await button(remote, "Start check").click()
  await expect(settings).toContainText("Action unconfirmed")
  await expect(settings).not.toContainText("Echo received")
  await expect(button(settings, "Retry")).toBeVisible()
  await expect(settings).not.toContainText(backendSecretMarker)
  await expect(button(remote, "Check worker")).toBeDisabled()
  await expect(button(remote, "Deploy")).toBeDisabled()
  fixture.advance()
  fixture.nodes[0].state = { status: "deploying" }
  await button(settings, "Retry").click()
  await expect(remote).toContainText("Deploying")
  await expect(button(remote, "Check worker")).toBeDisabled()
  await expect(button(remote, "Test connection")).toBeEnabled()
  expect(posts).toBe(1)
  expect(fixture.observed.pageErrors).toEqual([])
})

test("refreshes exact lifecycle state, tails logs, and suspends health polling while a dialog is open", async ({ page, baseURL, isMobile }) => {
  const fixture = await installFixture(page, baseURL)
  const actions: string[] = []
  const logReads: string[] = []
  await page.route(new RegExp(`/bamboo/settings/nodes/${remoteId}/(test|deploy|stop)[?]`), (route) => {
    const url = new URL(route.request().url())
    const action = url.pathname.split("/").at(-1)!
    actions.push(action + url.search)
    const revision = fixture.revision()
    if (action === "test") return route.fulfill({ json: { id: remoteId, revision, ok: true, preflight: "synthetic" } })
    const node = fixture.nodes[0]
    node.state = action === "stop" ? { status: "stopped" } : { status: "running", worker_id: "fixture-remote" }
    return route.fulfill({ json: { id: remoteId, revision: fixture.advance(), state: node.state } })
  })
  await page.route(`**/api/v1/bamboo/settings/nodes/${remoteId}/logs?*`, (route) => {
    logReads.push(new URL(route.request().url()).search)
    return route.fulfill({ json: { id: remoteId, logs: `Synthetic worker log ${logReads.length}` } })
  })

  const settings = await openClusters(page, fixture.entryUrl, isMobile)
  const remote = nodeRow(page, "Remote fixture")
  await expect(button(remote, "Check worker")).toBeDisabled()
  await button(remote, "Test connection").click()
  await expect(settings.getByRole("status")).toContainText("Connection OK")
  await button(remote, "Stop").click()
  await expect(remote).toContainText("Stopped")
  await button(remote, "Deploy").click()
  await expect(settings.getByRole("status")).toContainText("Worker deployed and connected")
  await expect(remote).toContainText("Running")
  expect(actions).toEqual(["test?expected_revision=4", "stop?expected_revision=4", "deploy?expected_revision=5"])

  await button(remote, "Logs").click()
  const logs = page.getByRole("dialog", { name: "Logs — Remote fixture", exact: true })
  await expect(logs.getByText("Synthetic worker log 1", { exact: true })).toBeVisible()
  await button(logs, "Refresh").click()
  await expect(logs.getByText("Synthetic worker log 2", { exact: true })).toBeVisible()
  const readCount = fixture.requests.length
  fixture.nodes[0].state = { status: "unreachable", last_error: "Synthetic worker disconnected" }
  const visibility = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
  await visibility()
  expect(fixture.requests).toHaveLength(readCount)
  await logs.getByRole("button", { name: "Close", exact: true }).last().click()
  await expect(logs).toBeHidden()
  await visibility()
  await expect(remote).toContainText("Unreachable")
  await expect(remote).toContainText("Synthetic worker disconnected")
  await expect(button(remote, "Check worker")).toBeDisabled()
  expect(logReads).toEqual(["?lines=200", "?lines=200"])
  expect(fixture.observed.pageErrors).toEqual([])
})

test("keeps existing private-key secrets write-only and clears unsaved replacement credentials", async ({ page, baseURL, isMobile }) => {
  const fixture = await installFixture(page, baseURL)
  const placement = fixture.nodes[0].placement
  if (placement.type !== "ssh") throw new Error("Expected an SSH fixture")
  placement.auth = {
    method: "private_key", private_key_path: "/fixture/identity",
  }
  await openClusters(page, fixture.entryUrl, isMobile)
  const remote = nodeRow(page, "Remote fixture")
  await button(remote, "Edit node").click()
  const edit = page.getByRole("dialog", { name: "Edit node", exact: true })
  const key = edit.getByLabel("…or paste a private key (PEM)", { exact: true })
  const passphrase = edit.getByLabel("Private key passphrase (optional)", { exact: true })
  await expect(key).toHaveValue("")
  await expect(passphrase).toHaveValue("")
  await expect(edit.getByLabel("Private key file path (local)", { exact: true })).toHaveValue("/fixture/identity")
  await button(edit, "Save").click()
  await expect(edit).toBeHidden()
  const writes = () => fixture.requests.filter((entry) => entry.method === "PUT")
  expect((writes()[0].body as NodeUpsertRequest).credential_changes).toEqual({
    password: { action: "clear" }, private_key: { action: "clear" }, passphrase: { action: "keep" },
  })
  expect((writes()[0].body as NodeUpsertRequest).placement).toEqual({
    type: "ssh", host: "worker.example.test", port: 2222, username: "fixture",
    auth: { method: "private_key", private_key_path: "/fixture/identity" },
    host_key_fingerprint: fingerprint,
  })

  await button(remote, "Edit node").click()
  await select(edit, "Authentication", "Password")
  await button(edit, "Save").click()
  await expect(edit.getByRole("alert")).toContainText("Password is required")
  expect(writes()).toHaveLength(1)
  await edit.locator('input[type="password"]').fill("synthetic-unsaved-password")
  await button(edit, "Cancel").click()
  await expect(edit).toBeHidden()
  await button(remote, "Edit node").click()
  await expect(key).toHaveValue("")
  await expect(passphrase).toHaveValue("")
  await expect(edit).not.toContainText("synthetic-unsaved-password")
  expect(writes()).toHaveLength(1)
  expect(fixture.observed.pageErrors).toEqual([])
})

test("empty lists explain nodes and clusters beside a single add action each", async ({ page, baseURL, isMobile }) => {
  if (!isMobile) await page.setViewportSize({ width: 1000, height: 720 })
  const fixture = await installFixture(page, baseURL)
  fixture.nodes.length = 0
  const settings = await openClusters(page, fixture.entryUrl, isMobile, false)
  await expect(nodeSection(page).getByText("No nodes yet", { exact: true })).toBeVisible()
  await expect(settings.getByText(/^Register local/)).toHaveCount(1)
  await expect(settings.getByText(/SSH secrets are encrypted/)).toBeVisible()
  for (const [section, hint, action] of [
    [nodeSection(page), "A node is a machine that runs an agent worker.", "Add node"],
    [clusterSection(page), "A cluster groups nodes under one name.", "Add cluster"],
  ] as const) {
    await expect(section.getByText(hint, { exact: true })).toBeVisible()
    await expect(button(section, action)).toHaveCount(1)
    await button(section, action).click()
    const dialog = page.getByRole("dialog", { name: action, exact: true })
    await expect(dialog).toBeVisible()
    await button(dialog, "Cancel").click()
    await expect(dialog).toBeHidden()
  }
  expect(fixture.requests.every(({ method }) => method === "GET")).toBe(true)
  expect(fixture.observed.pageErrors).toEqual([])
})

test("pending and failed inventory reads do not claim the lists are empty", async ({ page, baseURL, isMobile }) => {
  const fixture = await installFixture(page, baseURL)
  let release!: () => void
  const pending = new Promise<void>((resolve) => { release = resolve })
  await page.route("**/api/v1/bamboo/config/sections/cluster-fabric", async (route) => {
    await pending
    await route.fulfill({ status: 409, json: { message: "Inventory unavailable" } })
  }, { times: 1 })
  const settings = await openClusters(page, fixture.entryUrl, isMobile, false)
  const empty = settings.getByText(/^No (nodes|clusters) yet$/)
  await expect(nodeSection(page).getByText("Loading…")).toBeVisible()
  await expect(clusterSection(page).getByText("Loading…")).toBeVisible()
  await expect(empty).toHaveCount(0)
  release()
  const error = settings.getByRole("alert")
  await expect(error).toBeVisible()
  await expect(empty).toHaveCount(0)
  await button(error, "Retry").click()
  await expect(nodeRow(page, "Remote fixture")).toBeVisible()
  await expect(clusterSection(page).getByText("No clusters yet")).toBeVisible()
  await expect(empty).toHaveCount(1)
  await expect(error).toHaveCount(0)
})

// Keep the same online node throughout. Only the owner diagnostic changes.
const lanAddress = "192.168.1.4"
const hostAddress = lanAddress + ":9132"
const endpoint = "bamboo://join/" + hostAddress
const invitation = endpoint + "#" + "a".repeat(64)
const lanFingerprint = "0123456789abcdef"
const pairingRegion = (page: Page) => settingsRoot(page).getByRole("region", { name: "Swarm pairing" })
const workspace = "Dedicated checkout on this worker (absolute path)"

async function mockPairing(page: Page, responses: Record<string, object | number>) {
  const posts: RequestEntry[] = []
  let status: object = { revision: "r0", addresses: [lanAddress] }
  let reads = 0
  await page.route("**/api/v1/bamboo/settings/pairing**", route => {
    const req = route.request()
    if (req.method() === "GET") {
      reads++
      return route.fulfill({ json: status })
    }
    const path = req.url().split("/").at(-1)!
    posts.push({ method: req.method(), path, body: req.postDataJSON() })
    const result = responses[path] ?? 418
    if (typeof result === "number") return route.fulfill({ status: result, json: { message: backendSecretMarker } })
    if (path !== "discover") status = result
    return route.fulfill({ json: result })
  })
  return { posts, reads: () => reads }
}

test("Swarm pairing supports one local worker alongside its host and protects the approval code across polls", async ({ page, baseURL, isMobile }) => {
  const fixture = await installFixture(page, baseURL)
  const host = { cluster: "my-macs", address: lanAddress, roles: ["swarm-01", "swarm-02"], members: [] }
  const invite = { link: invitation, advertised: true, fingerprint: lanFingerprint, expires_at: new Date(Date.now() + 300_000).toISOString(), pending: [] }
  const member = { label: "Mac mini", mode: "default", id: "worker-a" }
  const waiting = { cluster: host.cluster, phase: "confirm", code: "001234", mode: "default" }
  const connected = { ...waiting, phase: "connected", code: null, model: "worker-model" }
  const idle = { addresses: [lanAddress] }
  const { posts, reads } = await mockPairing(page, {
    invite: { ...idle, revision: "r1", host, invitation: invite },
    join: { ...idle, revision: "r2", host, invitation: { ...invite, pending: [member] }, worker: waiting },
    approve: { ...idle, revision: "r3", host: { ...host, members: [{ ...member, online: true }] }, worker: connected },
    revoke: { ...idle, revision: "r4", host, worker: { ...connected, phase: "error", error: "disconnected" } },
    leave: { ...idle, revision: "r5", host },
    stop: { ...idle, revision: "r6" },
  })
  await page.addInitScript(() => {
    let copied = ""
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (value: string) => { copied = value }, readText: async () => copied },
    })
  })
  await openClusters(page, fixture.entryUrl, isMobile)
  const panel = pairingRegion(page)
  await button(panel, "Invite a device").click()
  const advertise = panel.getByRole("switch", { name: /Let devices/ })
  await expect(advertise).not.toBeChecked()
  await advertise.click()
  await expect(advertise).toBeChecked()
  await button(panel, "Create 5-minute invitation").click()
  await expect(panel).toContainText(lanFingerprint)
  await expect(panel).not.toContainText(invitation)
  await button(panel, "Copy link").click()
  await expect(button(panel, "Copied")).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(invitation)
  await button(panel, "Join as a worker").click()
  await panel.getByLabel("Invitation link").fill(invitation)
  await panel.getByLabel("Worker name").fill(member.label)
  await panel.getByLabel(workspace).fill("/work/isolated")
  await button(panel, "Request to join").click()
  await expect(panel.getByText("001234", { exact: true })).toBeVisible()
  const code = panel.getByLabel("Worker verification code")
  await code.fill("001")
  await expect(button(panel, "Approve")).toBeDisabled()
  const before = reads()
  await expect.poll(reads).toBeGreaterThan(before)
  await expect(code).toHaveValue("001")
  await code.fill("001234")
  await button(panel, "Approve").click()
  await expect(panel).toContainText("1 of 1 workers online")
  await expect(panel).toContainText("worker-model")
  await expect(panel).not.toContainText("001234")
  await expect(button(panel, "Invite a device")).toBeVisible()
  await button(panel, "Revoke access").click()
  await button(panel, "Confirm · Revoke access").click()
  await expect(panel).toContainText("The worker lost its connection")
  await button(panel, "Leave cluster").click()
  await button(panel, "Confirm · Leave cluster").click()
  await button(panel, "Stop hosting").click()
  await button(panel, "Confirm · Stop hosting").click()
  await expect(panel).not.toContainText(host.cluster)
  await expect(nodeRow(page, "Remote fixture")).toBeVisible()
  expect(posts).toEqual([
    { path: "invite", method: "POST", body: { expected_revision: "r0", cluster: host.cluster, address: lanAddress, advertise: true } },
    { path: "join", method: "POST", body: { expected_revision: "r1", link: invitation, label: member.label, mode: "default", workspace: "/work/isolated" } },
    { path: "approve", method: "POST", body: { expected_revision: "r2", id: member.id, code: "001234" } },
    { path: "revoke", method: "POST", body: { expected_revision: "r3", id: member.id } },
    { path: "leave", method: "POST", body: { expected_revision: "r4" } },
    { path: "stop", method: "POST", body: { expected_revision: "r5" } },
  ])
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(invitation)
})

test("Swarm pairing requires a trusted fingerprint, explicit bypass consent and no stale replay", async ({ page, baseURL, isMobile }) => {
  const fixture = await installFixture(page, baseURL)
  const { posts, reads } = await mockPairing(page, { discover: { hosts: [{ address: hostAddress, link: endpoint }] }, join: 409 })
  await openClusters(page, fixture.entryUrl, isMobile)
  const panel = pairingRegion(page)
  await button(panel, "Join as a worker").click()
  expect(posts).toHaveLength(0)
  await button(panel, "Find nearby hosts").click()
  await button(panel, hostAddress).click()
  await panel.getByLabel("Worker name").fill("Mac mini")
  await panel.getByLabel(workspace).fill("/work/isolated")
  const join = button(panel, "Request to join")
  await expect(join).toBeDisabled()
  const fingerprint = panel.getByLabel(/16 lowercase hexadecimal/)
  await fingerprint.fill(lanFingerprint.toUpperCase())
  await expect(join).toBeDisabled()
  await fingerprint.fill(" " + lanFingerprint + " ")
  await expect(join).toBeEnabled()
  await panel.locator('[data-slot="select-trigger"][aria-label="Permission mode"]').click()
  await page.getByRole("option", { name: "Bypass approvals", exact: true }).click()
  await expect(join).toBeDisabled()
  const consent = panel.getByRole("checkbox", { name: /I trust this host/ })
  await consent.check()
  await panel.getByLabel(workspace).fill("/work/dedicated")
  await expect(consent).not.toBeChecked()
  await consent.check()
  await join.click()
  await expect(panel).toContainText("Pairing changed")
  await expect.poll(reads).toBeGreaterThan(1)
  await expect(panel).not.toContainText(backendSecretMarker)
  expect(posts).toEqual([
    { path: "discover", method: "POST", body: {} },
    { path: "join", method: "POST", body: {
      expected_revision: "r0", link: endpoint, fingerprint: lanFingerprint, label: "Mac mini",
      workspace: "/work/dedicated", mode: "bypassPermissions", allow_bypass: true,
    } },
  ])
})

test("Swarm pairing accepts absolute checkout paths on the worker's OS", async ({ page, baseURL, isMobile }) => {
  const fixture = await installFixture(page, baseURL)
  const { posts } = await mockPairing(page, { join: { revision: "r1", addresses: [lanAddress] } })
  await openClusters(page, fixture.entryUrl, isMobile)
  const panel = pairingRegion(page)
  await button(panel, "Join as a worker").click()
  await panel.getByLabel("Invitation link").fill(invitation)
  await panel.getByLabel("Worker name").fill("Win worker")
  const folder = panel.getByLabel(workspace)
  const join = button(panel, "Request to join")
  for (const relative of ["work/isolated", "C:work", "\\\\server"]) {
    await folder.fill(relative)
    await expect(join).toBeDisabled()
  }
  for (const absolute of ["C:\\work\\isolated", "D:/work/isolated", "\\\\server\\share\\work"]) {
    await folder.fill(absolute)
    await expect(join).toBeEnabled()
  }
  await join.click()
  await expect(join).toHaveCount(0)
  expect(posts[0]?.body).toMatchObject({ workspace: "\\\\server\\share\\work" })
})

test("Swarm pairing retains editors but blocks stale decisions after a failed status poll", async ({ page, baseURL, isMobile }) => {
  const fixture = await installFixture(page, baseURL)
  const host = { cluster: "shared", address: lanAddress, roles: ["swarm-01"], members: [] }
  const invite = {
    link: invitation, advertised: false, fingerprint: lanFingerprint, expires_at: new Date(Date.now() + 300_000).toISOString(),
    pending: [{ label: "Mac mini", mode: "default", id: "worker-a" }],
  }
  let response: number | string = "old"
  const decisions: unknown[] = []
  await page.route("**/api/v1/bamboo/settings/pairing**", route => {
    const request = route.request()
    if (request.method() === "POST") {
      decisions.push(request.postDataJSON())
      return route.fulfill({ json: { revision: "done", addresses: [lanAddress], host } })
    }
    if (response === 204) return route.fulfill({ status: 204 })
    if (typeof response === "number") return route.fulfill({ status: response, json: { message: backendSecretMarker } })
    return route.fulfill({ json: { revision: response, addresses: [lanAddress], host, invitation: invite } })
  })
  await openClusters(page, fixture.entryUrl, isMobile)
  const panel = pairingRegion(page)
  await button(panel, "Join as a worker").click()
  const link = panel.getByLabel("Invitation link")
  const code = panel.getByLabel("Worker verification code")
  const join = button(panel, "Request to join")
  await link.fill(invitation)
  await panel.getByLabel("Worker name").fill("Local")
  await panel.getByLabel(workspace).fill("/work/isolated")
  await code.fill("001")
  await expect(join).toBeEnabled()
  response = 503
  const retry = button(panel, "Retry")
  await expect(retry).toBeVisible({ timeout: 8_000 })
  await expect(link).toHaveValue(invitation)
  await expect(code).toHaveValue("001")
  await expect(join).toBeDisabled()
  await expect(button(panel, "Copy link")).toBeDisabled()
  await expect(panel).not.toContainText(backendSecretMarker)
  response = 204
  const empty = page.waitForResponse(r => r.url().endsWith("/settings/pairing") && r.status() === 204)
  await retry.click()
  await empty
  await expect(link).toHaveValue(invitation)
  await expect(join).toBeDisabled()
  response = "fresh"
  await retry.click()
  await expect(join).toBeEnabled()
  await expect(code).toHaveValue("001")
  await expect(panel.getByLabel(workspace)).toHaveValue("/work/isolated")
  expect(decisions).toEqual([])
  await code.fill("001234")
  await button(panel, "Approve").click()
  await expect(code).toHaveCount(0)
  expect(decisions).toEqual([{ expected_revision: "fresh", id: "worker-a", code: "001234" }])
  response = 403
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
  await expect(panel).toHaveCount(0)
})

for (const action of ["discover", "join"]) {
  test("Swarm pairing clears the snapshot when " + action + " loses owner access", async ({ page, baseURL, isMobile }) => {
    const fixture = await installFixture(page, baseURL)
    const calls: string[] = []
    let denied = false
    await page.route("**/api/v1/bamboo/settings/pairing**", route => {
      const request = route.request()
      if (request.method() === "GET" && !denied) {
        return route.fulfill({ json: { revision: "old", addresses: [lanAddress] } })
      }
      calls.push(request.url().split("/").at(-1)!)
      denied = true
      return route.fulfill({ status: request.method() === "GET" ? 503 : 403, json: { message: backendSecretMarker } })
    })
    await openClusters(page, fixture.entryUrl, isMobile)
    const panel = pairingRegion(page)
    await button(panel, "Join as a worker").click()
    if (action === "join") {
      await panel.getByLabel("Invitation link").fill(invitation)
      await panel.getByLabel("Worker name").fill("Local")
      await panel.getByLabel(workspace).fill("/work/isolated")
      await button(panel, "Request to join").click()
    } else {
      await button(panel, "Find nearby hosts").click()
    }
    await expect(panel).toHaveCount(0)
    expect(calls).toEqual([action])
    await expect(nodeRow(page, "Remote fixture")).toBeVisible()
  })
}

test("Swarm pairing suspends hidden controls and uses a fresh revision to cancel an invitation", async ({ page, baseURL, isMobile }) => {
  const fixture = await installFixture(page, baseURL)
  const host = { cluster: "shared", address: lanAddress, roles: ["swarm-01"], members: [] }
  const invite = { link: invitation, advertised: false, fingerprint: lanFingerprint, expires_at: new Date(Date.now() + 300_000).toISOString(), pending: [] }
  const resume = Promise.withResolvers<void>()
  let reads = 0
  let cancellation: unknown
  await page.route("**/api/v1/bamboo/settings/pairing**", async route => {
    const request = route.request()
    const base = { addresses: [lanAddress], host }
    if (request.method() === "GET") {
      if (++reads === 2) await resume.promise
      return route.fulfill({ json: { ...base, revision: "r" + reads, invitation: invite } })
    }
    if (request.url().endsWith("/cancel")) cancellation = request.postDataJSON()
    return route.fulfill({ json: { ...base, revision: "r3" } })
  })
  await openClusters(page, fixture.entryUrl, isMobile)
  const panel = pairingRegion(page)
  const cancel = button(panel, "Cancel invitation")
  await expect(cancel).toBeEnabled()
  await expect(panel).not.toContainText(lanFingerprint)
  await expect(panel).toContainText("LAN discovery is off")
  const setHidden = (hidden: boolean) => page.evaluate(value => {
    Object.defineProperty(document, "hidden", { configurable: true, value })
    document.dispatchEvent(new Event("visibilitychange"))
  }, hidden)
  await setHidden(true)
  await expect(cancel).toBeDisabled()
  await setHidden(false)
  await expect.poll(() => reads).toBe(2)
  await expect(cancel).toBeDisabled()
  resume.resolve()
  await cancel.click()
  await expect(cancel).toHaveCount(0)
  expect(cancellation).toEqual({ expected_revision: "r2" })
  await expect(button(panel, "Stop hosting")).toBeEnabled()
})

test("Swarm pairing stays hidden with legacy settings and leaves SSH available", async ({ page, baseURL, isMobile }) => {
  const fixture = await installFixture(page, baseURL)
  await page.route("**/api/v1/bamboo/settings/pairing", route =>
    route.fulfill({ status: 404, json: { message: backendSecretMarker } }))
  const response = page.waitForResponse(response => response.url().endsWith("/settings/pairing"))
  await openClusters(page, fixture.entryUrl, isMobile)
  await response
  await expect(pairingRegion(page)).toHaveCount(0)
  await expect(settingsRoot(page)).not.toContainText(backendSecretMarker)
  await expect(nodeRow(page, "Remote fixture")).toContainText("worker.example.test")
})

for (const [locale, settings, clusters, refreshLabel, unknown, unbound, missing, busy, assigned] of [
  ["en-US", "System Settings", "Clusters", "Refresh", "Unknown", "No roles mapped", "Missing tools", "At capacity", "Dispatched"],
  ["zh-CN", "系统设置", "集群", "刷新", "未知", "未绑定角色", "缺少工具", "容量已满", "已派发"],
  ["zh-TW", "系統設定", "叢集", "重新整理", "未知", "未綁定角色", "缺少工具", "容量已滿", "已派送"],
  ["fr-FR", "Paramètres système", "Clusters", "Actualiser", "Inconnu", "Aucun rôle associé", "Outils manquants", "Capacité atteinte", "Envoyé"],
  ["ja-JP", "システム設定", "クラスター", "更新", "不明", "ロール未設定", "不足しているツール", "空きなし", "送信済み"],
  ["hi-IN", "सिस्टम सेटिंग", "क्लस्टर", "रीफ़्रेश करें", "अज्ञात", "कोई भूमिका नहीं जुड़ी", "आवश्यक टूल उपलब्ध नहीं", "क्षमता पूरी है", "भेजा गया"],
]) {
  test("pool scheduling in " + locale, async ({ page, baseURL, isMobile }) => {
    const fixture = await installFixture(page, baseURL, locale)
    const zh = locale.startsWith("zh")
    const timestamp = "2026-05-02T12:00:00Z"
    const binding = { reviewer: "build-pool" }
    const attempt = { role: "reviewer", pool: "build-pool", observed_at: timestamp, eligible: 0, candidates: 1,
      blockers: ["missing_tools"], missing_tools: ["session_message.send"], dispatched: false }
    const success = { ...attempt, eligible: 1, blockers: [], missing_tools: [], dispatched: true, worker_label: "Runner B" }
    let response: object | undefined
    await page.route("**/api/v1/bamboo/settings/placement-decision", (route) => response
      ? route.fulfill({ json: { observed_at: timestamp, ...response } })
      : route.fulfill({ status: 403, json: { message: backendSecretMarker } }))
    await page.goto(fixture.entryUrl)
    if (isMobile) await button(page.locator("body"), zh ? "菜单" : "Menu").click()
    await button(page.locator("body"), settings).click()
    const root = settingsRoot(page)
    if (isMobile) await root.getByRole("combobox", { name: settings, exact: true }).selectOption("clusters")
    else await button(root, clusters).click()
    await expect(root.getByText("Remote fixture", { exact: true })).toBeVisible()
    const panel = root.locator('[data-slot="pool-scheduling"]')
    const refresh = () => button(root, refreshLabel).click()
    await expect(panel).toContainText(unknown)
    await expect(root).not.toContainText(backendSecretMarker)
    response = { pool_bindings: {}, last_decision: null }
    await refresh()
    await expect(panel).toContainText(unbound)
    response = { pool_bindings: binding, last_decision: attempt }
    await refresh()
    await expect(panel).toContainText(missing)
    await expect(panel).toContainText("reviewer")
    await expect(panel).toContainText("build-pool")
    await expect(panel).toContainText("session_message.send")
    await expect(panel).not.toContainText("Remote fixture")
    const delivery = panel.getByRole("definition").last()
    await expect(delivery).not.toContainText(assigned)
    expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
    response = { pool_bindings: binding, last_decision: { ...attempt, blockers: ["at_capacity"], missing_tools: [] } }
    await refresh()
    await expect(panel).toContainText(busy)
    await expect(panel).not.toContainText("session_message.send")
    response = { pool_bindings: binding, last_decision: success }
    await refresh()
    await expect(delivery).toContainText(assigned)
    await expect(delivery).toContainText("Runner B")
    response = { pool_bindings: binding, last_decision: { ...success, observed_at: "2026-05-02T10:00:00Z" } }
    await refresh()
    await expect(panel).not.toContainText("Runner B")
    await expect(panel).toContainText(unknown)
    expect(fixture.observed.pageErrors).toEqual([])
  })
}
