import { readFile, stat } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import type { Page, WebSocketRoute } from "@playwright/test"
import { actorSnapshotFixture } from "../../src/test/fixtures/actorSnapshot.js"

const DIST_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist")
const ASSET_MANIFEST_PATH = path.join(DIST_ROOT, "asset-manifest.json")
const FIXTURE_SESSION_ID = "all-surface-session"
const FIXTURE_TIME = "2026-09-03T00:00:00.000Z"
const FIXTURE_SESSION_VERSION = 2

export interface ArtifactScenario {
  readonly name: "standalone" | "embedded" | "secure-remote"
  readonly origin: string
  readonly appPath: string
  readonly entryUrl: string
  readonly embedded: boolean
}

export interface RuntimeObservation {
  readonly scenario: ArtifactScenario["name"]
  readonly httpRequests: Array<{ method: string; url: string }>
  readonly staticUrls: string[]
  readonly apiUrls: string[]
  readonly webSocketUrls: string[]
  readonly webSocketProtocols: string[][]
  readonly clientFrames: unknown[]
  readonly bootstrapDocuments: unknown[]
  readonly webSocketTimeline: Array<{
    readonly ordinal: number
    readonly direction: "client-to-server" | "server-to-client"
    readonly frame: unknown
  }>
  readonly protocolErrors: string[]
  readonly consoleErrors: string[]
  readonly pageErrors: string[]
  readonly failedRequests: string[]
  readonly errorResponses: string[]
}

export interface ArtifactRuntimeOptions {
  /** Override only the canonical provider snapshot for failure-path acceptance. */
  readonly providerInstancesResponse?: unknown
  readonly bootstrapRequestState?: "local_bypass" | "authenticated" | "unauthenticated"
  readonly bootstrapCapabilities?: readonly string[]
  readonly onFeedSubscribed?: (socket: WebSocketRoute) => void
  readonly serverVersion?: string
  readonly sessionId?: string
  readonly sessionWorkspacePath?: string
  readonly sessionScheduleId?: string
  readonly sessionFeatures?: readonly string[]
  readonly serveStaticFromLocalServer?: boolean
}

export const standaloneScenario: ArtifactScenario = {
  name: "standalone",
  origin: "http://127.0.0.1:4173",
  appPath: "/",
  entryUrl: "http://127.0.0.1:4173/",
  embedded: false,
}

export const embeddedScenario: ArtifactScenario = {
  name: "embedded",
  origin: "http://127.0.0.1:4174",
  appPath: "/embedded/lotus-next/",
  entryUrl: "http://127.0.0.1:4174/embedded-host.html",
  embedded: true,
}

export const secureRemoteScenario: ArtifactScenario = {
  name: "secure-remote",
  origin: "https://remote.lotus.test",
  appPath: "/",
  entryUrl: "https://remote.lotus.test/",
  embedded: false,
}

const bootstrapDocument = {
  schema_version: 1,
  server: { product: "bamboo", version: "e2e-fixture" },
  api: {
    name: "bamboo.agent",
    canonical_base_path: "/api/v1",
    min_version: 1,
    max_version: 1,
  },
  realtime: {
    name: "bamboo.v2",
    path: "/v2/stream",
    min_version: 2,
    max_version: 2,
    subprotocols: [{ name: "bamboo.v2", encoding: "json" }],
  },
  capabilities: [
    "auth.ws_hello_ack.v1",
    "realtime.account_feed.v1",
    "realtime.agent_events.v1",
    "realtime.application_heartbeat.v1",
    "realtime.feed_cursor.v1",
    "realtime.feed_reset.v1",
    "realtime.stop_control.v1",
  ],
  auth: {
    policy: "open",
    request_state: "unauthenticated",
    password_enabled: false,
    device_auth_enabled: false,
    verify_path: "/api/v1/bamboo/access/verify",
    pair_path: "/v2/pair",
  },
}

const fixtureSession = {
  id: FIXTURE_SESSION_ID,
  session_version: FIXTURE_SESSION_VERSION,
  execution_compatibility: {
    session_version: FIXTURE_SESSION_VERSION,
    current_session_version: FIXTURE_SESSION_VERSION,
    status: "compatible",
    history_readable: true,
    execution_allowed: true,
    conflicts: [],
  },
  kind: "root",
  root_orchestration_only: false,
  thinking_mode: "standard",
  root_mode_transition_epoch: 0,
  root_mode_birth_token: "a".repeat(64),
  title: "All-surface acceptance",
  title_version: 1,
  pinned: false,
  parent_session_id: null,
  root_session_id: FIXTURE_SESSION_ID,
  spawn_depth: 0,
  model: "fixture-model",
  model_ref: { provider: "fixture-provider", model: "fixture-model" },
  reasoning_effort: "medium",
  created_at: FIXTURE_TIME,
  updated_at: FIXTURE_TIME,
  last_activity_at: FIXTURE_TIME,
  message_count: 0,
  has_attachments: false,
  is_running: false,
  last_run_status: "completed",
  has_pending_question: false,
  running_child_count: 0,
  placement: { kind: "local", host: "fixture" },
  permission_mode: "default",
  bypass_permissions: false,
}

const fixtureModel = {
  reference: { provider: "fixture-provider", model: "fixture-model" },
  display_name: "Fixture model",
  provider_display_name: "Fixture provider",
  capabilities: {
    supports_tools: true,
    supports_vision: false,
    supports_reasoning: true,
    supports_streaming: true,
  },
  source: "static",
}

const apiResponse = (
  method: string, pathnameWithSearch: string, session: typeof fixtureSession,
  sessionFeatures?: readonly string[],
): unknown => {
  const migrationRead = /^\/api\/v1\/sessions\/([^/]+)\/version-migration$/.exec(pathnameWithSearch)
  if (method === "GET" && migrationRead) {
    // Shared surface fixtures model current, idle sessions, including IDs
    // supplied by individual specs. Migration scenarios override this GET;
    // writes retain the strict unimplemented-route failure below.
    return {
      session_id: decodeURIComponent(migrationRead[1]),
      birth_token: fixtureSession.root_mode_birth_token,
      session_version: FIXTURE_SESSION_VERSION,
      current_session_version: FIXTURE_SESSION_VERSION,
      metadata_version: 1,
      snapshot_sha256: "b".repeat(64),
      eligible: false,
      blockers: [{ code: "already_current", message: "This Session already uses the current behavior version." }],
    }
  }
  if (method === "GET" && pathnameWithSearch === `/api/v1/actors/${session.id}/snapshot?subtree_id=${session.id}`) {
    return actorSnapshotFixture(session.id, 0)
  }
  if (method === "GET" && /^\/api\/v1\/sessions\/[^/]+\/guidance$/.test(pathnameWithSearch)) return { messages: [] }
  if (method === "GET" && /^\/api\/v1\/metrics\/sessions\/[^/]+$/.test(pathnameWithSearch)) return null
  const statusRead = /^\/api\/v1\/sessions\/([^/]+)\/orchestration$/.exec(pathnameWithSearch)
  if (method === "GET" && statusRead) {
    return { session_id: decodeURIComponent(statusRead[1]), created_at: session.created_at,
      delivery_status: "untracked", ready: [], blocked: [], next_action: "none" }
  }
  const taskRead = /^\/api\/v1\/task\/([^/]+)$/.exec(pathnameWithSearch)
  if (method === "GET" && taskRead) return { session_id: decodeURIComponent(taskRead[1]), title: null, items: [], version: 0 }
  if (method === "GET" && /^\/api\/v1\/bamboo\/workflow-catalog(?:\?.*)?$/.test(pathnameWithSearch)) {
    return { revision: 1, entries: [] }
  }
  if (method === "GET" && /^\/api\/v1\/projects(?:\?.*)?$/.test(pathnameWithSearch)) {
    // The app bootstraps the Project store on every surface (App.tsx
    // loadProjects). Serve an authoritative empty list so the projects
    // fetch succeeds without changing any other fixture-driven UI.
    return { projects: [] }
  }
  if (method === "GET" && /^\/api\/v1\/sessions(?:\?.*)?$/.test(pathnameWithSearch)) {
    const url = new URL(pathnameWithSearch, "http://fixture.invalid")
    const sessions = url.searchParams.get("kind") === "child" ? [] : [session]
    return { sessions, total: sessions.length, limit: 200, offset: 0, features: sessionFeatures }
  }
  switch (`${method} ${pathnameWithSearch}`) {
    case "GET /api/v1/execute/defaults":
      // Model the published legacy producer's defaults shape. An empty or malformed
      // response remains unknown and must not enable session-wide Stop.
      return { model: null, system_prompt: "", base_system_prompt: "", default_session_permission_mode: "default" }
    case "GET /api/v1/bootstrap":
      return bootstrapDocument
    case "GET /api/v1/bamboo/setup/status":
      return {
        is_complete: true,
        has_proxy_config: false,
        has_proxy_env: false,
        message: "",
      }
    case "GET /api/v1/bamboo/permission/default-session-mode":
      return {
        mode: "default",
        revision: 1,
        loaded_at: FIXTURE_TIME,
      }
    case "GET /api/v1/bamboo/settings/provider-instances":
      return {
        default_provider_instance_id: "fixture-provider",
        instances: [
          {
            id: "fixture-provider",
            type: "openai",
            label: "Fixture provider",
            enabled: true,
            config: { model: "fixture-model" },
          },
        ],
        defaults: {
          chat: { provider: "fixture-provider", model: "fixture-model" },
        },
        features: { provider_model_ref: true },
      }
    case `GET /api/v1/sessions/${session.id}`:
      return { session }
    case "GET /api/v1/runs/active":
      return { sessions: [] }
    case `GET /api/v1/history/${session.id}`:
      return { session_id: session.id, messages: [] }
    case `GET /api/v1/respond/${session.id}/pending`:
      return { has_pending_question: false }
    case "GET /api/v1/health":
      return { status: "ok" }
    case "GET /api/v1/tickets/scope":
      // Ordinary surface fixtures model the default-off backend. Ticket
      // negotiation must succeed without inventing a Supervisor scope.
      return { available: false, mutation_enabled: false, dispatch_enabled: false }
    case "GET /api/v1/bamboo/config/sections/tools-skills":
      return {
        status: "healthy",
        revision: 1,
        loaded_at: FIXTURE_TIME,
        data: { skills: { skill_over_mcp: { enabled: false, servers: [] } } },
      }
    case "GET /api/v1/bamboo/config":
      return { proxy_auth_mode: "auto" }
    case "GET /api/v1/bamboo/tailscale":
      return { state: "not_installed", enabled: false, tailnet: null, url: null, action_url: null }
    case "GET /api/v1/bamboo/tools":
      return { tools: [] }
    case "GET /api/v1/bamboo/access/status":
      return {
        password_enabled: false,
        local_bypass: true,
        requires_password: false,
      }
    case "POST /api/v1/bamboo/config/validate":
      return { valid: true, errors: {} }
    case "POST /api/v1/bamboo/config":
      return {
        proxy_auth_mode: "auto",
        context_management: {
          strategy: "retrieval_window",
          retrieval_window: {
            history_tool_required: true,
            fallback_strategy: "none",
          },
        },
      }
    case "GET /api/v1/metrics/summary":
      return {
        total_sessions: 1,
        total_tokens: {
          prompt_tokens: 0,
          completion_tokens: 0,
          total_tokens: 0,
        },
        total_tool_calls: 0,
        active_sessions: 0,
        completed_sessions: 1,
        error_sessions: 0,
        total_tokens_saved: 0,
      }
    case "POST /api/v1/bamboo/provider-catalog/fetch-models":
      return { fetched: [{ provider: "fixture-provider", models: [fixtureModel] }] }
    case "GET /api/v1/bamboo/provider-catalog":
      return { providers: [], models: [fixtureModel] }
    case "GET /api/v1/prompt-presets":
      return { prompts: [] }
    case "GET /api/v1/skills":
      return { skills: [], total: 0 }
    default:
      return undefined
  }
}

// A dynamic entry can be a thin wrapper around a statically shared chunk.
export const artifactFilesForModule = async (source: string): Promise<string[]> => {
  const ownership = JSON.parse(await readFile(path.join(DIST_ROOT, "bundle-ownership.json"), "utf8")) as {
    chunks: Record<string, { modules: string[] }>
  }
  const files = Object.entries(ownership.chunks)
    .filter(([, chunk]) => chunk.modules.includes(source))
    .map(([file]) => file)
  if (!files.length) throw new Error(`No production chunk owns ${source}`)
  return files
}

export const artifactFileForSource = async (source: string): Promise<string> => {
  const manifest = JSON.parse(await readFile(ASSET_MANIFEST_PATH, "utf8")) as Record<
    string,
    { file?: unknown; src?: unknown }
  >
  const entry = Object.values(manifest).find(({ src }) => src === source)
  if (!entry || typeof entry.file !== "string") {
    throw new Error(`Production asset manifest has no file for ${source}`)
  }
  return entry.file
}

const embeddedHost = (appPath: string): string => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Embedded Lotus Next fixture host</title>
    <style>
      html, body, iframe { width: 100%; height: 100%; margin: 0; border: 0; }
      body { overflow: hidden; }
    </style>
  </head>
  <body>
    <iframe title="Lotus Next embedded surface" src="${appPath}"></iframe>
  </body>
</html>`

const resolveArtifactPath = async (
  pathname: string,
  appPath: string,
): Promise<string | null> => {
  if (!pathname.startsWith(appPath)) return null
  const relativeUrlPath = pathname.slice(appPath.length) || "index.html"
  let decodedPath: string
  try {
    decodedPath = decodeURIComponent(relativeUrlPath)
  } catch {
    return null
  }

  const candidate = path.resolve(DIST_ROOT, decodedPath)
  const relativeFilePath = path.relative(DIST_ROOT, candidate)
  if (relativeFilePath.startsWith("..") || path.isAbsolute(relativeFilePath)) return null

  try {
    return (await stat(candidate)).isFile() ? candidate : null
  } catch {
    return null
  }
}

const parseClientFrame = (message: string | Buffer): unknown => {
  if (typeof message !== "string") {
    return { binary: true, byteLength: message.byteLength }
  }
  try {
    return JSON.parse(message) as unknown
  } catch {
    return { malformed: message }
  }
}

const isExactHello = (frame: unknown): boolean =>
  typeof frame === "object" &&
  frame !== null &&
  !Array.isArray(frame) &&
  Object.keys(frame).length === 1 &&
  "type" in frame &&
  frame.type === "hello"

const isFrameType = (frame: unknown, type: string): boolean =>
  typeof frame === "object" &&
  frame !== null &&
  !Array.isArray(frame) &&
  "type" in frame &&
  frame.type === type

export const installArtifactRuntime = async (
  page: Page,
  scenario: ArtifactScenario,
  historyMessages: readonly unknown[] = [],
  options: ArtifactRuntimeOptions = {},
): Promise<RuntimeObservation> => {
  const sessionId = options.sessionId ?? FIXTURE_SESSION_ID
  const session = { ...fixtureSession, id: sessionId, root_session_id: sessionId,
    workspace_path: options.sessionWorkspacePath, created_by_schedule_id: options.sessionScheduleId }
  const observation: RuntimeObservation = {
    scenario: scenario.name,
    httpRequests: [],
    staticUrls: [],
    apiUrls: [],
    webSocketUrls: [],
    webSocketProtocols: [],
    clientFrames: [],
    bootstrapDocuments: [],
    webSocketTimeline: [],
    protocolErrors: [],
    consoleErrors: [],
    pageErrors: [],
    failedRequests: [],
    errorResponses: [],
  }

  page.on("console", (message) => {
    if (message.type() === "error") observation.consoleErrors.push(message.text())
  })
  page.on("pageerror", (error) => observation.pageErrors.push(error.message))
  page.on("requestfailed", (request) => {
    observation.failedRequests.push(
      `${request.method()} ${request.url()} ${request.failure()?.errorText ?? "unknown failure"}`,
    )
  })
  page.on("response", (response) => {
    if (response.status() >= 400) {
      observation.errorResponses.push(`${response.status()} ${response.url()}`)
    }
  })

  await page.routeWebSocket(/.*/, (webSocket) => {
    observation.webSocketUrls.push(webSocket.url())
    observation.webSocketProtocols.push(webSocket.protocols())
    let welcomeSent = false
    webSocket.onMessage((message) => {
      const frame = parseClientFrame(message)
      observation.clientFrames.push(frame)
      observation.webSocketTimeline.push({
        ordinal: observation.webSocketTimeline.length + 1,
        direction: "client-to-server",
        frame,
      })

      if (isFrameType(frame, "subscribe")) {
        if (!welcomeSent) observation.protocolErrors.push("client sent subscribe before exact welcome")
        else if ((frame as { ch?: unknown }).ch === "feed") options.onFeedSubscribed?.(webSocket)
      }

      if (isExactHello(frame) && !welcomeSent) {
        const welcome = { type: "welcome" }
        welcomeSent = true
        observation.webSocketTimeline.push({
          ordinal: observation.webSocketTimeline.length + 1,
          direction: "server-to-client",
          frame: welcome,
        })
        webSocket.send(JSON.stringify(welcome))
      } else if (isFrameType(frame, "ping") && welcomeSent) {
        const pong = { type: "pong" }
        observation.webSocketTimeline.push({
          ordinal: observation.webSocketTimeline.length + 1,
          direction: "server-to-client",
          frame: pong,
        })
        webSocket.send(JSON.stringify(pong))
      }
    })
  })

  // WebKit can also route blob URLs. Keep browser-owned resources out of the HTTP fixture.
  await page.route(/^https?:\/\//, async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    observation.httpRequests.push({ method: request.method(), url: url.href })

    if (url.origin !== scenario.origin) {
      await route.fulfill({
        status: 502,
        json: { error: `Unexpected fixture origin: ${url.origin}` },
      })
      return
    }

    if (url.pathname.startsWith("/api/v1/")) {
      observation.apiUrls.push(url.href)
      if (
        request.method() === "PATCH" &&
        `${url.pathname}${url.search}` === `/api/v1/sessions/${sessionId}`
      ) {
        await route.fulfill({ status: 200, json: {} })
        return
      }
      if (
        request.method() === "POST" &&
        url.pathname === "/api/v1/bamboo/provider-catalog/fetch-models"
      ) {
        const body = request.postDataJSON() as unknown
        if (
          typeof body !== "object" ||
          body === null ||
          Array.isArray(body) ||
          Object.keys(body).length > 0
        ) {
          await route.fulfill({
            status: 400,
            json: { error: "Provider catalog fixture expects an empty JSON object" },
          })
          return
        }
      }
      const response =
        request.method() === "GET" &&
        url.pathname === "/api/v1/bamboo/settings/provider-instances" &&
        options.providerInstancesResponse !== undefined
          ? options.providerInstancesResponse
          : request.method() === "GET" && url.pathname === "/api/v1/bootstrap"
            ? (() => {
                const requestState = options.bootstrapRequestState
                  ?? (scenario.name === "secure-remote" ? "unauthenticated" : "local_bypass")
                return {
                  ...bootstrapDocument,
                  server: { ...bootstrapDocument.server, version: options.serverVersion ?? bootstrapDocument.server.version },
                  capabilities: [...bootstrapDocument.capabilities, "auth.password_cookie.v1", ...(options.bootstrapCapabilities ?? [])],
                  auth: {
                    ...bootstrapDocument.auth,
                    request_state: requestState,
                    policy: requestState === "authenticated" ? "credential_required" : "open",
                    password_enabled: requestState === "authenticated",
                  },
                }
              })()
            : request.method() === "GET" && url.pathname === `/api/v1/history/${sessionId}`
            ? { session_id: sessionId, messages: historyMessages }
            : apiResponse(request.method(), `${url.pathname}${url.search}`, session, options.sessionFeatures)
      if (response === undefined) {
        await route.fulfill({
          status: 501,
          json: { error: `Unimplemented fixture route: ${request.method()} ${url.pathname}` },
        })
        return
      }
      if (request.method() === "GET" && url.pathname === "/api/v1/bootstrap") {
        observation.bootstrapDocuments.push(response)
      }
      await route.fulfill({
        status: 200,
        json: response,
        ...(request.method() === "GET" && url.pathname === `/api/v1/sessions/${sessionId}`
          ? { headers: { ETag: '"1"' } }
          : {}),
      })
      return
    }

    if (scenario.embedded && url.pathname === "/embedded-host.html") {
      await route.fulfill({
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: embeddedHost(scenario.appPath),
      })
      return
    }

    if (options.serveStaticFromLocalServer) {
      observation.staticUrls.push(url.href)
      await route.fallback()
      return
    }

    const artifactPath = await resolveArtifactPath(url.pathname, scenario.appPath)
    if (artifactPath) {
      observation.staticUrls.push(url.href)
      await route.fulfill({ status: 200, path: artifactPath })
      return
    }

    await route.fulfill({
      status: 404,
      json: { error: `Artifact path not found: ${url.pathname}` },
    })
  })

  return observation
}
