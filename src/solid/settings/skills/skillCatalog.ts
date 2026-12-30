import { createMemo, createSignal, onSettled } from "solid-js"
import { observeSettings } from "@services/config/settingsChanges"
import { skillService } from "@services/skill/SkillService"
import { readSkillSettings, setSkillEnabled } from "@services/skill/skillSettings"
import type { ManagedSkill } from "@services/skill/types"
import { appStore } from "@shared/store/appStore/state"
import { bambooConfigStore } from "@shared/store/bambooConfigState"

export const statusKeys = {
  all: "skill_any_state", enabled: "skill_state_enabled", disabled: "skill_state_disabled", view_only: "skill_view_only",
} as const
export const sourceKeys = {
  all: "skill_any_source", builtin: "workflow_picker_source_builtin", user: "workflow_picker_source_user",
  project: "workflow_picker_source_project", workspace: "workflow_picker_source_workspace",
  plugin: "workflow_picker_source_plugin", unknown: "skill_other_source",
} as const

export type SourceFilter = keyof typeof sourceKeys | `app:${string}`
type Installation = { id: string; enabled: boolean }
type ToggleResult = { skill: ManagedSkill; enabled: boolean; success: boolean }

export function createSkillCatalog(clearDraft: (id: string) => void) {
  const [skills, setSkills] = createSignal<ManagedSkill[]>([])
  const [disabled, setDisabled] = createSignal(new Set<string>())
  const [query, writeQuery] = createSignal("")
  const [source, writeSource] = createSignal<SourceFilter>("all")
  const [status, writeStatus] = createSignal<keyof typeof statusKeys>("all")
  const [selectedId, setSelectedId] = createSignal("")
  const [retainedDetail, setRetainedDetail] = createSignal<string>()
  const [loading, setLoading] = createSignal(true)
  const [saving, setSaving] = createSignal(false)
  const [loadError, setLoadError] = createSignal<"failed_to_load_skills_25d4f16d" | "skill_install_refresh">()
  const [installed, setInstalled] = createSignal<string>()
  const [result, setResult] = createSignal<ToggleResult>()
  let mounted = true
  let reading: Promise<boolean> | undefined
  let writingId: string | undefined
  let pending = false

  const state = (skill: ManagedSkill) => skill.availability === "view_only" ? "view_only"
    : disabled().has(skill.id) ? "disabled" : "enabled"
  const filtered = createMemo(() => {
    const term = query().trim().toLowerCase()
    return skills().filter(skill => (source() === "all" || source() === skill.source || (skill.appId && source() === `app:${skill.appId}`))
      && (status() === "all" || status() === state(skill))
      && (!term || [skill.id, skill.name, skill.description, skill.license, skill.compatibility, skill.appId,
        ...(skill.tool_refs ?? [])].join(" ").toLowerCase().includes(term)))
  })
  // A confirmed state change must not silently replace the open action surface.
  // If the user reopens the Skill being saved, keep it visible even when it
  // leaves the list. Choosing a different Skill or editing filters releases it.
  const current = createMemo(() => skills().find(skill => skill.id === retainedDetail())
    ?? filtered().find(skill => skill.id === selectedId()) ?? filtered()[0])
  const outsideFilter = createMemo(() => !!current() && !filtered().some(skill => skill.id === current()!.id))
  const select = (id: string) => { setRetainedDetail(id === writingId ? id : undefined); setSelectedId(id) }
  const setQuery = (value: string) => { setRetainedDetail(undefined); writeQuery(value) }
  const setSource = (value: SourceFilter) => { setRetainedDetail(undefined); writeSource(value) }
  const setStatus = (value: keyof typeof statusKeys) => { setRetainedDetail(undefined); writeStatus(value) }
  const reset = () => { setQuery(""); setSource("all"); setStatus("all") }
  const sync = (settings: Awaited<ReturnType<typeof readSkillSettings>>) => {
    setDisabled(settings.disabled)
    // Keep consumers of the legacy config cache in sync without replacing other sections.
    const cached = bambooConfigStore.getState().config
    if (settings.legacy) bambooConfigStore.setState({ config: settings.legacy, lastLoadedAt: Date.now(), error: null })
    else if (cached) bambooConfigStore.setState({
      config: { ...cached, skills: { ...cached.skills, disabled: [...settings.disabled] } },
    })
    for (const id of settings.disabled) clearDraft(id)
  }
  const flush = () => {
    if (mounted && pending) { pending = false; void load() }
  }
  const load = async (installation?: Installation): Promise<boolean> => {
    // A host config event may arrive before the import publishes its files. Only
    // a new snapshot after the install response can confirm the requested entry.
    if (installation && reading) {
      await reading
      if (!mounted) return false
      return load(installation)
    }
    if (reading || writingId !== undefined) { pending = true; return false }
    reading = read(installation)
    try {
      return await reading
    } finally {
      reading = undefined
      if (mounted) setLoading(false)
      flush()
    }
  }
  const read = async (installation?: Installation): Promise<boolean> => {
    setLoading(true)
    setLoadError(undefined)
    try {
      const [items, settings] = await Promise.all([skillService.listManagedSkills(), readSkillSettings()])
      if (!mounted) return false
      sync(settings)
      setSkills(items)
      if (installation) {
        const item = items.find(skill => skill.id === installation.id)
        if (!item || item.availability === "view_only" || settings.disabled.has(item.id) === installation.enabled) {
          throw new Error("Unconfirmed installation")
        }
        reset()
        select(item.id)
        setInstalled(item.name)
      }
      return true
    } catch {
      if (mounted) setLoadError(installation ? "skill_install_refresh" : "failed_to_load_skills_25d4f16d")
      return false
    }
  }

  const toggle = async (skill: ManagedSkill, enabled: boolean) => {
    if (writingId !== undefined || reading || loadError() || skill.availability === "view_only") return
    if (current()?.id === skill.id) setRetainedDetail(skill.id)
    writingId = skill.id
    setSaving(true)
    setResult(undefined)
    setInstalled(undefined)
    try {
      const verified = await setSkillEnabled(skill.id, enabled)
      sync(verified)
      void appStore.getState().loadSkills()
      if (mounted) setResult({ skill, enabled, success: true })
    } catch {
      if (mounted) setResult({ skill, enabled, success: false })
    } finally {
      writingId = undefined
      if (mounted) setSaving(false)
      flush()
    }
  }

  onSettled(() => {
    void load()
    const stop = observeSettings(event => {
      if (!event.section || event.section === "tools-skills") void load()
    })
    return () => { mounted = false; stop() }
  })

  return {
    skills, filtered, current, outsideFilter, select, state, source, setSource, status, setStatus, query, setQuery, reset,
    loading, saving, loadError, load, toggle, result, installed,
    dismiss: () => { setResult(undefined); setInstalled(undefined) },
  }
}
