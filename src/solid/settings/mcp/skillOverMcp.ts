import { createSignal, onSettled } from "solid-js"
import { settingsService, type TypedSectionEnvelope } from "@services/config/SettingsService"
import { observeSettings } from "@services/config/settingsChanges"

type Mode = { enabled: boolean; servers: string[] }
type Section = { skills?: { skill_over_mcp?: Mode } }
const section = "tools-skills"

function readMode(response: TypedSectionEnvelope<Section>) {
  const mode = response.data?.skills?.skill_over_mcp
  // An older Host may preserve arbitrary Skill fields without implementing them.
  if (mode == null) return null
  if (response.status !== "healthy" || typeof mode.enabled !== "boolean" ||
    !Array.isArray(mode.servers) || !mode.servers.every((id) => typeof id === "string")) {
    throw new Error("Invalid Skill over MCP settings")
  }
  return mode
}

export function createSkillOverMcp() {
  const [mode, setMode] = createSignal<Mode | null>(null)
  const [busy, setBusy] = createSignal(false)
  const [failed, setFailed] = createSignal(false)
  let generation = 0
  let mounted = true
  let pending = false

  const refresh = async () => {
    if (busy()) { pending = true; return }
    const token = ++generation
    try {
      const current = readMode(await settingsService.getTypedSection<Section>(section))
      if (!mounted || token !== generation) return
      setMode(current)
      setFailed(false)
    } catch {
      if (mounted && token === generation) setFailed(true)
    }
  }

  onSettled(() => {
    void refresh()
    const stop = observeSettings((event) => {
      if (!event.section || event.section === section) void refresh()
    })
    return () => { mounted = false; stop() }
  })

  const update = async (checked: boolean, id?: string) => {
    const previous = mode()
    if (!previous || busy() || failed() || (id !== undefined && !previous.enabled)) return
    ++generation
    setBusy(true)
    const servers = new Set(previous.servers)
    if (id !== undefined) {
      if (checked) servers.add(id)
      else servers.delete(id)
    }
    const field = (value: Mode) => ({ skills: { skill_over_mcp: id === undefined
      ? { enabled: value.enabled } : { servers: value.servers } } })
    try {
      const response = await settingsService.patchTypedSection<Section>(section,
        field(previous), field({ enabled: checked, servers: [...servers].sort() }))
      if (!mounted) return
      const current = readMode(response)
      if (!current || (id === undefined ? current.enabled : current.servers.includes(id)) !== checked) {
        throw new Error("Unconfirmed Skill over MCP settings")
      }
      setMode(current)
    } catch {
      if (mounted) setFailed(true)
    } finally {
      setBusy(false)
      if (mounted && pending && !failed()) { pending = false; void refresh() }
    }
  }
  return { mode, busy, failed, refresh, update }
}
