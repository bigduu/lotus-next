import { type Glyph } from "../lotus-kit"
import type { SettingsTab } from "../../src/solid/shell/settingsSections"
import { settingsSearchTerms } from "../../src/shared/i18n/settingsSearch"
import { ADVANCED_ONLY_SETTINGS_TABS } from "../../src/shared/store/experienceTabs"
import { text, type LabelKey } from "./preferences"
import { catalog, type CatalogKey } from "./locales/catalog"
import { request } from "./BambooSession"

const sections: Record<SettingsTab, [LabelKey | "MCP", Glyph]> = {
  general: ["general_835b700e", "tune"],
  notifications: ["notifications_4b6ded8a", "bell"],
  providers: ["provider_9e218722", "cpu"],
  "model-limits": ["model_limits_05ff605e", "gauge"],
  retry: ["retry_settings_1a7c4e91", "refresh"],
  mcp: ["MCP", "plug"],
  plugins: ["plugins_e806fbbe", "blocks"],
  skills: ["skills_99aea2f9", "book"],
  prompts: ["prompts_4b47dbae", "page"],
  schedules: ["scheduled_tasks_3c39e9bd", "calendar"],
  jiandu: ["jiandu_memory_6567932c", "database"],
  permissions: ["permission_978cbca6", "shield"],
  masking: ["keyword_masking_62e701d9", "shield"],
  env: ["environment_variables_ae27b474", "globe"],
  clusters: ["clusters_5318ca46", "network"],
  system: ["system_5b50d7c4", "monitor"],
  "config-share": ["share_title", "share"],
  metrics: ["metrics_b87e67c7", "chart"],
}
export const groups: { id: LabelKey; tabs: SettingsTab[] }[] = [
  { id: "settings_group_appearance", tabs: ["general", "notifications"] },
  { id: "settings_group_connections", tabs: ["providers", "model-limits", "retry"] },
  { id: "settings_group_capabilities", tabs: ["mcp", "plugins", "skills", "prompts", "schedules"] },
  { id: "settings_group_tasks", tabs: ["jiandu"] },
  { id: "settings_group_safety", tabs: ["permissions", "masking"] },
  { id: "settings_group_runtime", tabs: ["env", "clusters", "system"] },
  { id: "settings_group_data", tabs: ["config-share", "metrics"] },
]
export function title(tab: SettingsTab) {
  const key = sections[tab][0]
  return key === "MCP" ? key : text(key)
}
// Avoid offering web-only operations in the native section descriptions.
const nativeHints: Partial<Record<SettingsTab, CatalogKey>> = {
  plugins: "pluginsHint",
  jiandu: "memoryHint",
  notifications: "notificationsHint",
  schedules: "schedulesHint",
  system: "systemHint",
  clusters: "clustersHint",
  "config-share": "shareHint",
}
export const hintFor = (tab: SettingsTab) => {
  const native = nativeHints[tab]
  return native ? catalog(native) : text(`settings_hint_${tab}`)
}
export const glyph = (tab: SettingsTab) => sections[tab][1]
const normalize = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, "")
export function filterGroups(query: string, advanced: boolean, owner = false) {
  const q = normalize(query)
  return groups
    .map(({ id, tabs }) => ({
      id,
      tabs: tabs.filter((tab) => {
        if (!q) return advanced || (owner && tab === "masking") || !ADVANCED_ONLY_SETTINGS_TABS.has(tab)
        const words = [title(tab), text(id), ...settingsSearchTerms[tab]]
        if (tab === "general") words.push(text("chat_draft_completion"), text("experience_mode_94057abe"))
        if (tab === "system") words.push(...settingsSearchTerms.advancedSystem, "后端连接", "服务地址", "Bamboo")
        return words.some((s) => normalize(s).includes(q))
      }),
    }))
    .filter((g) => g.tabs.length)
}

// Server controls are only mounted after an owner admission for this origin.
// An open endpoint, a model catalog or a loopback address alone does not imply ownership.
export async function checkOwner(base: string, observe?: (caps: string[]) => void, version?: (value: string) => void) {
  const data = await (await request(base + "/api/v1/bootstrap")).json()
  const auth = data?.auth
  if (Array.isArray(data?.capabilities)) observe?.(data.capabilities.filter((v: unknown) => typeof v === "string"))
  if (typeof auth?.password_enabled !== "boolean" || typeof auth.device_auth_enabled !== "boolean") return false
  const hasAuth = auth.password_enabled || auth.device_auth_enabled
  const admitted = Boolean(
    data?.schema_version === 1 &&
    data?.server?.product === "bamboo" &&
    data?.api?.canonical_base_path === "/api/v1" &&
    ((!hasAuth && auth.policy === "open" && auth.request_state === "local_bypass") ||
      (hasAuth &&
        auth.policy === "credential_required" &&
        (auth.request_state === "authenticated" || auth.request_state === "local_bypass"))),
  )
  if (admitted && typeof data.server.version === "string") version?.(data.server.version)
  return admitted
}

// Create a guard per operation. Both reads and receipts must still belong to
// the same visible service and owner when they reach the UI.
export function ownerGuard(base: string, current: () => boolean) {
  let serviceVersion: string | undefined
  return async () => {
    if (!current()) return false
    let version = ""
    const allowed = await checkOwner(base, undefined, value => { version = value })
    serviceVersion ??= version
    return current() && allowed && version === serviceVersion
  }
}
