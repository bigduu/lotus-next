import { createEffect, createMemo, createSignal, createUniqueId, For, Show } from "solid-js"
import { AlertCircle, Check, ChevronDown, FolderGit2, GitBranch, LoaderCircle, RefreshCw } from "@lucide/solid"
import { createUiText } from "../shell/uiText"
import { getErrorMessage } from "@services/api/errors"
import { worktreeService, type ProjectWorktrees } from "@services/workspace/WorktreeService"
import { createWorktreeSelection, worktreeSource, type NewChatWorktreeControlProps } from "@services/workspace/newChatWorktreeTypes"
import { Button } from "../ui/button"
import { Input } from "../ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover"
import { SearchablePicker } from "../ui/searchable-picker"
import { DialogLayerMount } from "../ui/layer-scope"
import { composerControlClassName } from "@/lib/composer/composerStyles"
import { cn } from "@/lib/utils"
import { environmentPathName } from "../chat/environment/environmentSources"
import { repositoryPickerOption } from "./pickerOptions"
import { effectiveWorktreeRoot, WorktreeDefaultRoot, WorktreeDestination } from "./WorktreeDestination"
import { WorktreeRootField } from "./WorktreeRootField"

const normalizePath = (path: string | null | undefined) => path?.replace(/\/+$/, "") || "/"
const folderName = (path: string) => path.split("/").filter(Boolean).at(-1) || path

type Inventory = {
  context: string
  loading: boolean
  data?: ProjectWorktrees
  error?: string
}

/** A draft-only selector. Creating and binding a worktree belongs to first-send preparation. */
export function NewChatWorktreeControl(props: NewChatWorktreeControlProps & {
  inline?: boolean
  rootRevision?: number
  showWorkspaceName?: boolean
  missingRoot?: boolean
  focusRoot?: boolean
  onRootFocused?: () => void
}) {
  const uiText = createUiText()
  const id = createUniqueId()
  const [open, setOpen] = createSignal(false)
  const [layer, setLayer] = createSignal<HTMLDivElement>()
  const [revision, setRevision] = createSignal(0)
  const [inventory, setInventory] = createSignal<Inventory | null>(null)
  const context = createMemo(() => JSON.stringify([props.projectId, props.workspacePath ?? null, props.rootRevision]))
  const current = () => inventory()?.context === context() ? inventory() : null
  const loading = () => Boolean(props.projectId && (!current() || current()?.loading))
  const repositories = createMemo(() => current()?.data?.repositories.filter((repo) => !repo.error) ?? [])
  const repositoryOptions = createMemo(() => repositories().map((repo) => repositoryPickerOption(repo.path)))
  const selectedSource = () => repositories().find((repo) => repo.path === props.value?.repository)
  const defaultSource = () => {
    const match = worktreeSource(current()?.data?.repositories ?? [], props.workspacePath)
    if (match) return match.error ? undefined : match
    if (!props.automatic) return repositories().find(repo => normalizePath(repo.path) === normalizePath(props.workspacePath))
  }
  const source = () => props.value ? selectedSource() : defaultSource()
  const sourceDiffers = () => Boolean(props.workspacePath && source() && normalizePath(source()?.path) !== normalizePath(props.workspacePath))
  const locked = () => props.disabled || Boolean(props.preparedPath)
  const newWorktree = () => props.automatic || Boolean(props.value)
  const validName = () => !props.value || /^[A-Za-z0-9_-]{1,80}$/.test(props.value.name)
  const defaultRoot = createMemo(() => effectiveWorktreeRoot(current()?.data))

  const request = createMemo(
    () => ({ open: props.inline || open(), projectId: props.projectId, context: context(), revision: revision() }),
    { equals: (a, b) => a.open === b.open && a.context === b.context && a.revision === b.revision },
  )
  createEffect(
    request,
    ({ open, projectId, context }) => {
      if (!open || !projectId) return
      let cancelled = false
      setInventory({ context, loading: true })
      void worktreeService.list(projectId, { sourcesOnly: true }).then((data) => {
        if (data.project_id !== projectId) throw new Error(uiText("chat_worktree_context_changed"))
        if (!cancelled) setInventory({ context, loading: false, data })
      }).catch((failure) => {
        if (!cancelled) setInventory({ context, loading: false, error: getErrorMessage(failure) })
      })
      return () => { cancelled = true }
    },
  )

  createEffect(() => props.focusRoot, (requested) => {
    if (!requested) return
    if (!props.inline) { setOpen(true); return }
    queueMicrotask(() => {
      if (!props.focusRoot) return
      document.getElementById(`${id}-root`)?.focus()
      props.onRootFocused?.()
    })
  })

  const workspaceLabel = () => props.preparedPath ? uiText("chat_worktree_ready") : newWorktree() ? uiText("chat_worktree_new")
    : props.showWorkspaceName && props.workspacePath ? environmentPathName(props.workspacePath) : uiText("chat_worktree_current")

  const configure = () => {
    if (locked() || loading() || !props.projectId || !repositories().length || props.value) return
    props.onChange(createWorktreeSelection(defaultSource()?.path ?? "", defaultRoot()?.path ?? ""))
  }
  const repository = () => props.value?.repository ?? defaultSource()?.path ?? ""
  const edit = (change: { repository?: string; root?: string }) => {
    if (locked()) return
    const selection = props.value ?? createWorktreeSelection(repository(), defaultRoot()?.path ?? "")
    props.onChange({ ...selection, ...change })
  }

  const modeClass = (active: boolean) => cn(
    "flex min-h-8 min-w-0 items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium [@media(pointer:coarse)]:min-h-10 disabled:opacity-50",
    active ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
  )
  const modes = () => (
    <div class="inline-grid max-w-full grid-cols-2 gap-1 rounded-xl bg-muted/70 p-1" role="group" aria-label={uiText("chat_worktree_mode")}>
      <button type="button" title={props.workspacePath ?? undefined} aria-pressed={newWorktree() ? "false" : "true"} disabled={locked()} onClick={() => { if (!locked() && newWorktree()) props.onChange(null) }}
        class={modeClass(!newWorktree())}>
        <FolderGit2 class="size-3.5 shrink-0" />{uiText("chat_worktree_current")}
      </button>
      <button type="button" aria-pressed={newWorktree() ? "true" : "false"} disabled={locked() || loading() || !props.projectId || !repositories().length} onClick={() => { if (!newWorktree()) configure() }}
        class={modeClass(newWorktree())}>
        <Show when={loading()} fallback={<GitBranch class="size-3.5 shrink-0" />}>
          <LoaderCircle class="size-3.5 shrink-0 animate-spin" aria-label={uiText("chat_worktree_loading")} />
        </Show>
        {uiText("chat_worktree_new")}
      </button>
    </div>
  )
  const details = () => <>
    {props.automatic && !props.value && <p class="text-xs text-muted-foreground">{uiText("chat_worktree_project_default")}</p>}
    {!props.inline && !newWorktree() && <div class="space-y-1 text-xs">
      <p class="font-medium">{uiText("chat_worktree_selected_workspace")}</p>
      <p class="break-all text-muted-foreground">{props.workspacePath || uiText("chat_worktree_default_workspace")}</p>
    </div>}
    {!props.projectId ? <p role="status" class="text-xs text-muted-foreground">{uiText("chat_worktree_no_project")}</p> : <>
      {loading() && <p role="status" class="flex items-center gap-2 text-xs text-muted-foreground"><LoaderCircle class="size-3.5 animate-spin" />{uiText("chat_worktree_loading")}</p>}
      {current()?.error && <div class="space-y-2"><p role="alert" class="break-words text-xs text-destructive">{uiText("chat_worktree_inventory_failed", { error: current()?.error ?? "" })}</p>
        <Button type="button" variant="outline" size="sm" onClick={() => setRevision((n) => n + 1)}><RefreshCw class="size-3.5" />{uiText("chat_worktree_reload")}</Button></div>}
      {!loading() && current()?.data && !repositories().length && <div class="space-y-1 text-xs text-muted-foreground"><p role="status">{uiText("chat_worktree_no_git")}</p>
        <For each={(current()?.data?.repositories ?? []).filter((repo) => repo.error)}>{(repo) => <p class="break-all">{repo.path}: {repo.error}</p>}</For></div>}
      <Show when={props.value || (props.automatic && repositories().length)}>
        <div class="grid min-w-0 gap-3 @lg:grid-cols-2">
          <div class="min-w-0 space-y-1.5">
            <label for={`${id}-source`} class="text-xs font-medium">{uiText("chat_worktree_source")}</label>
            <SearchablePicker id={`${id}-source`} label={uiText("chat_worktree_source")} searchLabel={uiText("picker_search_repositories")}
              options={repositoryOptions()} value={repository()} disabled={locked() || loading()}
              selectedLabel={repository() ? environmentPathName(repository()) : uiText("picker_search_repositories")}
              title={repository()} onSelect={(path) => {
                if (!loading() && repositories().some(repo => repo.path === path)) edit({ repository: path })
              }} />
            <Show when={!repository()} fallback={<p class="break-all text-xs text-muted-foreground">{repository()}</p>}>
              <p role="status" class="text-xs text-amber-700 dark:text-amber-400">{uiText(repositories().length > 1 ? "chat_worktree_ambiguous_source" : "chat_worktree_source_unavailable")}</p>
            </Show>
            <Show when={repository() && !loading() && current()?.data && !source()}>
              <p role="alert" class="text-xs text-destructive">{uiText("chat_worktree_source_unavailable")}</p>
            </Show>
          </div>
          <div class="min-w-0 space-y-1.5">
            <WorktreeRootField id={`${id}-root`} label={uiText("chat_worktree_root")}
              value={props.value?.root ?? defaultRoot()?.path ?? ""} disabled={locked()} placeholder={uiText("chat_worktree_choose_folder")}
              error={props.missingRoot ? props.error : null} onChange={(root) => edit({ root })} />
            <Show when={!props.value}><WorktreeDefaultRoot root={defaultRoot()} /></Show>
          </div>
        </div>
        <Show when={props.automatic && !props.value}>
          <Button type="button" size="sm" variant="outline" disabled={locked()} onClick={configure}>{uiText("chat_worktree_edit_branch")}</Button>
        </Show>
      </Show>
      <Show when={props.value}>{(selection) => <div class="space-y-3">
        <div class="grid grid-cols-2 gap-3">
          <div class="space-y-1.5"><label for={`${id}-name`} class="text-xs font-medium">{uiText("chat_worktree_name")}</label>
            <Input id={`${id}-name`} value={selection().name} disabled={locked()} maxlength={80} aria-invalid={validName() ? "false" : "true"} aria-describedby={`${id}-name-hint`} autocomplete="off"
              onInput={(event) => { if (!locked()) props.onChange({ ...selection(), name: event.currentTarget.value }) }} /></div>
          <div class="space-y-1.5"><label for={`${id}-branch`} class="text-xs font-medium">{uiText("chat_worktree_branch")}</label>
            <Input id={`${id}-branch`} value={selection().branch} disabled={locked()} autocomplete="off"
              onInput={(event) => { if (!locked()) props.onChange({ ...selection(), branch: event.currentTarget.value }) }} /></div>
        </div>
        <p id={`${id}-name-hint`} class={`text-xs ${validName() ? "text-muted-foreground" : "text-destructive"}`}>{uiText("chat_worktree_name_hint")}</p>
        <WorktreeDestination root={selection().root} name={selection().name} defaultRoot={defaultRoot()} disabled={locked() || loading()}
          onUseDefault={(root) => { if (!locked()) props.onChange({ ...selection(), root }) }} />
        <Show when={selection().repository}>
          <p class="break-all text-xs text-muted-foreground">{uiText("chat_worktree_source_head", { path: selection().repository })}</p>
          {sourceDiffers() && <p role="note" class="text-xs text-amber-600 dark:text-amber-400">{uiText("chat_worktree_source_differs", { workspace: props.workspacePath })}</p>}
        </Show>
        <p class="text-xs leading-relaxed text-muted-foreground">{uiText("chat_worktree_root_hint")}</p>
        <p class="text-xs leading-relaxed text-muted-foreground">{uiText("chat_worktree_clean_hint")}</p>
      </div>}</Show>
    </>}
    {props.error && !props.missingRoot && <p class="break-words text-xs text-destructive">{props.error}</p>}
    {props.preparedPath && <p role="status" class="break-all rounded-lg bg-primary/10 p-2.5 text-xs">{uiText("chat_worktree_created", { path: props.preparedPath })}</p>}
    {locked() && <p class="text-xs text-muted-foreground">{uiText("chat_worktree_locked")}</p>}
  </>

  if (props.inline) return <section data-new-chat-worktree-control aria-label={uiText("chat_worktree_control")}
    class="@container mx-1 mb-2 min-w-0">
    {modes()}
    <Show when={newWorktree() || current()?.error || (current()?.data && !repositories().length)}>
      <div class="mt-1.5 max-h-[min(35dvh,19rem)] space-y-3 overflow-y-auto overscroll-contain rounded-xl border bg-card p-3">
        {details()}
        <Show when={newWorktree()}><p class="text-xs text-muted-foreground">{uiText("chat_worktree_draft_hint")}</p></Show>
      </div>
    </Show>
  </section>

  return <div class="min-w-0 max-w-full space-y-1" data-new-chat-worktree-control>
    <Popover open={open()} placement="top-start" onOpenChange={setOpen}>
      <PopoverTrigger type="button" aria-label={`${uiText("chat_worktree_control")} · ${workspaceLabel()}`}
          title={props.preparedPath || props.value?.repository || props.workspacePath || uiText("chat_worktree_current")}
          class={cn(composerControlClassName, newWorktree() && "bg-primary/10 text-primary")}>
          {props.error ? <AlertCircle class="size-4 shrink-0" /> : props.preparedPath ? <Check class="size-4 shrink-0" /> : newWorktree() ? <GitBranch class="size-4 shrink-0" /> : <FolderGit2 class="size-4 shrink-0" />}
          <span class="truncate">{workspaceLabel()}</span>
          <ChevronDown class="size-3 shrink-0 opacity-60" />
      </PopoverTrigger>
      <PopoverContent ref={setLayer} class="rounded-xl p-0" aria-label={uiText("chat_worktree_control")}
        onOpenAutoFocus={(event) => {
          if (!props.focusRoot) return
          event.preventDefault()
          // A rapid reopen can replace the closing portal in the same render.
          queueMicrotask(() => {
            if (!open() || !props.focusRoot) return
            const root = layer()?.querySelector<HTMLInputElement>(`input[id="${id}-root"]`)
            if (!root?.isConnected) return
            root.focus()
            props.onRootFocused?.()
          })
        }}
        style={{ width: "25rem", "max-width": "calc(100vw - 24px)" }}>
        <DialogLayerMount value={layer}><div class="space-y-4 overflow-y-auto p-4" style={{ "max-height": "min(38rem, 75dvh)" }}>
        <div class="space-y-1">
          <h3 class="text-sm font-semibold">{uiText("chat_worktree_control")}</h3>
          <p class="text-xs leading-relaxed text-muted-foreground">{uiText("chat_worktree_draft_hint")}</p>
        </div>
        {modes()}
        {details()}
        </div></DialogLayerMount>
      </PopoverContent>
    </Popover>
    {props.preparedPath && <p class="truncate text-xs text-muted-foreground" style={{ "max-width": "16rem" }} title={props.preparedPath}>{folderName(props.preparedPath)} · {props.preparedPath}</p>}
    {props.error && <p role="alert" class="max-w-sm break-words text-xs text-destructive">{props.error}</p>}
  </div>
}
