import { apiClient } from "../api"
import { isApiError } from "../api/errors"
import { mcpService, ServerStatus } from "../mcp"
import { isSkillAppId } from "./types"
import { appToolChoices } from "./skillCatalog"
import { readSkill, skillImportFailure, type SkillDraft } from "./skillDocument"

export { appMarkdown, MAX_SKILL_BYTES, suggestSkillId, validSkillId, type SkillDraft } from "./skillDocument"

export async function connectedApps() {
  const servers = await mcpService.getServers()
  return servers.flatMap(({ id, name, enabled, runtime }) =>
    enabled && (runtime?.status === ServerStatus.Ready || runtime?.status === ServerStatus.Degraded)
    && isSkillAppId(id) ? [{ id, name: name || id }] : [])
}

export async function appTools(serverId: string) {
  const tools = await mcpService.getTools(serverId)
  return appToolChoices(serverId, tools)
}

export async function previewSkill({ id, markdown }: SkillDraft) {
  return readSkill(id, await apiClient.post("skills/import/preview", { id, markdown }))
}

export async function installSkill({ id, markdown }: SkillDraft, enabled: boolean) {
  return readSkill(id, await apiClient.postOnce("skills/import", { id, markdown, enabled }))
}

export function skillImportError(error: unknown, installing: boolean) {
  return skillImportFailure(isApiError(error) ? error.status : undefined, installing)
}
