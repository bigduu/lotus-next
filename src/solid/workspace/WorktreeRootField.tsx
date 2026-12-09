import { createSignal, For, onSettled, Show } from "solid-js"
import type { JSX } from "@solidjs/web"
import { Folder } from "@lucide/solid"

import { backendSupports, onBackendFeatures } from "@/lib/backendFeatures"
import { getErrorMessage } from "@services/api/errors"
import { workspaceService } from "@services/workspace"
import type { BrowseFolderResponse } from "@services/workspace/types"
import { worktreeService, WORKTREE_ROOT_VALIDATION_FEATURE } from "@services/workspace/WorktreeService"
import { createExternalSnapshot } from "../chat/snapshots"
import { createUiText } from "../shell/uiText"
import { Button } from "../ui/button"
import { Input } from "../ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover"

function WorktreeFolderBrowser(props: { initialPath: string; onSelect: (path: string) => void; onCancel: () => void }) {
  const text = createUiText()
  const [folder, setFolder] = createSignal<BrowseFolderResponse>()
  const [pending, setPending] = createSignal(true)
  const [error, setError] = createSignal<string>()
  let request: AbortController | undefined
  let selectedPath: string | undefined
  let currentPathLabel: HTMLParagraphElement | undefined

  const run = async (operation: (signal: AbortSignal) => Promise<void>) => {
    request?.abort()
    const controller = new AbortController()
    request = controller
    // Navigation replaces the focused row. Keep focus inside the picker while it loads.
    if (folder()) currentPathLabel?.focus({ preventScroll: true })
    setPending(true)
    setError(undefined)
    try { await operation(controller.signal) }
    catch (failure) { if (!controller.signal.aborted) setError(getErrorMessage(failure)) }
    finally { if (!controller.signal.aborted) setPending(false) }
  }

  const browse = (path?: string) => run(async (signal) => {
    const next = await workspaceService.browseFolder(path, signal)
    if (signal.aborted) return
    selectedPath = path ?? next.current_path
    setFolder(next)
  })

  const select = () => {
    const path = selectedPath
    if (!path || pending()) return
    void run(async (signal) => {
      const result = await worktreeService.validateRoot(path, signal)
      if (signal.aborted) return
      if (typeof result?.path !== "string" || !result.path.trim()) throw new Error(text("validation_failed_a096c117"))
      props.onSelect(result.path)
    })
  }

  onSettled(() => {
    void browse(props.initialPath.trim() ? props.initialPath : undefined)
    return () => request?.abort()
  })

  return <div class="flex min-h-0 flex-col gap-2 p-3">
    <p ref={(element) => { currentPathLabel = element }} tabindex={-1} aria-live="polite"
      class="break-all text-xs text-muted-foreground" data-worktree-folder-path>{folder()?.current_path}</p>
    <div class="flex flex-wrap gap-2">
      <Button type="button" variant="ghost" size="sm" disabled={pending()} onClick={() => void browse()}>
        {text("worktrees_folder_home")}
      </Button>
      <Button type="button" variant="ghost" size="sm" disabled={pending() || !folder()?.parent_path}
        onClick={() => void browse(folder()?.parent_path)}>
        {text("worktrees_folder_parent")}
      </Button>
    </div>
    <Show when={folder()}>{(current) => <>
      <ul class="min-h-0 space-y-1 overflow-y-auto overscroll-y-contain">
        <For each={current().folders.filter(({ name }) => name)} keyed={(child) => child.path}>{(child) => (
          <li><button type="button" disabled={pending()} onClick={() => void browse(child().path)}
            class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm hover:bg-accent disabled:opacity-50">
            <Folder aria-hidden="true" class="size-4 shrink-0 text-muted-foreground" />
            <span class="break-all">{child().name}</span>
          </button></li>
        )}</For>
      </ul>
    </>}</Show>
    <Show when={pending()}><p role="status" class="text-xs text-muted-foreground">{text("loading_4927a53b")}</p></Show>
    <Show when={error()}>{(message) => <p role="alert" class="break-words text-xs text-destructive">{message()}</p>}</Show>
    <div class="flex flex-wrap justify-end gap-2">
      <Button type="button" variant="ghost" size="sm" onClick={props.onCancel}>{text("cancel_2cd0f3be")}</Button>
      <Button type="button" size="sm" disabled={pending() || !folder()} onClick={select}>{text("worktrees_use_folder")}</Button>
    </div>
  </div>
}

export function WorktreeRootField(props: {
  id: string
  label: string
  value: string
  onChange: (path: string) => void
  disabled?: boolean
  required?: boolean
  placeholder?: string
  children?: JSX.Element
}) {
  const text = createUiText()
  const canBrowse = createExternalSnapshot(onBackendFeatures, () => backendSupports(WORKTREE_ROOT_VALIDATION_FEATURE))
  const [open, setOpen] = createSignal(false)
  const browseLabel = () => text("worktrees_browse_root", { label: props.label })

  return <div class="space-y-1.5">
    <label for={props.id} class="text-xs font-medium">{props.label}</label>
    <div class="flex items-center gap-2">
      <Input id={props.id} value={props.value} required={props.required} disabled={props.disabled}
        placeholder={props.placeholder} autocomplete="off" class="min-w-0 flex-1"
        onInput={(event) => props.onChange(event.currentTarget.value)} />
      <Show when={canBrowse()}>
        <Popover open={open()} onOpenChange={setOpen} placement="bottom-end" fitViewport>
          <PopoverTrigger as={Button} type="button" variant="outline" aria-label={browseLabel()} disabled={props.disabled}>
            <Folder aria-hidden="true" class="size-4 shrink-0" />{text("worktrees_browse")}
          </PopoverTrigger>
          <PopoverContent aria-label={browseLabel()} clipToViewport
            class="flex w-80 max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-xl p-0 shadow-xl"
            style={{ "max-height": "min(21rem, var(--kb-popper-content-available-height, 100dvh))" }}>
            <Show when={open() && !props.disabled}>
              <WorktreeFolderBrowser initialPath={props.value} onCancel={() => setOpen(false)} onSelect={(path) => {
                if (!props.disabled) props.onChange(path)
                setOpen(false)
              }} />
            </Show>
          </PopoverContent>
        </Popover>
      </Show>
      {props.children}
    </div>
  </div>
}
