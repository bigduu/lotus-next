import { createSignal, For, onSettled, Show } from "solid-js"
import { getBackendStorageScope, isApiError } from "@services/api"
import { discussionsService, type DiscussionBinding, type DiscussionOperation } from "@services/discussions"
import type { ProjectManifest } from "@services/project"
import { Button } from "../ui/button"
import { Input } from "../ui/input"
import { ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogDescription, ResponsiveDialogTitle } from "../ui/responsive-dialog"
import type { DiscussionRequest } from "./DiscussionActions"
import { createUiText } from "./uiText"

const labels = {
  move: "sidebar_move_to_section", rename: "discussion_manage_rename", archive: "discussion_manage_archive",
  archives: "discussion_manage_archives", delete: "discussion_manage_delete",
} as const

export function DiscussionManagementDialog(props: {
  request: DiscussionRequest
  project: (binding: DiscussionBinding) => ProjectManifest | undefined
  refreshProjects: () => Promise<unknown>
  onResult: (original: DiscussionBinding, result: DiscussionBinding | null) => void
  onClose: () => void
}) {
  const text = createUiText()
  const initial = props.request
  const backend = getBackendStorageScope()
  const [action, setAction] = createSignal(initial.action)
  const [room, setRoom] = createSignal(initial.action === "archives" ? undefined : initial.binding)
  const [archived, setArchived] = createSignal<DiscussionBinding[]>([])
  const [title, setTitle] = createSignal(room()?.title ?? "")
  // A successful drop needs no confirmation. Reveal the move form on failure.
  const [showForm, setShowForm] = createSignal(initial.action !== "move" || !initial.drop)
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal("")
  const [blocked, setBlocked] = createSignal(false)
  const controller = new AbortController()
  const current = () => !controller.signal.aborted && backend === getBackendStorageScope()
  const project = () => room() ? props.project(room()!) : undefined
  const choices = () => project()?.sidebar?.sections ?? []
  const placement = room()?.placement
  const originalSection = placement?.project_id === project()?.id && choices().some(s => s.id === placement?.section_id)
    ? placement?.section_id : null
  const [section, setSection] = createSignal(initial.action === "move" && initial.drop ? initial.drop.sectionId : originalSection ?? null)
  const archives = async () => {
    setBusy(true)
    setError("")
    try {
      const items = await discussionsService.archived(controller.signal)
      if (current()) setArchived(items)
    } catch {
      if (current()) setError(text("discussion_read_failed"))
    } finally { if (current()) setBusy(false) }
  }
  const recover = async (original: DiscussionBinding) => {
    setBlocked(true)
    try {
      const [bindings] = await Promise.all([
        original.archived ? discussionsService.archived(controller.signal) : discussionsService.list(controller.signal),
        action() === "move" ? props.refreshProjects() : undefined,
      ])
      if (!current()) return
      const latest = bindings.find(item => item.group_id === original.group_id && item.member.id === original.member.id)
      if (!latest || latest.revision === undefined) {
        setError(text("discussion_manage_unavailable"))
        return
      }
      if (action() === "archives") setArchived(bindings)
      else setRoom(latest)
      props.onResult(original, latest)
      setBlocked(false)
      setError(text("discussion_manage_conflict"))
    } catch { if (current()) setError(text("sidebar_sections_refresh_failed")) }
  }
  const commit = async (original: DiscussionBinding, operation: DiscussionOperation) => {
    if (!current() || busy() || blocked() || original.revision === undefined) return
    setBusy(true)
    setError("")
    try {
      const saved = await discussionsService.manage(original, operation)
      if (!current()) return
      if (operation.action === "delete" ? saved !== null :
        !saved || saved.group_id !== original.group_id || saved.member.id !== original.member.id ||
        saved.revision !== original.revision + 1 || Boolean(saved.archived) !== (operation.action === "archive")) {
        throw new Error(text("discussion_write_failed"))
      }
      props.onResult(original, saved)
      props.onClose()
    } catch (failure) {
      if (!current()) return
      setShowForm(true)
      if (isApiError(failure) && failure.status === 409) await recover(original)
      else setError(text(isApiError(failure) && failure.status === 404 ? "discussion_manage_unavailable" : "discussion_write_failed"))
    } finally { if (current()) setBusy(false) }
  }
  const submit = () => {
    const binding = room()
    if (!binding || busy()) return
    switch (action()) {
      case "rename": {
        const value = title().trim()
        if (!value || value.includes("\0") || new TextEncoder().encode(value).length > 160) {
          setError(text("discussion_session_invalid_title"))
          return
        }
        void commit(binding, { action: "rename", title: value })
        break
      }
      case "move": {
        const target = project()
        if (!target || (initial.action === "move" && initial.drop && target.id !== initial.drop.projectId)
          || (section() !== null && !choices().some(s => s.id === section()))) {
          setShowForm(true)
          setError(text("discussion_manage_reject"))
          return
        }
        void commit(binding, { action: "move", project_revision: target.revision,
          placement: { project_id: target.id, section_id: section() } })
        break
      }
      case "archive": void commit(binding, { action: "archive" }); break
      case "delete": void commit(binding, { action: "delete", confirm_title: binding.title }); break
    }
  }
  onSettled(() => {
    if (initial.action === "archives") void archives()
    if (initial.action === "move" && initial.drop) submit()
    return () => controller.abort()
  })
  const close = () => { if (!busy()) props.onClose() }
  const confirm = () => action() === "delete" || action() === "archive"
  return <ResponsiveDialog open={showForm()} onOpenChange={open => { if (!open) close() }}>
    <ResponsiveDialogContent dismissable={!busy()} class="gap-3 overflow-y-auto p-4 sm:max-w-md"
      style={{ "padding-bottom": "calc(1rem + env(safe-area-inset-bottom, 0px))" }} aria-busy={busy()}>
      <ResponsiveDialogTitle class="pe-6">{text(labels[action()])}</ResponsiveDialogTitle>
      <ResponsiveDialogDescription class="break-words" hidden={action() === "archives"}>
        {action() === "archives" ? text("discussion_manage_archives") :
          confirm() ? text(action() === "delete" ? "discussion_manage_delete_hint" : "discussion_manage_archive_hint",
            { v0: room()!.title }) : room()?.title}
      </ResponsiveDialogDescription>
      <Show when={room()}>{binding =>
        <p class="break-all text-xs text-muted-foreground">{binding().member.name} · {binding().group_id}</p>
      }</Show>
      <Show when={action() === "archives"} fallback={
        <form class="grid min-w-0 gap-3" onSubmit={event => { event.preventDefault(); submit() }}>
          <Show when={action() === "rename"}>
            <label class="grid gap-1 text-sm">{text("discussion_name")}
              <Input value={title()} disabled={busy()} onInput={event => setTitle(event.currentTarget.value)} />
            </label>
          </Show>
          <Show when={action() === "move"}>
            <label class="grid min-w-0 gap-1 text-sm">{project()?.name} · {text("discussion_session_section")}
              <select class="h-9 w-full min-w-0 rounded-md border bg-background px-2" disabled={busy()} value={section() ?? ""}
                onChange={event => setSection(event.currentTarget.value || null)}>
                <option value="">{text("sidebar_no_section")}</option>
                <For each={choices()} keyed={choice => choice.id}>{choice => <option value={choice().id}>{choice().name}</option>}</For>
              </select>
            </label>
            <p class="text-xs text-muted-foreground">{text("discussion_manage_move_hint")}</p>
          </Show>
          <div class="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" disabled={busy()} onClick={close}>{text("cancel_2cd0f3be")}</Button>
            <Button type="submit" variant={action() === "delete" ? "destructive" : "default"}
              disabled={busy() || blocked() || (action() === "move" && !project())}>
              {confirm() ? text(labels[action()]) : text("save_a3030bf8")}
            </Button>
          </div>
        </form>
      }>
        <div class="space-y-2 overflow-y-auto" style={{ "max-height": "50dvh" }}>
          <Show when={!archived().length && !error()}><p class="text-sm">{text(busy() ? "discussion_loading" : "discussion_manage_empty")}</p></Show>
          <For each={archived()} keyed={item => item.group_id}>{item =>
            <section class="space-y-2 rounded-md border p-2">
              <h3 class="break-words text-sm font-medium">{item().title}</h3>
              <p class="break-all text-xs text-muted-foreground">{item().member.name} · {item().group_id}</p>
              <div class="flex flex-wrap gap-1">
                <Button size="sm" disabled={busy() || blocked()} onClick={() => void commit(item(), { action: "restore" })}>
                  {text("discussion_manage_restore")}
                </Button>
                <Button variant="ghost" size="sm" class="text-destructive" disabled={busy() || blocked()}
                  onClick={() => { setRoom(item()); setAction("delete"); setError("") }}>{text("discussion_manage_delete")}</Button>
              </div>
            </section>
          }</For>
          <Show when={error() && !archived().length}>
            <Button variant="outline" disabled={busy()} onClick={() => void archives()}>{text("retry_b8784c8d")}</Button>
          </Show>
        </div>
      </Show>
      <Show when={error()}><p role="alert" class="text-sm text-destructive">{error()}</p></Show>
    </ResponsiveDialogContent>
  </ResponsiveDialog>
}
