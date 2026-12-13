import { createMemo, createSignal, createUniqueId, onSettled, Show } from "solid-js"
import { CategoryConflict, normalizeCategory, readCategory, writeCategory, type CategorySnapshot, type CategoryTarget } from "@services/chat/sessionCategory"
import { projectService } from "@services/project"
import { appStore, selectSessionById } from "@shared/store/appStore/state"
import { Button } from "../ui/button"
import { Input } from "../ui/input"
import { ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogTitle, ResponsiveDialogDescription } from "../ui/responsive-dialog"
import { SearchablePicker } from "../ui/searchable-picker"
import type { CategoryDrop } from "./project-drag/categoryDrag"
import { createUiText } from "./uiText"

export function SessionCategoryDialog(props: {
  target: CategoryTarget
  drop?: CategoryDrop
  projectName: string
  sessionTitle: string
  onClose: () => void
  onView: (category: string | null) => void
}) {
  const text = createUiText()
  const inputId = createUniqueId()
  let panel: HTMLDivElement | undefined
  const controller = new AbortController()
  const { signal } = controller
  // Each editor is keyed to a single menu invocation or drag receipt.
  const drop = props.drop
  const key = (value: string | null) => value === null ? "none" : "name:" + value
  const [current, setCurrent] = createSignal<CategorySnapshot | undefined>(drop?.before)
  const [names, setNames] = createSignal<string[]>([])
  const [choice, setChoice] = createSignal(key(drop?.category ?? null))
  const [draft, setDraft] = createSignal("")
  const [loading, setLoading] = createSignal(false)
  const [saving, setSaving] = createSignal(false)
  const [failed, setFailed] = createSignal(false)
  const [notice, setNotice] = createSignal<"conflict" | "save" | "undone">()
  const [undo, setUndo] = createSignal<{ previous: string | null; saved: CategorySnapshot }>()
  const label = (value: string | null) => value ?? text("project_category_none")
  const options = createMemo(() => [
    { value: "none", label: text("project_category_none") },
    { value: "new", label: text("category_new") },
    ...names().map((name) => ({ value: key(name), label: name })),
  ])
  const desired = () => choice() === "none" ? null : choice() === "new" ? normalizeCategory(draft()) : choice().slice(5)
  const invalid = () => choice() === "new" && desired() === null
  const changed = () => !invalid() && current() && desired() !== current()?.category
  const publish = (snapshot: CategorySnapshot) => {
    const state = appStore.getState()
    if (selectSessionById(snapshot.id)(state)?.createdAtExact !== snapshot.createdAt) return
    state.applyServerCategory({
      type: "session_category_updated", session_id: snapshot.id, project_id: snapshot.projectId ?? undefined,
      category: snapshot.category, metadata_version: snapshot.revision, updated_at: snapshot.updatedAt,
    })
  }

  const inventory = async () => props.target.projectId
    ? (await projectService.sessionCategories(props.target.projectId, signal)).map(({ name }) => name) : []

  const load = async () => {
    if (loading()) return
    setLoading(true)
    setFailed(false)
    setCurrent(undefined)
    try {
      const [snapshot, categories] = await Promise.all([readCategory(props.target, signal), inventory()])
      if (signal.aborted) return
      publish(snapshot)
      setCurrent(snapshot)
      setNames(snapshot.category && !categories.includes(snapshot.category) ? [snapshot.category, ...categories] : categories)
      setChoice(key(snapshot.category))
      setDraft("")
    } catch {
      if (!signal.aborted) setFailed(true)
    } finally {
      if (!signal.aborted) setLoading(false)
    }
  }

  const save = async (revert: boolean) => {
    const last = undo()
    const before = revert ? last?.saved : current()
    if (saving() || loading() || !before || (revert ? !last : !changed())) return
    // Keep Escape and Tab inside the dialog as the active button is replaced.
    panel?.focus({ preventScroll: true })
    setSaving(true)
    setFailed(false)
    setNotice(undefined)
    try {
      // Undo must use the successful PATCH receipt even if a newer feed event arrived.
      const saved = await writeCategory(before, revert && last ? last.previous : desired())
      if (signal.aborted) return
      publish(saved)
      setCurrent(saved)
      setChoice(key(saved.category))
      try {
        const categories = await inventory()
        if (!signal.aborted) setNames(categories)
      } catch {
        if (!signal.aborted) setFailed(true)
      }
      if (signal.aborted) return
      setUndo(revert ? undefined : { previous: before.category, saved })
      if (revert) setNotice("undone")
    } catch (error) {
      if (signal.aborted) return
      setUndo(undefined)
      await load()
      if (!signal.aborted) setNotice(error instanceof CategoryConflict ? "conflict" : "save")
    } finally {
      if (!signal.aborted) setSaving(false)
    }
  }
  onSettled(() => {
    if (drop) void save(false)
    else void load()
    return () => controller.abort()
  })

  return (
    <ResponsiveDialog open onOpenChange={(open) => { if (!open && !saving()) props.onClose() }}>
      <ResponsiveDialogContent dismissable={!saving()}>
        <div ref={(element) => { panel = element }} tabindex={-1} class="flex min-h-0 flex-col gap-3 overflow-y-auto p-5 outline-none">
          <ResponsiveDialogTitle class="break-words pr-8 leading-snug">{text("category_move")}</ResponsiveDialogTitle>
          <ResponsiveDialogDescription class="break-words">{props.sessionTitle}</ResponsiveDialogDescription>
          <Show when={current()}>{(snapshot) => (
            <p class="break-words text-sm">{props.projectName} / {label(snapshot().category)}</p>
          )}</Show>
          <Show when={saving()}><p role="status">{text("saving_ff509c9b")}</p></Show>
          <Show when={notice()}>{(message) => (
            <p role="status" class="text-sm">{text(message() === "conflict" ? "category_conflict" : message() === "save" ? "category_save_failed" : "category_undone")}</p>
          )}</Show>
          <Show when={failed()}>
            <p role="alert">{text("project_category_error")}</p>
            <Button variant="outline" disabled={saving()} onClick={() => void load()}>{text("retry_b8784c8d")}</Button>
          </Show>
          <Show when={undo()} fallback={
            <Show when={!failed()}>
              <Show when={current()} fallback={<p role="status">{text("project_category_loading")}</p>}>
                <SearchablePicker label={text("project_category")} searchLabel={text("project_category_search")}
                  value={choice()} options={options()} disabled={saving()} onSelect={setChoice} />
                <Show when={choice() === "new"}>
                  <label for={inputId} class="text-sm font-medium">{text("category_name")}</label>
                  <Input id={inputId} value={draft()} disabled={saving()} autocomplete="off"
                    aria-invalid={invalid() ? "true" : "false"} aria-describedby={inputId + "-hint"}
                    onInput={(event) => setDraft(event.currentTarget.value)}
                    onKeyDown={(event) => { if (event.key === "Enter" && !event.isComposing) void save(false) }} />
                  <p id={inputId + "-hint"} class="text-xs text-muted-foreground">{text("category_rules")}</p>
                </Show>
                <div class="flex justify-end gap-2">
                  <Button variant="outline" disabled={saving()} onClick={props.onClose}>{text("cancel_2cd0f3be")}</Button>
                  <Button disabled={saving() || !changed()} onClick={() => void save(false)}>{text("save_a3030bf8")}</Button>
                </div>
              </Show>
            </Show>
          }>
            {(receipt) => <>
              <Show when={loading()}><p role="status">{text("project_category_loading")}</p></Show>
              <p role="status" class="break-words text-sm">{text("category_moved", { name: label(receipt().saved.category) })}</p>
              <div class="flex flex-wrap justify-end gap-2">
                <Button variant="outline" disabled={saving() || loading()} onClick={() => void save(true)}>{text("category_undo")}</Button>
                <Show when={props.target.projectId}>
                  <Button disabled={saving()} onClick={() => props.onView(receipt().saved.category)}>{text("category_view")}</Button>
                </Show>
              </div>
            </>}
          </Show>
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
