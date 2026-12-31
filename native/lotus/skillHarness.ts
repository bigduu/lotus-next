import { open, type App, type OpenOptions } from "nsh/test"

export const origin = "http://127.0.0.1:19351"
export const api = origin + "/api/v1/"
export const managed = api + "skills?include_disabled=true&include_management=true&refresh=true"
export const callable = api + "skills?refresh=true"
export const section = api + "bamboo/config/sections/tools-skills"
export const bootstrap = { body: {
  schema_version: 1, api: { canonical_base_path: "/api/v1" }, server: { product: "bamboo" },
  auth: { policy: "open", password_enabled: false, device_auth_enabled: false, request_state: "local_bypass" },
} }
export const first = {
  id: "writer", name: "Writer", description: "Write letters", prompt: "Only letters",
  tool_refs: ["mcp__mail__read"], metadata: { lotus_mcp_server: "mail" }, license: "MIT", compatibility: "desktop",
}
export const second = { id: "editor", name: "Writer", description: "Edit prose", prompt: "Check spelling", tool_refs: [] }
export const inventory = {
  skills: [first, second],
  management: {
    entries: [
      {
        id: first.id, name: first.name, description: first.description, source: "user", availability: "ready",
        quality: { score_version: 1, state: "rated", score: 81, suggestions: [{ message: "Add context", location: "Line 1" }] },
      },
      { id: second.id, name: second.name, description: second.description, source: "project", availability: "retained" },
      { id: "external", name: "Read only", description: "Not callable", source: "plugin", availability: "view_only" },
    ],
  },
}
export const typed = (disabled?: string[]) => ({ body: {
  status: "healthy", data: { skills: { disabled, other: "not-for-write" }, mcp: { tools: ["hidden"] } },
} })
export type Routes = Exclude<NonNullable<OpenOptions["network"]>, string>
export const writeRequests = (app: App) => app.requests().filter((item) => item.method !== "GET")
export function network(extra: Routes = {}): Routes {
  return {
    [api + "bootstrap"]: bootstrap,
    [api + "mcp/servers"]: { body: { servers: [] } },
    [api + "mcp/servers/mail/tools"]: { body: { tools: [
      { alias: "mcp__mail__read", original_name: "wrong server", server_id: "foreign" },
      { alias: "mcp__mail__read", original_name: "Read mail", server_id: "mail" },
    ] } },
    [managed]: { body: inventory },
    [callable]: { body: { skills: [first, second] } },
    [section]: typed(),
    ...extra,
  }
}
export async function openSkills(extra: Routes = {}, width = 1200, locale = "en-US") {
  const app = await open("./CatalogFixture.tsx", {
    width, height: width < 800 ? 620 : 820, platform: "macos", network: network(extra),
    storage: { "lotus.preferences.v1": JSON.stringify({ locale }) },
  })
  await app.press("id:tab-skills")
  return app
}
