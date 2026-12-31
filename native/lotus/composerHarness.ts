import { open, type App, type OpenOptions } from "nsh/test"
import { managedOrigin } from "./Transport"

export const origin = "http://127.0.0.1:19371"
export const api = origin + "/api/v1/"
export const root = {
  id: "one",
  kind: "root",
  title: "First session",
  created_at: "2026-12-01T12:00:00Z",
  activity: "idle",
  is_running: false,
  thinking_mode: "standard",
  root_orchestration_only: false,
  root_mode_birth_token: "37".repeat(32),
  root_mode_transition_epoch: 7,
  root_tool_authority_revision: 16,
  permission_mode: "default",
  has_pending_question: false,
  execution_compatibility: { execution_allowed: true },
  model: "alpha",
  provider: "local",
}
const second = { ...root, id: "two", title: "Second session", root_mode_birth_token: "45".repeat(32) }
export const supervisor = "bamboo-default-supervisor"
export function supervisorRoutes(ultra: boolean, scope: object): Routes {
  const session = {
    ...root, id: supervisor, title: "Supervisor", root_orchestration_only: ultra, thinking_mode: ultra ? "ultra" : "standard",
  }
  return {
    [api + "sessions?kind=root&limit=60&offset=0"]: { body: { sessions: [session], total: 1 } },
    [api + "sessions/" + supervisor]: { headers: { etag: '"1"' }, body: { session } },
    [api + "history/" + supervisor]: { body: { session_id: supervisor, messages: [] } },
    [api + "tickets/scope"]: { body: scope },
  }
}
export type Routes = Exclude<NonNullable<OpenOptions["network"]>, string>
export const bootstrap = { body: {
  schema_version: 1,
  api: { canonical_base_path: "/api/v1" },
  server: { product: "bamboo" },
  auth: { policy: "open", password_enabled: false, device_auth_enabled: false, request_state: "local_bypass" },
} }

export function composerApp(
  session = "",
  routes: Routes = {},
  storage: Record<string, string> = {},
  entry = "./ComposerFixture.tsx",
  profile?: string,
  rebind = false,
  clock?: OpenOptions["clock"],
) {
  const base = profile ? managedOrigin : origin
  const network: Routes = {
    [api + "sessions?kind=root&limit=60&offset=0"]: { body: { sessions: [root, second], total: 2 } },
    [api + "execute/defaults"]: { body: { provider: "local", model: "alpha" } },
    [origin + "/v1/bamboo/provider-catalog"]: { body: { providers: [], models: [] } },
    [api + "bootstrap"]: bootstrap,
    [api + "sessions/one"]: { headers: { etag: '"1"' }, body: { session: root } },
    [api + "sessions/two"]: { headers: { etag: '"1"' }, body: { session: second } },
    [api + "history/one"]: { body: { session_id: "one", messages: [] } },
    [api + "history/two"]: { body: { session_id: "two", messages: [] } },
    ["POST " + api + "chat"]: (request) => {
      const body = JSON.parse(request.body!)
      return { body: { session_id: body.session_id || "one", status: "accepted", message_id: body.message_id, ingress_seq: 1 } }
    },
    ...routes,
  }
  return open(entry, {
    platform: "macos",
    clock,
    width: 1120,
    height: 812,
    storage: {
      "lotus.backend": base,
      "lotus.preferences.v1": JSON.stringify({ completion: true }),
      ...storage,
      ["lotus.session." + base]: session,
    },
    host: { params: { profile: profile || "", rebind: rebind ? "yes" : "" } },
    network: Object.fromEntries(Object.entries(network).map(([url, route]) => [url.replace(origin, base), route])),
  })
}

export const knownImageRoute = {
  [api + "bamboo/settings/provider-instances"]: {
    body: {
      defaults: { chat: { provider: "local", model: "alpha" } },
      instances: [{
        id: "local", type: "openai", label: "Local", enabled: true,
        config: { runtime_models: ["alpha"] },
      }],
    },
  },
}

export const contextRoutes = {
  [api + "skills?refresh=true"]: {
    body: { skills: [{ id: "local", name: "Local", prompt: "Skill instructions" }] },
  },
  [api + "prompt-presets"]: {
    body: { prompts: [{ id: "p", name: "Preset", content: "Private context", is_default: false }] },
  },
}

// A popup can expose its options before the native scroll area has room for them.
// Select once, after the requested provider row is visible and ready to receive a press.
export async function chooseImportedModel(app: App, option: string) {
  const picker = "id:model-effort-picker"
  await app.waitUntil(() => app.enabled(picker))
  await app.press(picker)
  await app.waitFor(option)
  await app.waitUntil(() => {
    const row = app.layout(option)
    const list = app.layout("id:model-list")
    return !!row && !!list && !row.hidden && row.width > 0 && row.height > 0
      && row.y >= list.y - 1 && row.y + row.height <= list.y + list.height + 1 && app.enabled(option)
  })
  await app.press(option)
}

export async function chooseContext(app: App, kind: "prompt" | "skill") {
  await app.press("id:environment")
  await app.press("id:environment-context")
  await app.waitFor("id:pick-skills-local")
  if (kind === "prompt") {
    await app.press("id:context-prompts")
    await app.waitFor("id:pick-prompts-p")
    await app.press("id:pick-prompts-p")
  } else await app.press("id:pick-skills-local")
  await app.press("id:confirm")
  await app.waitFor(kind === "prompt" ? "id:remove-prompt" : "id:remove-skill-local")
}
