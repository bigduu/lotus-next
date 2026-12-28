import { apiClient, isApiError } from "../api"
import { serviceFactory, type BambooConfig } from "../common/ServiceFactory"
import { settingsService } from "../config/SettingsService"

type Section = Pick<BambooConfig, "skills">
const section = "tools-skills"

function parse(data: Section, legacy?: BambooConfig) {
  const skills = data?.skills
  const ids = skills?.disabled
  if (!data || typeof data !== "object" || Array.isArray(data)
      || (skills !== undefined && (!skills || typeof skills !== "object" || Array.isArray(skills)))
      || (ids !== undefined && (!Array.isArray(ids) || !ids.every(id => typeof id === "string")))) {
    throw new Error("Invalid skill settings")
  }
  return { disabled: new Set(ids?.map(id => id.trim()).filter(Boolean)), base: ids ?? null, legacy }
}

export async function readSkillSettings() {
  try {
    const response = await settingsService.getTypedSection<Section>(section)
    if (response.status !== "healthy") throw new Error("Unavailable skill settings")
    return parse(response.data)
  } catch (error) {
    // Only older hosts without the section API require a full configuration read.
    if (!isApiError(error) || (error.status !== 404 && error.status !== 405)) throw error
    const config = await apiClient.get<BambooConfig>("bamboo/config")
    return parse(config, config)
  }
}

export async function setSkillEnabled(id: string, enabled: boolean) {
  const latest = await readSkillSettings()
  if (latest.disabled.has(id) !== enabled) return latest
  if (enabled) latest.disabled.delete(id)
  else latest.disabled.add(id)
  const disabled = [...latest.disabled].sort()
  const config = latest.legacy
  if (config) {
    // Legacy writes delete the model-limit file if this field is omitted.
    await serviceFactory.setBambooConfig({
      skills: { ...config.skills, disabled },
      ...(config.model_limits === undefined ? {} : { model_limits: config.model_limits }),
    })
  } else {
    // Compare and swap this field only. A concurrent change to MCP selection is unrelated.
    await settingsService.patchTypedSection<Section>(section,
      { skills: { disabled: latest.base } }, { skills: { disabled } })
  }
  const verified = await readSkillSettings()
  if (verified.disabled.has(id) === enabled) throw new Error("Unconfirmed skill state")
  return verified
}
