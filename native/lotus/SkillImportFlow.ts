import { batch, cleanup, computed, signal } from "nsh"
import { appMarkdown, suggestSkillId, validSkillId } from "../../src/services/skill/skillDocument"
import {
  chooseSkillFile, connectedApps, installSkill, previewSkill, reason, sameSelection, tooLarge, validMarkdown,
  type AppSelection, type ConnectedApp, type ImportFailure, type SkillPreview, type Tool,
} from "./SkillImportService"
import { skillTools } from "./SkillCatalog"
import type { skillManager, SkillSettingsProps } from "./SkillManager"
import { text as t } from "./preferences"

export type SkillImportProps = { manager: ReturnType<typeof skillManager>; page: SkillSettingsProps }
type Step = "source" | "app" | "edit" | "preview"
type Editor = { markdown: string; customId?: string }
type Activity = "apps" | "file" | "preview" | "install"

export function createSkillImport(props: SkillImportProps) {
  const m = props.manager, page = props.page, base = page.base, captured = m.capture()
  const step = signal<Step>("source"), activity = signal<Activity | null>(null), error = signal<ImportFailure | null>(null)
  const apps = signal<ConnectedApp[]>([]), server = signal<ConnectedApp | undefined>(undefined)
  const tools = signal<Tool[]>([]), selected = signal<Tool[]>([])
  const preview = signal<SkillPreview | null>(null), enabled = signal(false)
  const markdown = signal(""), customId = signal<string | undefined>(undefined)
  const large = computed(() => tooLarge(markdown()))
  const id = computed(() => customId() ?? (large() ? "" : suggestSkillId(markdown())))
  const busy = () => activity() !== null
  const canPreview = computed(() => !busy() && validSkillId(id()) && !large() && validMarkdown(markdown()) &&
    error() !== "skill_import_read_error" && error() !== "skill_import_too_large")
  let fileDraft: Editor = { markdown: "" }, selection: AppSelection | undefined
  let appDraft: { draft: Editor; source: AppSelection } | undefined
  let alive = true
  const active = () => alive && captured() && m.importing()
  page.onDirty?.(true)
  cleanup(() => {
    alive = false
    page.onDirty?.(false)
    page.onWriting?.(false)
  })
  function close() {
    if (activity() === "install" || !active()) return
    alive = false
    page.onDirty?.(false)
    m.importing.set(false)
  }
  function connect() {
    if (busy() || !active()) return
    close()
    page.onMcp?.()
  }
  function go(next: Step) {
    batch(() => {
      error.set(null)
      step.set(next)
      if (next !== "preview") {
        preview.set(null)
        enabled.set(false)
      }
    })
  }
  async function run(kind: Activity, operation: () => Promise<void>) {
    if (busy() || !active()) return
    activity.set(kind)
    error.set(null)
    if (kind === "install") page.onWriting?.(true)
    try {
      await operation()
    } catch (cause) {
      if (!active()) return
      const key = reason(cause, kind === "apps" || selection && kind !== "file" ? "skill_import_app_error" :
        kind === "file" ? "skill_import_read_error" : "skill_import_preview_error")
      if (key === "skill_import_denied" || key === "skill_import_uncertain" || key === "skill_install_refresh")
        return m.importFailed(key)
      if (kind === "install" || key === "skill_import_duplicate") go("edit")
      error.set(key)
    } finally {
      if (active()) {
        activity.set(null)
        if (kind === "install") page.onWriting?.(false)
      }
    }
  }
  function back() {
    if (!active() || busy()) return
    if (step() === "preview") return go("edit")
    if (step() === "edit") {
      const draft = { markdown: markdown(), customId: customId() }
      if (selection) {
        appDraft = { draft, source: selection }
        selection = undefined
        return go("app")
      }
      fileDraft = draft
    }
    go("source")
  }
  function loadApps(preferred?: string) {
    if (!active() || busy()) return
    go("app")
    apps.set([])
    server.set(undefined)
    tools.set([])
    selected.set([])
    void run("apps", async () => {
      const list = await connectedApps(base, active)
      if (!active()) return
      apps.set(list)
      const next = preferred ? list.find((item) => item.id === preferred) : list[0]
      if (!next) {
        if (preferred) error.set("skill_import_app_error")
        return
      }
      server.set(next)
      const items = await skillTools(base, next.id)
      if (active()) tools.set(items)
    })
  }
  function toggle(tool: Tool) {
    if (!active() || busy() || !tools().includes(tool)) return
    selected.update((current) => current.includes(tool) ? current.filter((item) => item !== tool) : [...current, tool])
  }
  function edit(draft: Editor, source?: AppSelection) {
    selection = source
    markdown.set(draft.markdown)
    customId.set(draft.customId)
    go("edit")
  }
  function fromFile() {
    if (active() && step() === "source") edit(fileDraft)
  }
  function fromApp() {
    const app = server()
    if (!app || !active() || busy() || !selected().length || step() !== "app") return
    const items = tools().filter((tool) => selected().includes(tool))
    const source = { app, tools: items }
    if (appDraft && sameSelection(appDraft.source, source)) return edit(appDraft.draft, source)
    const summary = t("skill_import_app_summary").replace("{{app}}", () => app.id)
    const body = t("skill_import_app_body").replace("{{command}}", () => "bamboo mcp skill " + app.id)
    edit({ markdown: appMarkdown(app.id, items, summary, body) }, source)
  }
  const pick = () => {
    if (selection || step() !== "edit") return
    void run("file", async () => {
      const value = await chooseSkillFile(active)
      if (active() && value !== undefined) edit({ markdown: value })
    })
  }
  function update(field: "markdown" | "id", value: string) {
    if (step() !== "edit" || busy() || !active()) return
    if (field === "markdown") markdown.set(value)
    else customId.set(value)
    error.set(null)
  }
  function submit() {
    if (!active() || !canPreview()) return
    const draft = { id: id(), markdown: markdown() }
    if (step() === "edit") {
      void run("preview", async () => {
        const result = await previewSkill(base, draft, active, selection)
        if (!active() || id() !== draft.id || markdown() !== draft.markdown) return
        preview.set(result)
        go("preview")
      })
      return
    }
    const target = preview()
    if (step() !== "preview" || !target || target.draft.id !== draft.id || target.draft.markdown !== draft.markdown) return
    const enable = enabled()
    void run("install", async () => {
      const result = await installSkill(base, target, enable, active)
      if (active()) m.importSucceeded(result.page, result.live)
    })
  }
  return {
    step, base, error, activity, busy, enabled, preview, markdown, id, large, canPreview, server, apps, tools, selected,
    pick, update, submit, connect, toggle, fromFile, fromApp, loadApps, back, close, sourceApp: () => selection?.app,
  }
}
