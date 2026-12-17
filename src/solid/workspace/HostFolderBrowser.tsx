import { createSignal, For, onSettled, Show, untrack } from "solid-js"
import { Folder, X } from "@lucide/solid"

import { getBackendHost, getBackendStorageScope, isApiError } from "@services/api"
import { getErrorMessage } from "@services/api/errors"
import { workspaceService } from "@services/workspace"
import type { BrowseFolderResponse, FolderScope, HostFolder } from "@services/workspace/types"
import { createUiText } from "../shell/uiText"
import { Button } from "../ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover"
import { projectFolderHistory } from "./projectFolderHistory"

type FolderVisit = { path?: string; recent?: string; trail: readonly HostFolder[] }
type SelectedFolder = { response: BrowseFolderResponse; path: string; trail: readonly HostFolder[] }
type FolderOperation = "browse" | "select"

interface HostFolderBrowserProps {
  projectRecents?: boolean
  scope?: FolderScope
  initialPath?: string
  selectLabel: string
  validate: (path: string, signal: AbortSignal) => Promise<string>
  onSelect: (path: string) => void
  onCancel: () => void
}

function folderLabel(path: string) {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

function HostFolderBrowser(props: HostFolderBrowserProps) {
  const text = createUiText()
  const host = getBackendHost()
  const history = props.projectRecents ? projectFolderHistory(getBackendStorageScope()) : undefined
  const [recents, setRecents] = createSignal(history?.read() ?? [])
  const [unavailable, setUnavailable] = createSignal<string[]>([])
  const [folder, setFolder] = createSignal<SelectedFolder>()
  const [pending, setPending] = createSignal<FolderOperation | null>("browse")
  const [error, setError] = createSignal<{ operation: FolderOperation; message: string }>()
  let request: AbortController | undefined
  let lastVisit: FolderVisit | undefined
  let currentPathLabel: HTMLParagraphElement | undefined

  const run = async (operation: FolderOperation, action: (signal: AbortSignal) => Promise<void>) => {
    request?.abort()
    const controller = new AbortController()
    request = controller
    // Keep focus in this popover when navigation replaces or disables a folder row.
    if (folder()) currentPathLabel?.focus({ preventScroll: true })
    setPending(operation)
    setError(undefined)
    try {
      await action(controller.signal)
    } catch (failure) {
      if (!controller.signal.aborted) {
        const attempted = lastVisit?.recent ?? (operation === "select" ? folder()?.path : lastVisit?.path)
        if (attempted && recents().includes(attempted)) {
          setUnavailable((paths) => [...new Set([...paths, attempted])])
        }
        const message = isApiError(failure) && failure.status === 403
          ? text("host_folder_denied") : getErrorMessage(failure)
        setError({ operation, message })
      }
    } finally {
      if (!controller.signal.aborted) setPending(null)
    }
  }

  const open = (visit: FolderVisit) => {
    lastVisit = visit
    void run("browse", async (signal) => {
      // A remembered path is a navigation hint only. Resolve it against
      // today's Host roots before browsing, then validate again on Select.
      const path = visit.recent ? await props.validate(visit.recent, signal) : visit.path
      if (signal.aborted) return
      const response = await workspaceService.browseFolder(path, signal, props.scope)
      if (signal.aborted) return
      const current = response.current_path
      if (unavailable().length) {
        setUnavailable((paths) => paths.filter((entry) => entry !== current && entry !== (visit.recent ?? visit.path)))
      }
      const trail = response.breadcrumbs?.length
        ? response.breadcrumbs : [...visit.trail, { path: current, name: folderLabel(current) }]
      setFolder({ response, path: props.scope ? current : visit.path ?? current, trail })
    })
  }

  const goTo = (path: string) => {
    const trail = folder()?.trail ?? []
    const previous = trail.findIndex((item) => item.path === path)
    open({ path, trail: previous === -1 ? [] : trail.slice(0, previous) })
  }

  const select = () => {
    const current = folder()
    if (!current || pending() || error()?.operation === "browse") return
    void run("select", async (signal) => {
      const path = await props.validate(current.path, signal)
      if (signal.aborted) return
      if (typeof path !== "string" || !path.trim()) throw new Error(text("validation_failed_a096c117"))
      history?.remember(path)
      props.onSelect(path)
    })
  }

  // Snapshot each opening during setup. Reading a compiled JSX getter for the
  // first time in onSettled can create a memo after the owner is settled.
  const initialPath = untrack(() => props.initialPath)
  onSettled(() => {
    open({ path: initialPath?.trim() ? initialPath : undefined, trail: [] })
    return () => request?.abort()
  })

  return <div class="flex min-h-0 flex-col gap-2 p-3">
    <div class="min-h-0 space-y-2 overflow-y-auto overscroll-y-contain">
      <div>
        <p class="text-xs text-muted-foreground">{text("host_folder_server", { host })}</p>
        <p ref={(element) => { currentPathLabel = element }} tabindex={-1} aria-live="polite"
          class="break-all text-xs text-muted-foreground" data-host-folder-path>{folder()?.response.current_path}</p>
      </div>
      <div class="flex flex-wrap gap-2">
        <Button type="button" variant="ghost" size="sm" disabled={!!pending()} onClick={() => open({ trail: [] })}>
          {text(props.scope ? "host_folder_start" : "worktrees_folder_home")}
        </Button>
        <Button type="button" variant="ghost" size="sm" disabled={!!pending() || !folder()?.response.parent_path}
          onClick={() => { const path = folder()?.response.parent_path; if (path) goTo(path) }}>
          {text("worktrees_folder_parent")}
        </Button>
      </div>
      <Show when={recents().length}>
        <section class="space-y-1" aria-label={text("host_folder_recents")}>
          <h4 class="text-xs font-medium text-muted-foreground">{text("host_folder_recents")}</h4>
          <ul class="max-h-32 space-y-1 overflow-y-auto p-1">
            <For each={recents()}>{(path) => (
              <li class="flex items-center gap-1">
                <button type="button" title={path} disabled={!!pending()}
                  class="group min-w-0 flex-1 rounded-md px-2 py-1 text-start hover:bg-accent disabled:opacity-50"
                  onClick={() => open({ recent: path, trail: [] })}>
                  <span class="block truncate text-sm">{folderLabel(path)}</span>
                  <span class="line-clamp-2 break-all text-xs text-muted-foreground group-focus-visible:line-clamp-none">{path}</span>
                  <Show when={unavailable().includes(path)}>
                    <span class="text-xs text-destructive">{text("host_folder_unavailable")}</span>
                  </Show>
                </button>
                <Button type="button" size="icon" variant="ghost" disabled={!!pending()}
                  aria-label={text("host_folder_remove_recent", { path })}
                  onClick={() => {
                    currentPathLabel?.focus()
                    if (history) setRecents(history.remove(path))
                  }}>
                  <X aria-hidden="true" class="size-4" />
                </Button>
              </li>
            )}</For>
          </ul>
        </section>
      </Show>
      <Show when={folder()}>{(displayed) => <>
        <nav class="flex flex-wrap items-center gap-1 text-xs text-muted-foreground" aria-label={text("host_folder_breadcrumbs")}>
          <For each={displayed().trail} keyed={(item) => item.path}>{(item, index) => <>
            <Show when={index() > 0}><span aria-hidden="true">›</span></Show>
            <Show when={index() < displayed().trail.length - 1} fallback={
              <span class="folder-location break-all font-medium text-foreground" aria-current="location">{item().name}</span>
            }>
              <button type="button" class="break-all text-left hover:underline" disabled={!!pending()}
                onClick={() => goTo(item().path)}>{item().name}</button>
            </Show>
          </>}</For>
        </nav>
        <Show when={displayed().response.folders.some(({ name }) => name)} fallback={
          <p class="text-xs text-muted-foreground">{text("host_folder_empty")}</p>
        }>
          <ul class="space-y-1">
            <For each={displayed().response.folders.filter(({ name }) => name)} keyed={(child) => child.path}>{(child) => (
              <li><button type="button" disabled={!!pending()}
                onClick={() => open({ path: child().path, trail: displayed().trail })}
                class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm hover:bg-accent disabled:opacity-50">
                <Folder aria-hidden="true" class="size-4 shrink-0 text-muted-foreground" />
                <span class="break-all">{child().name}</span>
              </button></li>
            )}</For>
          </ul>
        </Show>
      </>}</Show>
      <Show when={pending()}><p role="status" class="text-xs text-muted-foreground">{text("loading_4927a53b")}</p></Show>
      <Show when={error()}>{(problem) => <div>
        <p role="alert" class="break-words text-xs text-destructive">{problem().message}</p>
        <Show when={problem().operation === "browse"}>
          <Button type="button" size="sm" variant="ghost" onClick={() => { if (lastVisit) open(lastVisit) }}>
            {text("host_folder_retry")}
          </Button>
        </Show>
      </div>}</Show>
    </div>
    <div class="flex shrink-0 flex-wrap justify-end gap-2">
      <Button type="button" variant="ghost" size="sm" onClick={props.onCancel}>{text("cancel_2cd0f3be")}</Button>
      <Button type="button" size="sm" disabled={!!pending() || !folder() || error()?.operation === "browse"}
        onClick={select}>{props.selectLabel}</Button>
    </div>
  </div>
}

export function HostFolderBrowseButton(props: Omit<HostFolderBrowserProps, "onCancel"> & {
  label: string
  ariaLabel?: string
  disabled?: boolean
  triggerRef?: (element: HTMLButtonElement) => void
}) {
  const [open, setOpen] = createSignal(false)
  const close = () => setOpen(false)
  return <Popover open={open()} onOpenChange={setOpen} placement="bottom-end" fitViewport>
    <PopoverTrigger as={Button} ref={(element: HTMLButtonElement) => props.triggerRef?.(element)}
      type="button" variant="outline" aria-label={props.ariaLabel ?? props.label} disabled={props.disabled}>
      <Folder aria-hidden="true" class="size-4 shrink-0" />{props.label}
    </PopoverTrigger>
    <PopoverContent aria-label={props.ariaLabel ?? props.label} clipToViewport
      class="flex w-80 max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-xl p-0 shadow-xl"
      style={{ "max-height": "min(21rem, var(--kb-popper-content-available-height, 100dvh))" }}>
      <Show when={open() && !props.disabled}>
        <HostFolderBrowser projectRecents={props.projectRecents} scope={props.scope} initialPath={props.initialPath} selectLabel={props.selectLabel}
          validate={props.validate} onCancel={close} onSelect={(folder) => {
            if (!props.disabled) props.onSelect(folder)
            close()
          }} />
      </Show>
    </PopoverContent>
  </Popover>
}
