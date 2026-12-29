import { createMemo, createSignal, For, Match, onSettled, Show, Switch } from "solid-js"
import { ChevronRight, FileText, FolderOpen, LayoutGrid } from "@lucide/solid"
import {
  appMarkdown, appTools, connectedApps, installSkill, MAX_SKILL_BYTES, previewSkill,
  skillImportError, suggestSkillId, validSkillId,
} from "@services/skill/skillImport"
import type { SkillDefinition } from "@services/skill/types"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { Input } from "../../ui/input"
import { ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogDescription, ResponsiveDialogTitle } from "../../ui/responsive-dialog"
import { Textarea } from "../../ui/textarea"

type Step = "source" | "app" | "edit" | "preview"
type Editor = { markdown: string; customId?: string }
type Failure = ReturnType<typeof skillImportError> | "skill_import_read_error" | "skill_import_app_error"

export function SkillImportDialog(props: {
  onClose: () => void
  onInstalled: (id: string, enabled: boolean) => void
  onMcp: () => void
}) {
  const text = createUiText()
  const [step, setStep] = createSignal<Step>("source")
  const [apps, setApps] = createSignal<Awaited<ReturnType<typeof connectedApps>>>([])
  const [server, setServer] = createSignal("")
  const [tools, setTools] = createSignal<Awaited<ReturnType<typeof appTools>>>([])
  const [aliases, setAliases] = createSignal<string[]>([])
  const [markdown, setMarkdown] = createSignal("")
  const [customId, setCustomId] = createSignal<string>()
  const id = createMemo(() => customId() ?? suggestSkillId(markdown()))
  const tooLarge = createMemo(() => new TextEncoder().encode(markdown()).length > MAX_SKILL_BYTES)
  const [preview, setPreview] = createSignal<SkillDefinition>()
  const [enabled, setEnabled] = createSignal(false)
  const [error, setError] = createSignal<Failure>()
  const [loading, setLoading] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  let fileDraft: Editor = { markdown: "" }
  let appDraft: (Editor & { selection: string }) | undefined
  let generation = 0
  let submitting = false
  let fileInput: HTMLInputElement | undefined
  onSettled(() => () => { ++generation })

  const go = (next: Step) => {
    ++generation
    setLoading(false)
    setError(undefined)
    setEnabled(false)
    setStep(next)
  }
  const selection = () => JSON.stringify([server(), ...aliases().toSorted()])
  const openDraft = (draft: Editor) => {
    setMarkdown(draft.markdown)
    setCustomId(draft.customId)
    go("edit")
  }
  const openAppDraft = () => {
    if (appDraft?.selection === selection()) return openDraft(appDraft)
    const selected = tools().filter(tool => aliases().includes(tool.alias))
    const summary = text("skill_import_app_summary", { app: server() })
    const body = text("skill_import_app_body", { command: `bamboo mcp skill ${server()}` })
    openDraft({ markdown: appMarkdown(server(), selected, summary, body) })
  }
  const back = () => {
    if (step() === "preview") return go("edit")
    if (step() === "edit") {
      const draft = { markdown: markdown(), customId: customId() }
      if (server()) {
        appDraft = { ...draft, selection: selection() }
        return go("app")
      }
      fileDraft = draft
    }
    go("source")
  }
  const loadApp = async (id?: string) => {
    go("app")
    const current = generation
    setLoading(true)
    setAliases([])
    setTools([])
    setServer(id ?? "")
    try {
      if (!id) {
        setApps([])
        const available = await connectedApps()
        if (current !== generation) return
        setApps(available)
        id = available[0]?.id
        if (!id) return
        setServer(id)
      }
      const result = await appTools(id)
      if (current === generation) setTools(result)
    } catch {
      if (current === generation) setError("skill_import_app_error")
    } finally {
      if (current === generation) setLoading(false)
    }
  }
  const edit = (value: string) => {
    ++generation
    setLoading(false)
    setError(undefined)
    setMarkdown(value)
  }
  const selectFile = async (file?: File) => {
    if (!file) return
    const current = ++generation
    setError(undefined)
    setLoading(true)
    try {
      if (file.size > MAX_SKILL_BYTES) return setError("skill_import_too_large")
      if (!/\.md$/i.test(file.name)) return setError("skill_import_read_error")
      const value = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer())
      if (current !== generation) return
      if (!value.trim() || value.includes("\0")) return setError("skill_import_read_error")
      edit(value)
    } catch {
      if (current === generation) setError("skill_import_read_error")
    } finally {
      if (current === generation) setLoading(false)
    }
  }

  const canPreview = () => !loading() && !tooLarge() && validSkillId(id()) && markdown().trim().length > 0
    && error() !== "skill_import_read_error" && error() !== "skill_import_too_large"
  const submit = async () => {
    if (submitting || !canPreview()) return
    submitting = true
    const current = generation
    const installing = step() === "preview"
    const draft = { id: id(), markdown: markdown() }
    const enable = enabled()
    setBusy(true)
    setError(undefined)
    try {
      const skill = installing ? await installSkill(draft, enable) : await previewSkill(draft)
      if (current !== generation) return
      if (installing) props.onInstalled(skill.id, enable)
      else {
        setPreview(skill)
        go("preview")
      }
    } catch (failure) {
      if (current === generation) {
        const reason = skillImportError(failure, installing)
        if (reason === "skill_import_duplicate") go("edit")
        setError(reason)
      }
    } finally {
      submitting = false
      setBusy(false)
    }
  }

  const options = [
    { icon: LayoutGrid, title: "skill_import_app", hint: "skill_import_app_hint", open: () => void loadApp() },
    { icon: FileText, title: "skill_import_file", hint: "skill_import_file_hint", open: () => {
      setServer("")
      openDraft(fileDraft)
    } },
  ] as const
  const example = () => ["---", "name: meeting-notes", `description: ${text("skill_import_example_summary")}`,
    "---", text("skill_import_example_body")].join("\n")
  const close = () => {
    if (submitting) return
    ++generation
    props.onClose()
  }

  return <ResponsiveDialog open onOpenChange={(open) => { if (!open) close() }}>
    <ResponsiveDialogContent class="sm:max-w-lg" dismissable={!busy()}>
      <div class="px-5 pt-5 pr-12">
        <ResponsiveDialogTitle>{text(step() === "source" ? "skill_import_title" :
          step() === "app" ? "skill_import_app" : step() === "edit" ? "skill_import_file" : "import_preview_7f1a08e3")}</ResponsiveDialogTitle>
        <ResponsiveDialogDescription class={step() === "source" ? "sr-only" : "mt-2 text-xs leading-relaxed"}>
          {text(step() === "app" ? "skill_import_app_hint" : "skill_import_scope")}
        </ResponsiveDialogDescription>
      </div>
      <div class="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-sm">
        <Switch>
          <Match when={step() === "source"}>
            <div class="divide-y rounded-xl border">
              <For each={options}>{(option) => <button type="button" aria-label={text(option.title)}
                class="flex w-full items-center gap-3 p-4 text-left transition-colors first:rounded-t-xl last:rounded-b-xl hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring"
                onClick={option.open}>
                <span class="grid size-10 shrink-0 place-items-center rounded-xl bg-muted"><option.icon class="size-5" aria-hidden="true" /></span>
                <span class="min-w-0 flex-1">
                  <span class="block font-medium">{text(option.title)}</span>
                  <span class="mt-1 block text-xs leading-relaxed text-muted-foreground">{text(option.hint)}</span>
                </span>
                <ChevronRight class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              </button>}</For>
            </div>
          </Match>
          <Match when={step() === "app"}>
            <Show when={apps().length}>
              <label class="block space-y-1.5">
                <span>{text("skill_import_connected")}</span>
                <select class="h-9 w-full rounded-md border border-input bg-background px-2" value={server()}
                  onChange={(event) => void loadApp(event.currentTarget.value)}>
                  <For each={apps()}>{(app) => <option value={app.id}>{app.name === app.id ? app.id : `${app.name} (${app.id})`}</option>}</For>
                </select>
              </label>
            </Show>
            <Show when={!loading() && !error()}>
              <Show when={tools().length} fallback={<p class="text-muted-foreground">
                {text(apps().length ? "skill_import_no_tools" : "skill_import_no_apps")}
              </p>}>
                <fieldset>
                  <legend class="mb-2">{text("mcp_tools")}</legend>
                  <div class="max-h-60 divide-y overflow-y-auto rounded-lg border">
                    <For each={tools()}>{(tool) => <label class="flex cursor-pointer items-center gap-2 px-3 py-2 hover:bg-muted/50">
                      <input type="checkbox" checked={aliases().includes(tool.alias)} onChange={(event) =>
                        setAliases(event.currentTarget.checked ? [...aliases(), tool.alias] : aliases().filter((item) => item !== tool.alias))} />
                      <code dir="auto" class="break-all text-xs" title={tool.alias}>{tool.label}</code>
                    </label>}</For>
                  </div>
                </fieldset>
              </Show>
            </Show>
            <Button variant="link" size="sm" class="px-0" onClick={props.onMcp}>{text("skill_import_connect")}</Button>
          </Match>
          <Match when={step() === "edit"}>
            <label class="block space-y-1.5">
              <span>{text("skill_import_id")}</span>
              <Input value={id()} aria-label={text("skill_import_id")} disabled={busy()} placeholder="my-skill" autocapitalize="off" spellcheck={false}
                aria-invalid={!!id() && !validSkillId(id()) ? "true" : "false"} onInput={(event) => { setCustomId(event.currentTarget.value); setError(undefined) }} />
              <span class="block text-xs text-muted-foreground">{text("skill_import_id_hint")}</span>
            </label>
            <div class="space-y-2">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span>{text("skill_import_content")}</span>
                <input type="file" hidden accept=".md,text/markdown" ref={(element) => { fileInput = element }}
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0]
                    event.currentTarget.value = ""
                    void selectFile(file)
                  }} />
                <Button variant="outline" size="sm" disabled={busy()} onClick={() => fileInput?.click()}>
                  <FolderOpen aria-hidden="true" />{text("skill_import_choose")}
                </Button>
              </div>
              <Textarea class="min-h-44 resize-y border border-input bg-background font-mono text-xs leading-relaxed focus-visible:ring-1 focus-visible:ring-ring"
                aria-label={text("skill_import_content")} autocomplete="off" autocapitalize="off" spellcheck={false}
                placeholder={example()} value={markdown()} disabled={busy()} onInput={(event) => edit(event.currentTarget.value)} />
            </div>
            <Show when={tooLarge() && !error()}><p role="alert" class="text-xs text-destructive">{text("skill_import_too_large")}</p></Show>
          </Match>
          <Match when={step() === "preview" && preview()}>
            {(skill) => <>
              <div class="space-y-1 [overflow-wrap:anywhere]">
                <h3 class="font-semibold">{skill().name}</h3>
                <Show when={skill().name !== skill().id}>
                  <code class="text-xs text-muted-foreground">{skill().id}</code>
                </Show>
                <p>{skill().description}</p>
              </div>
              <div class="flex flex-wrap items-center gap-1.5 text-xs">
                <span class="text-muted-foreground">{text("skill_import_tools")}</span>
                <For each={skill().tool_refs} fallback={<span>{text("none_484d5561")}</span>}>
                  {tool => <code title={tool} class="break-all rounded bg-muted px-1.5 py-1">
                    {server() ? tools().find(item => item.alias === tool)?.label ?? tool : tool}
                  </code>}
                </For>
              </div>
              <pre class="max-h-60 overflow-y-auto rounded-lg border bg-muted/40 p-3 text-xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{skill().prompt}</pre>
              <label class="flex cursor-pointer items-center gap-2">
                <input type="checkbox" checked={enabled()} disabled={busy()} onChange={(event) => setEnabled(event.currentTarget.checked)} />
                {text("skill_import_enable")}
              </label>
            </>}
          </Match>
        </Switch>
        <Show when={loading()}><p role="status" class="text-xs text-muted-foreground">{text("loading_4927a53b")}</p></Show>
        <Show when={error()}>{(reason) => <p role="alert" class="text-xs text-destructive">{text(reason())}</p>}</Show>
      </div>
      <div class="flex flex-wrap items-center justify-end gap-2 px-5 pb-4">
        <Show when={step() !== "source"}>
          <Button size="sm" variant="ghost" class="mr-auto" disabled={busy()} onClick={back}>{text("objectives_back")}</Button>
        </Show>
        <Button size="sm" variant="secondary" disabled={busy()} onClick={close}>{text("cancel_2cd0f3be")}</Button>
        <Show when={step() === "app"}>
          <Show when={error()} fallback={<Button size="sm" disabled={!aliases().length} onClick={openAppDraft}>
            {text("first_conversation_next")}
          </Button>}>
            <Button size="sm" onClick={() => void loadApp()}>{text("retry_b8784c8d")}</Button>
          </Show>
        </Show>
        <Show when={step() === "edit" || step() === "preview"}>
          <Button size="sm" disabled={busy() || !canPreview() || error() === "skill_import_uncertain"} onClick={() => void submit()}>
            {text(busy() ? "loading_4927a53b" : step() === "preview" ? "add_7a8a11ea" : "preview_13d61fea")}
          </Button>
        </Show>
      </div>
    </ResponsiveDialogContent>
  </ResponsiveDialog>
}
