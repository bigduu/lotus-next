import { createSignal, onCleanup, onSettled } from "solid-js"
import { backendSupports } from "@/lib/backendFeatures"
import { apiClient, getErrorMessage, isApiError } from "@services/api"
import { serviceFactory, type BambooConfig } from "@services/common/ServiceFactory"
import { settingsService } from "@services/config/SettingsService"
import { observeSettings } from "@services/config/settingsChanges"
import { createUiText } from "../../shell/uiText"
import { sectionEdit } from "./sectionEdits"

export type { ContextManagementStrategy, SystemBambooConfig, WorkExecutionSettings, WorkFeatureFlags } from "@shared/types/systemConfig"
import type { SystemBambooConfig } from "@shared/types/systemConfig"

export type SaveSystemSection = (patch: BambooConfig & Pick<SystemBambooConfig, "memory" | "model_limits">, base?: SystemBambooConfig) => Promise<SystemBambooConfig>

export function createSystemConfig(owner: () => boolean) {
  const text = createUiText()
  const [config, setConfig] = createSignal<SystemBambooConfig | null>(null)
  const [loading, setLoading] = createSignal(false)
  const [loadError, setLoadError] = createSignal<string | null>(null)
  const [conflict, setConflict] = createSignal(false)
  const [invalid, setInvalid] = createSignal<string[]>([])
  let active = true
  let request: AbortController | undefined
  let writeTail: Promise<unknown> = Promise.resolve()
  let timer: ReturnType<typeof setTimeout> | undefined

  const read = (signal?: AbortSignal) =>
    apiClient.get<SystemBambooConfig>(backendSupports("context_state_first")
      ? "bamboo/config?effective_context_strategy=true" : "bamboo/config", { signal, cache: "no-store" })

  const reload = async (discard = false) => {
    if (!active || !owner()) return
    request?.abort()
    const controller = new AbortController()
    request = controller
    if (discard) { setConfig(null); setConflict(false) }
    setLoading(!config())
    setLoadError(null)
    try {
      const snapshot = await read(controller.signal)
      if (!controller.signal.aborted) setConfig(snapshot)
    } catch (error) {
      if (!controller.signal.aborted) setLoadError(getErrorMessage(error))
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }
  onSettled(() => { void reload() })
  const unsubscribe = observeSettings(({ type, section }) => {
    if (!active || !owner()) return
    if (section) setInvalid((current) => type === "config.invalid"
      ? [...new Set([...current, section])] : current.filter((item) => item !== section))
    if (type === "config.invalid") return
    clearTimeout(timer)
    timer = setTimeout(() => { void writeTail.then(() => reload()) }, 80)
  })
  onCleanup(() => { active = false; request?.abort(); clearTimeout(timer); unsubscribe() })

  const saveSection: SaveSystemSection = (patch, base = config() ?? undefined) => {
    const save = writeTail.then(async () => {
      if (!active || !owner() || !base || loading()) throw new Error(text("configuration_validation_failed_ed3442af"))
      request?.abort()
      const edit = sectionEdit(base, patch)
      let saved: SystemBambooConfig
      if (edit) {
        try {
          await settingsService.patchTypedSection(edit.section, edit.base, edit.changes)
        } catch (error) {
          if (!isApiError(error) || error.status !== 409) throw error
          if (active) setConflict(true)
          throw new Error(text("settings_field_conflict"))
        }
        saved = await read()
      } else {
        // Features and access settings have dedicated credential semantics.
        const validation = await serviceFactory.validateBambooConfigPatch(patch)
        if (!validation.valid) throw new Error(Object.values(validation.errors ?? {}).flat().find(Boolean)?.message
          || text("configuration_validation_failed_ed3442af"))
        if (!active || !owner()) throw new Error(text("configuration_validation_failed_ed3442af"))
        saved = await serviceFactory.setBambooConfig(patch)
      }
      if (active && owner()) setConfig(saved)
      return saved
    })
    writeTail = save.catch(() => {})
    return save
  }

  return { config, loading, loadError, reload, saveSection, conflict, invalid }
}
