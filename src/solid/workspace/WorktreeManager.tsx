import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { GitBranch, RefreshCw } from "@lucide/solid"

import { sessionRunTitle } from "@/lib/sessionRunTitle"
import { appStore } from "@shared/store/appStore/state"
import { getErrorMessage } from "@services/api/errors"
import { projectService } from "@services/project"
import { worktreeService, type GitWorktree, type ProjectWorktrees, type WorktreePreferences } from "@services/workspace/WorktreeService"

import { createUiLocale, createUiText } from "../shell/uiText"
import { createStoreSelector } from "../state/createStoreSelector"
import { Button } from "../ui/button"
import { Input } from "../ui/input"
import { managementBody, managementDialog, managementPane } from "../ui/management-dialog"
import { ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogDescription, ResponsiveDialogTitle } from "../ui/responsive-dialog"
import { SearchablePicker } from "../ui/searchable-picker"
import { Skeleton } from "../ui/skeleton"
import { Switch } from "../ui/switch"
import { projectPickerOption, repositoryPickerOption } from "./pickerOptions"
import { effectiveWorktreeRoot, WorktreeDestination } from "./WorktreeDestination"
import { WorktreeRootField } from "./WorktreeRootField"

export interface WorktreeManagerProps {
  open: boolean
  onClose: () => void
  onRootSaved?: () => void
  onOpen: (projectId: string, path: string) => void
  onSession: (id: string) => void
}

const canOpen = (entry: GitWorktree) => !entry.prunable && entry.path_encoding !== "escaped" && entry.openable !== false
const withDefault = (inventory: ProjectWorktrees, prefs: WorktreePreferences, id: string): ProjectWorktrees => {
  const override = prefs.project_roots?.[id]
  return { ...inventory, default_root: override ?? prefs.default_root ?? null,
    default_root_source: override ? "project" : prefs.default_root ? "global" : null }
}
const usableRepositories = (inventory: ProjectWorktrees | null) => inventory?.repositories.filter((entry) => !entry.error) ?? []

export function WorktreeManager(props: WorktreeManagerProps) {
  const text = createUiText()
  const locale = createUiLocale()
  const projects = createStoreSelector(appStore, (state) => state.projects)
  const [projectId, setProjectId] = createSignal("")
  const [preferences, setPreferences] = createSignal<WorktreePreferences | null>(null)
  const [listing, setListing] = createSignal<ProjectWorktrees | null>(null)
  const [globalRoot, setGlobalRoot] = createSignal("")
  const [projectRoot, setProjectRoot] = createSignal("")
  const [repository, setRepository] = createSignal("")
  // Only null follows the default. An explicit path may happen to equal it.
  const [checkoutRoot, setCheckoutRoot] = createSignal<string | null>(null)
  const [name, setName] = createSignal("")
  const [branch, setBranch] = createSignal("")
  const [busy, setBusy] = createSignal(false)
  const [loading, setLoading] = createSignal(false)
  const [preferencesLoading, setPreferencesLoading] = createSignal(false)
  const [preferencesError, setPreferencesError] = createSignal<string | null>(null)
  const [inventoryError, setInventoryError] = createSignal<string | null>(null)
  const [error, setError] = createSignal<string | null>(null)
  const [createdPath, setCreatedPath] = createSignal<string | null>(null)
  const activeProjects = createMemo(() => Object.values(projects()).filter((project) => project.status === "active"))
  const projectOptions = createMemo(() => [...activeProjects()]
    .sort((first, second) => second.updated_at.localeCompare(first.updated_at))
    .map(projectPickerOption))
  const repositoryOptions = createMemo(() => usableRepositories(listing()).map((entry) => repositoryPickerOption(entry.path)))
  const selectedProjectId = createMemo(() =>
    activeProjects().some((project) => project.id === projectId()) ? projectId() : activeProjects()[0]?.id ?? "",
  )
  const selectedProject = createMemo(() => projects()[selectedProjectId()])
  const defaultRoot = createMemo(() => effectiveWorktreeRoot(listing(), preferences()))
  const root = () => checkoutRoot() ?? defaultRoot()?.path ?? ""
  const showInventory = () => Boolean(selectedProjectId())
  const preferenceDisabled = () => preferencesLoading() || busy() || !preferences()
  let contextVersion = 0
  let preferenceReceiptVersion = 0
  let actionInFlight = false
  let repositoryProjectId: string | undefined
  let dialogElement: HTMLDivElement | undefined
  let opener: HTMLElement | undefined

  const restoreOpener = () => {
    const previous = opener
    opener = undefined
    if (!previous?.isConnected) return
    requestAnimationFrame(() => {
      if (props.open && dialogElement?.isConnected) return
      if (document.activeElement === document.body || dialogElement?.contains(document.activeElement)) {
        previous.focus({ preventScroll: true })
      }
    })
  }
  onCleanup(() => { contextVersion += 1; restoreOpener() })
  const inContext = (version: number, id: string) =>
    props.open && contextVersion === version && selectedProjectId() === id
  const retainRepository = (id: string, inventory: ProjectWorktrees | null) => {
    const previous = repositoryProjectId === id ? repository() : ""
    const options = usableRepositories(inventory)
    repositoryProjectId = id
    setRepository(options.some((option) => option.path === previous) ? previous : options[0]?.path ?? "")
  }

  createEffect(() => [props.open, selectedProjectId()] as const, ([open, id]) => {
    const version = ++contextVersion
    if (!open) { restoreOpener(); return }
    const isCurrent = () => inContext(version, id)
    setLoading(Boolean(id))
    setPreferencesLoading(true)
    setError(null)
    setInventoryError(null)
    setPreferencesError(null)
    setCreatedPath(null)
    setListing(null)
    setPreferences(null)
    setGlobalRoot("")
    setProjectRoot("")
    setCheckoutRoot(null)
    const receiptAtRead = preferenceReceiptVersion
    void worktreeService.preferences().then((prefs) => {
      if (!isCurrent()) return
      setPreferences(prefs)
      setGlobalRoot(prefs.default_root ?? "")
      setProjectRoot(prefs.project_roots?.[id] ?? "")
    }).catch((failure) => { if (isCurrent()) setPreferencesError(getErrorMessage(failure)) })
      .finally(() => { if (isCurrent()) setPreferencesLoading(false) })
    if (id) void worktreeService.list(id).then((next) => {
      if (!isCurrent()) return
      const prefs = preferences()
      // A read started before a confirmed preference write cannot replace that receipt.
      setListing(receiptAtRead !== preferenceReceiptVersion && prefs ? withDefault(next, prefs, id) : next)
      retainRepository(id, next)
    }).catch((failure) => { if (isCurrent()) setInventoryError(getErrorMessage(failure)) })
      .finally(() => { if (isCurrent()) setLoading(false) })
  })

  const run = async (action: (id: string, isCurrent: () => boolean) => Promise<void>, allowInventoryLoading = false) => {
    if (actionInFlight || !props.open || (loading() && !allowInventoryLoading)) return
    const version = contextVersion
    const id = selectedProjectId()
    const isCurrent = () => inContext(version, id)
    const focused = document.activeElement
    actionInFlight = true
    // Keep focus in the dialog when the initiating field or button is disabled.
    if (dialogElement?.contains(focused)) dialogElement.focus({ preventScroll: true })
    setBusy(true)
    setError(null)
    try { await action(id, isCurrent) }
    catch (failure) { if (isCurrent()) setError(getErrorMessage(failure)) }
    finally {
      actionInFlight = false
      setBusy(false)
      requestAnimationFrame(() => {
        if (!isCurrent() || !dialogElement
          || (document.activeElement !== document.body && document.activeElement !== dialogElement)) return
        if (focused instanceof HTMLElement && dialogElement.contains(focused) && !focused.matches(":disabled")) {
          focused.focus({ preventScroll: true })
        } else {
          dialogElement.focus({ preventScroll: true })
        }
      })
    }
  }

  const refresh = async (id: string, isCurrent: () => boolean, repositoriesOnly = false) => {
    if (!id || !isCurrent()) return
    const next = await worktreeService.list(id)
    if (!isCurrent()) return
    setInventoryError(null)
    setListing((current) => repositoriesOnly && current ? { ...current, repositories: next.repositories } : next)
    retainRepository(id, next)
  }

  const saveRoot = (projectScope: boolean) => run(async (id, isCurrent) => {
    if (projectScope && !id) return
    const value = projectScope ? projectRoot() : globalRoot()
    const next = await worktreeService.saveRoot(value.trim() ? value : null, projectScope ? id : undefined)
    props.onRootSaved?.()
    if (!isCurrent()) return
    preferenceReceiptVersion += 1
    setPreferences(next)
    setGlobalRoot(next.default_root ?? "")
    const override = next.project_roots?.[id]
    setProjectRoot(override ?? "")
    // The save has committed even when the inventory read fails or is stale.
    setListing((current) => current && withDefault(current, next, id))
    // Preferences are independent of discovery. Do not start another inventory
    // request while the initial one is pending or after it has failed.
    if (listing()) await refresh(id, isCurrent, true)
  }, true)

  const saveNewChatDefault = (enabled: boolean) => run(async (id, isCurrent) => {
    if (!id) return
    const project = await projectService.getProject(id)
    if (!isCurrent()) return
    const saved = await appStore.getState().updateProject(project.id, project.revision, { new_chat_worktree: enabled })
    if (saved.new_chat_worktree !== enabled) throw new Error(text("could_not_save_project_a052bb9e"))
  })

  const openWorktree = (entry: GitWorktree) => run(async (id, isCurrent) => {
    if (!id || !canOpen(entry)) return
    // Discovery comes from Git. Existing owned descendants can use the Project's
    // source workspace directly, and session creation revalidates that authority.
    if (entry.project_owned !== true) {
      const project = await projectService.getProject(id)
      if (!isCurrent()) return
      if (project.project_path !== entry.path && !(project.workspace_bindings ?? []).some((binding) => binding.path === entry.path)) {
        await appStore.getState().bindWorkspace(project.id, project.revision, { path: entry.path })
      }
    }
    if (isCurrent()) props.onOpen(id, entry.path)
  })

  const canCreate = () => !!(preferences() && !preferencesLoading() && !loading() && selectedProjectId() && root().trim() && name().trim() && branch().trim()
    && repositoryOptions().some((option) => option.value === repository()))
  const createWorktree = () => run(async (id, isCurrent) => {
    if (!canCreate()) return
    const result = await worktreeService.create(id, { repository: repository(), root: root(), name: name().trim(), branch: branch().trim() })
    if (!isCurrent()) return
    setCreatedPath(result.path)
    setName("")
    setBranch("")
    await refresh(id, isCurrent)
  })

  return (
    <ResponsiveDialog open={props.open} onOpenChange={(next) => { if (!next && !actionInFlight) props.onClose() }}>
      <ResponsiveDialogContent
        ref={(element: HTMLDivElement) => {
          const focused = document.activeElement
          if (focused instanceof HTMLElement && focused !== document.body && !element.contains(focused)) opener = focused
          dialogElement = element
        }}
        onOpenAutoFocus={(event: Event) => {
          // The focus trap can schedule autofocus while the Project inventory reloads.
          if (dialogElement?.contains(document.activeElement)) event.preventDefault()
        }}
        class={managementDialog} dismissable={!busy()}>
        <header class="shrink-0 space-y-1 border-b py-4 pr-14 pl-4 sm:pl-6">
          <ResponsiveDialogTitle class="flex items-center gap-2">
            <GitBranch aria-hidden="true" class="size-5" />{text("worktrees_title")}
          </ResponsiveDialogTitle>
          <ResponsiveDialogDescription id="worktrees-description">{text("worktrees_description")}</ResponsiveDialogDescription>
        </header>
        <Show when={error() || createdPath()}>
          <div class="max-h-[18dvh] shrink-0 space-y-1 overflow-y-auto overscroll-contain border-b px-4 py-2 sm:px-6">
            <Show when={error()}>
              <p role="alert" class="break-words text-sm text-destructive">{error()}</p>
            </Show>
            <Show when={createdPath()}>{(path) => (
              <p role="status" class="break-all text-sm">{text("worktrees_created", { path: path() })}</p>
            )}</Show>
          </div>
        </Show>
        <div class={managementBody}>
          <div class={managementPane}>
            <section class="space-y-2">
              <Show when={preferencesError()}>
                <p role="alert" class="break-words text-sm text-destructive">{preferencesError()}</p>
              </Show>
              <Show when={preferencesLoading() && selectedProjectId() && !loading()}>
                <p role="status" class="text-sm text-muted-foreground">{text("loading_4927a53b")}</p>
              </Show>
              <WorktreeRootField id="worktree-global-root" label={text("worktrees_global_root")} value={globalRoot()}
                disabled={preferenceDisabled()} onChange={setGlobalRoot} placeholder="/Volumes/External/worktree">
                <Button variant="outline" disabled={preferenceDisabled()} onClick={() => void saveRoot(false)}>{text("save_a3030bf8")}</Button>
              </WorktreeRootField>
              <p class="text-xs text-muted-foreground">{text("worktrees_root_hint")}</p>
            </section>
            <section class="space-y-4 border-t pt-4">
              <label for="worktree-project" class="block text-sm font-medium">{text("worktrees_project")}</label>
              <SearchablePicker id="worktree-project" label={text("worktrees_project")} searchLabel={text("picker_search_projects")}
                options={projectOptions()} value={selectedProjectId()} disabled={loading() || busy()}
                selectedLabel={projectOptions().length ? undefined : text("worktrees_no_projects")}
                onSelect={(id) => {
                  if (id === selectedProjectId() || loading() || busy() || !activeProjects().some((project) => project.id === id)) return
                  setCreatedPath(null)
                  setProjectId(id)
                }} />
              <Show when={selectedProjectId()}>
                <WorktreeRootField id="worktree-project-root" label={text("worktrees_project_root")} value={projectRoot()}
                  disabled={preferenceDisabled()} onChange={setProjectRoot} placeholder={text("worktrees_use_global")}>
                  <Button variant="outline" disabled={preferenceDisabled()} onClick={() => void saveRoot(true)}>{text("save_a3030bf8")}</Button>
                </WorktreeRootField>
              </Show>
              <Show when={typeof selectedProject()?.new_chat_worktree === "boolean"}>
                <div class="flex items-start justify-between gap-3">
                  <div class="space-y-1">
                    <label for="worktree-new-chat-default" class="text-sm font-medium">{text("worktrees_new_chat_default")}</label>
                    <p id="worktree-new-chat-default-hint" class="text-xs text-muted-foreground">{text("worktrees_new_chat_default_hint")}</p>
                  </div>
                  <Switch id="worktree-new-chat-default" aria-describedby="worktree-new-chat-default-hint"
                    checked={selectedProject()?.new_chat_worktree === true} disabled={loading() || busy()}
                    onCheckedChange={(checked) => void saveNewChatDefault(checked)} />
                </div>
              </Show>
            </section>
            <section class="space-y-3 border-t pt-4 empty:hidden">
              <Show when={showInventory()}>
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <h3 class="text-base font-semibold">{text("worktrees_repositories")}</h3>
                  <Button variant="ghost" size="sm" disabled={loading() || busy()} onClick={() => void run(async (id, isCurrent) => {
                    try { await refresh(id, isCurrent) }
                    catch (failure) { if (isCurrent()) setInventoryError(getErrorMessage(failure)) }
                  })}>
                    <RefreshCw class="size-4" />{text("worktrees_refresh")}
                  </Button>
                </div>
              </Show>
              <Show when={inventoryError()}>
                <p role="alert" class="break-words text-sm text-destructive">{inventoryError()}</p>
              </Show>
              <Show when={loading() || (!selectedProjectId() && preferencesLoading())}>
                <div role="status">
                  <span class="sr-only">{text("loading_4927a53b")}</span>
                  <Show when={selectedProjectId()} fallback={<Skeleton aria-hidden="true" class="bg-muted-foreground/20 h-4 w-1/3" />}>
                    <div aria-hidden="true" class="space-y-4">
                      <For each={[0, 1, 2]}>{() => (
                        <div class="space-y-2 py-3">
                          <Skeleton class="bg-muted-foreground/20 h-4 w-1/3" />
                          <div class="flex flex-wrap items-center justify-between gap-2 pt-2">
                            <div class="flex-1 space-y-2">
                              <Skeleton class="bg-muted-foreground/20 h-4 w-1/2" />
                              <Skeleton class="bg-muted-foreground/20 h-3 w-3/4" />
                            </div>
                            <Skeleton class="bg-muted-foreground/20 h-8 w-24" />
                          </div>
                        </div>
                      )}</For>
                    </div>
                  </Show>
                </div>
              </Show>
              <Show when={listing()}>{(current) => (
                <For each={current().repositories} keyed={(repo) => repo.path} fallback={
                  <p class="text-sm text-muted-foreground">{text("worktrees_no_repositories")}</p>
                }>{(repo) => (
                  <section class="space-y-2 py-3">
                    <h4 class="break-all text-sm font-semibold">{repo().path}</h4>
                    <Show when={repo().error}><p role="alert" class="break-words text-sm text-destructive">{repo().error}</p></Show>
                    <For each={repo().warnings ?? []}>{(warning) => (
                      <p role="status" class="break-words text-sm text-muted-foreground">{warning}</p>
                    )}</For>
                    <For each={repo().worktrees} keyed={(entry) => entry.path}>{(entry) => (
                      <article aria-label={entry().path} class="space-y-2 pt-2 text-sm">
                        <div class="flex flex-wrap items-start justify-between gap-2">
                          <div class="min-w-0 flex-1 basis-40">
                            <div class="font-medium">{entry().branch ?? text("worktrees_detached")}</div>
                            <div class="break-all text-xs text-muted-foreground">{entry().path}</div>
                          </div>
                          <Button size="sm" variant="ghost" disabled={busy() || !canOpen(entry())} onClick={() => void openWorktree(entry())}>
                            {text("worktrees_open")}
                          </Button>
                        </div>
                        <div class="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                          <span>{entry().dirty === null ? text("worktrees_unknown") : entry().dirty ? text("worktrees_dirty") : text("worktrees_clean")}</span>
                          <span>{entry().occupied ? text("worktrees_occupied") : text("worktrees_idle")}</span>
                          <Show when={entry().locked}><span>{text("worktrees_locked")}</span></Show>
                          <Show when={entry().prunable}><span>{text("worktrees_unavailable")}</span></Show>
                        </div>
                        <Show when={entry().error}><p role="alert" class="break-words text-xs text-destructive">{entry().error}</p></Show>
                        <div class="flex flex-wrap gap-1">
                          <For each={entry().sessions} keyed={(session) => session.id} fallback={
                            <span class="text-xs text-muted-foreground">{text("worktrees_no_sessions")}</span>
                          }>{(session) => {
                            // The inventory only supplies id, title and activity. Format a literal UTC
                            // suffix here without claiming the session was created by a schedule.
                            const run = createMemo(() => sessionRunTitle(session().title, locale()))
                            return (
                              <Button variant="ghost" size="sm" class="h-auto min-h-8 max-w-full flex-wrap justify-start py-1"
                                title={run()?.label || session().title || session().id} disabled={busy()} onClick={() => props.onSession(session().id)}>
                                <span class="truncate">{run()?.name || session().title || session().id}</span>
                                <Show when={run()}>{(item) => (
                                  <time datetime={item().datetime} class="whitespace-normal text-xs font-normal tabular-nums text-muted-foreground">{item().full}</time>
                                )}</Show>
                                {session().active ? ` · ${text("worktrees_active_session")}` : ""}
                              </Button>
                            )
                          }}</For>
                        </div>
                      </article>
                    )}</For>
                  </section>
                )}</For>
              )}</Show>
            </section>
          </div>
          <div class={managementPane + " border-t bg-muted/30 empty:hidden lg:border-t-0 lg:border-l"}>
            <Show when={listing()}>
              <form class="space-y-4" onSubmit={(event) => { event.preventDefault(); void createWorktree() }}>
                <h3 class="text-base font-semibold">{text("worktrees_create")}</h3>
                <label for="worktree-repository" class="block text-sm font-medium">{text("worktrees_repository")}</label>
                <SearchablePicker id="worktree-repository" label={text("worktrees_repository")} searchLabel={text("picker_search_repositories")}
                  options={repositoryOptions()} value={repository()} disabled={loading() || busy()}
                  onSelect={(value) => {
                    if (!loading() && !busy() && repositoryOptions().some((option) => option.value === value)) setRepository(value)
                  }} />
                <Show when={repository()}>{(path) => (
                  <p class="break-all text-xs text-muted-foreground">{text("chat_worktree_source_head", { path: path() })}</p>
                )}</Show>
                <WorktreeRootField id="worktree-root" label={text("worktrees_create_root")} value={root()} required disabled={busy()}
                  onChange={setCheckoutRoot} />
                <div class="grid gap-3 sm:grid-cols-2">
                  <div class="space-y-1">
                    <label for="worktree-name" class="text-sm font-medium">{text("worktrees_folder")}</label>
                    <Input id="worktree-name" required pattern="[A-Za-z0-9_\-]{1,80}" value={name()} disabled={busy()}
                      onInput={(event) => setName(event.currentTarget.value)} />
                  </div>
                  <div class="space-y-1">
                    <label for="worktree-branch" class="text-sm font-medium">{text("worktrees_branch")}</label>
                    <Input id="worktree-branch" required value={branch()} disabled={busy()} onInput={(event) => setBranch(event.currentTarget.value)} />
                  </div>
                </div>
                <WorktreeDestination root={root()} name={name().trim()} defaultRoot={defaultRoot()} disabled={loading() || busy()}
                  oneOff={checkoutRoot() !== null} onUseDefault={() => setCheckoutRoot(null)} />
                <Button type="submit" class="w-full sm:w-auto" disabled={busy() || !canCreate()}>{text("worktrees_create")}</Button>
              </form>
            </Show>
          </div>
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
