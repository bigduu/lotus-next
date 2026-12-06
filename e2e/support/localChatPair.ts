import { spawn, type ChildProcess } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { once } from "node:events"
import { createReadStream } from "node:fs"
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createServer, type AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { createBambooConfig } from "./realBambooRuntime.ts"

async function freePort() {
  const server = createServer()
  const listening = once(server, "listening")
  server.listen(0, "127.0.0.1")
  await listening
  const { port } = server.address() as AddressInfo
  const closed = once(server, "close")
  server.close()
  await closed
  return port
}

function stopped(child: ChildProcess) {
  return child.exitCode !== null || child.signalCode !== null
}

async function ready(child: ChildProcess, description: string, check: () => Promise<boolean>) {
  const deadline = Date.now() + 45_000
  while (Date.now() < deadline && !stopped(child)) {
    if (await check().catch(() => false)) return
    await delay(100)
  }
  throw new Error(`Local chat pair could not start ${description} (exit ${child.exitCode ?? child.signalCode ?? "timeout"}).`)
}

async function stop(child: ChildProcess) {
  if (stopped(child)) return
  const closed = once(child, "close")
  child.kill("SIGTERM")
  if (!await Promise.race([closed.then(() => true), delay(3_000, false, { ref: false })])) {
    child.kill("SIGKILL")
    await closed
  }
}

export default async function setup() {
  const binary = process.env.LOTUS_REAL_CHAT_BINARY
  const revision = process.env.LOTUS_REAL_BAMBOO_REVISION ?? ""
  if (!/^[0-9a-f]{40}$/i.test(revision)) throw new Error("Set LOTUS_REAL_BAMBOO_REVISION to the paired development source commit.")
  process.env.LOTUS_REAL_CHAT_LOCAL_PAIR = "1"
  if (!binary) {
    // A caller-owned fixture supplies the same markers, observation file and
    // seeded session as the native fixture. Never reconfigure this server.
    const url = new URL(process.env.LOTUS_REAL_BAMBOO_BASE_URL ?? "")
    if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) throw new Error("Supply the URL of a loopback development fixture.")
    const response = await fetch(new URL("/healthz", url), { signal: AbortSignal.timeout(5_000) })
    if (!response.ok) throw new Error(`The supplied development fixture returned HTTP ${response.status}.`)
    return
  }

  const executable = path.resolve(binary)
  const staticDir = path.resolve("dist")
  await Promise.all([access(executable), access(path.join(staticDir, "index.html"))])
  const hash = createHash("sha256")
  for await (const bytes of createReadStream(executable)) hash.update(bytes)
  process.env.LOTUS_REAL_CHAT_BINARY_SHA256 = hash.digest("hex")
  const directory = await mkdtemp(path.join(tmpdir(), "lotus-chat-pair-"))
  const children: ChildProcess[] = []
  const cleanup = async () => {
    await Promise.all(children.map(stop))
    await rm(directory, { recursive: true, force: true })
  }
  try {
    const providerPort = await freePort()
    const key = `test-${randomUUID()}`
    const userMarker = `lotus-real-user-${randomUUID()}`
    const assistantMarker = `lotus-real-assistant-${randomUUID()}`
    const observations = path.join(directory, "provider-observations.json")
    const env = { ...process.env,
      BAMBOO_DATA_DIR: directory,
      LOTUS_REAL_PROVIDER_PORT: String(providerPort),
      LOTUS_REAL_PROVIDER_API_KEY: key,
      LOTUS_REAL_PROVIDER_USER_MARKER: userMarker,
      LOTUS_REAL_PROVIDER_ASSISTANT_MARKER: assistantMarker,
      LOTUS_REAL_PROVIDER_SMOKE_MARKER: `smoke-${randomUUID()}`,
      LOTUS_REAL_PROVIDER_OBSERVATIONS_PATH: observations,
    }
    const launch = async (file: string, args: string[]) => {
      const child = spawn(file, args, { env, stdio: ["ignore", "ignore", "inherit"] })
      await once(child, "spawn")
      children.push(child)
      return child
    }
    const providerScript = path.resolve("e2e/support/realBambooProvider.py")
    const provider = await launch("python3", [providerScript])
    await ready(provider, "provider", async () => JSON.parse(await readFile(observations, "utf8")).requestCount === 0)
    const smoke = await launch("python3", [providerScript, "--smoke"])
    const [status] = await once(smoke, "close")
    if (status !== 0) throw new Error("The local deterministic provider failed its wire checks.")
    const port = await freePort()
    const baseUrl = `http://127.0.0.1:${port}`
    await writeFile(path.join(directory, "config.json"), JSON.stringify(createBambooConfig(key, false, providerPort)), { mode: 0o600 })
    const host = await launch(executable, ["serve", "--bind", "127.0.0.1", "--port", String(port), "--data-dir", directory, "--static-dir", staticDir])
    await ready(host, "Bamboo", async () => (await fetch(`${baseUrl}/healthz`, { signal: AbortSignal.timeout(1_000) })).ok)
    const response = await fetch(`${baseUrl}/api/v1/sessions`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Real Bamboo E2E", title_generated: true, model: "gpt-4o-mini",
        model_ref: { provider: "e2e-openai", model: "gpt-4o-mini" } }),
    })
    if (!response.ok) throw new Error(`Local session setup returned HTTP ${response.status}.`)
    const { session } = await response.json()
    if (!session?.id) throw new Error("Local session setup returned no session identity.")
    Object.assign(process.env, {
      LOTUS_REAL_BAMBOO_BASE_URL: baseUrl, LOTUS_REAL_BAMBOO_SESSION_ID: session.id,
      LOTUS_REAL_PROVIDER_OBSERVATIONS_PATH: observations, LOTUS_REAL_USER_MARKER: userMarker,
      LOTUS_REAL_ASSISTANT_MARKER: assistantMarker,
    })
    return cleanup
  } catch (error) {
    await cleanup()
    throw error
  }
}
