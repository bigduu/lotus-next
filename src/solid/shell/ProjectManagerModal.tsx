import { Archive, ArchiveRestore, FolderClosed, FolderPlus, Folders, Loader2, Plus, X } from "@lucide/solid"
import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js"
import { uiText } from "@shared/i18n/text"
import { appStore } from "@shared/store/appStore/state"
import { getBackendHost, isApiError } from "@services/api"
import { getApiErrorCode } from "@services/api/errors"
import type { ProjectManifest } from "@services/project"
import { workspaceService } from "@services/workspace"
import { cn } from "@/lib/utils"
import { Button } from "../ui/button"
import { Input } from "../ui/input"
import { managementBody, managementDialog, managementPane } from "../ui/management-dialog"
import { ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogTitle } from "../ui/responsive-dialog"
import { createStoreSelector } from "../state/createStoreSelector"
import { HostFolderBrowseButton } from "../workspace/HostFolderBrowser"
import { createWorkspaceFolderSelection, isAbsoluteHostFolder } from "../workspace/workspaceFolderSelection"
import { createUiText } from "./uiText"

const errorMessage = (error: unknown, fallback: string): string => {
  if (isApiError(error)) {
    if (error.status === 409) return uiText("conflict_the_project_was_just_changed_please_try_again_39427e75")
    if (error.status === 404) return uiText("the_project_does_not_exist_or_has_been_deleted_e99cf9dc")
    return error.message || fallback
  }
  return error instanceof Error ? error.message : fallback
}

export function ProjectManagerModal(props: {
  open: boolean
  hasNewChatDraft: boolean
  onClose: () => void
  onRestoreFocus: (startedChat: boolean) => void
  onStartChat: (projectId: string) => boolean
}) {
  const text = createUiText()
  const projects = createStoreSelector(appStore, (state) => state.projects)
  const projectsLoading = createStoreSelector(appStore, (state) => state.projectsLoading)
  const projectsError = createStoreSelector(appStore, (state) => state.projectsError)
  const activeProjectId = createStoreSelector(appStore, (state) => state.activeProjectId)
  const [busyId, setBusyId] = createSignal<string | null>(null)
  const [actionError, setActionError] = createSignal<string | null>(null)
  const [bindingFor, setBindingFor] = createSignal<string | null>(null)
  const [bindingPath, setBindingPath] = createSignal("")

  // The dialog content can unmount while the create draft remains recoverable.
  const directory = createWorkspaceFolderSelection()
  const [name, setName] = createSignal("")
  const [path, setPath] = createSignal("")
  const [creating, setCreating] = createSignal(false)
  const [pathError, setPathError] = createSignal<string | null>(null)
  const [createError, setCreateError] = createSignal<string | null>(null)
  const [created, setCreated] = createSignal<ProjectManifest>()
  let nameInput: HTMLInputElement | undefined
  let pathInput: HTMLInputElement | undefined
  let startChatButton: HTMLButtonElement | undefined
  let validation: AbortController | undefined
  let startedChat = false

  createEffect(() => props.open, (open) => {
    if (open) void appStore.getState().loadProjects().catch(() => {})
  })
  onSettled(() => () => validation?.abort())

  const close = () => {
    validation?.abort()
    setBindingFor(null)
    setActionError(null)
    props.onClose()
  }

  const changePath = (value: string) => {
    setPath(value)
    setPathError(null)
    setCreateError(null)
  }

  const showPathError = (message: string) => {
    setPathError(message)
    if (props.open) pathInput?.focus()
  }

  const submitProject = async () => {
    const trimmedName = name().trim()
    const trimmedPath = path().trim()
    if (!trimmedName || !trimmedPath || creating() || !props.open) return
    setCreateError(null)
    if (!isAbsoluteHostFolder(trimmedPath)) {
      showPathError(text("project_creation_absolute_path"))
      return
    }

    const request = new AbortController()
    validation = request
    pathInput?.focus({ preventScroll: true })
    setPathError(null)
    setCreating(true)
    try {
      let selectedPath: string
      try {
        selectedPath = await directory.validate(trimmedPath, request.signal)
      } catch (failure) {
        if (!request.signal.aborted) {
          showPathError(text(isApiError(failure) && failure.status === 403
            ? "host_folder_denied" : "project_creation_invalid_directory"))
        }
        return
      } finally {
        validation = undefined
      }
      if (request.signal.aborted) return
      setPath(selectedPath)
      const project = await appStore.getState().createProject({ name: trimmedName, project_path: selectedPath })
      setCreated(project)
      setActionError(null)
      setName("")
      setPath("")
      requestAnimationFrame(() => {
        if (props.open && created() === project) startChatButton?.focus()
      })
    } catch (failure) {
      const code = isApiError(failure) ? getApiErrorCode(failure) : undefined
      if (code === "project_path_conflict") {
        showPathError(text("project_creation_directory_conflict"))
      } else if (code === "project_path_unavailable" || code === "project_path_missing") {
        showPathError(text("project_creation_invalid_directory"))
      } else {
        setCreateError(errorMessage(failure, text("could_not_create_7e6a71ef")))
      }
    } finally {
      setCreating(false)
    }
  }

  const sorted = createMemo(() =>
    Object.values(projects()).sort((a, b) => {
      if (a.status !== b.status) return a.status === "active" ? -1 : 1
      return b.updated_at.localeCompare(a.updated_at)
    }),
  )

  const runAction = async (id: string, action: () => Promise<unknown>) => {
    if (busyId()) return
    setBusyId(id)
    setActionError(null)
    try {
      await action()
    } catch (err) {
      setActionError(errorMessage(err, text("operation_failed_0c3b4cf7")))
    } finally {
      setBusyId(null)
    }
  }

  const submitBinding = async (project: ProjectManifest) => {
    const trimmed = bindingPath().trim().replace(/\/+$/, "")
    if (!trimmed || busyId()) return
    await runAction(project.id, async () => {
      const ws = await workspaceService.validatePath(trimmed)
      if (!ws.is_valid) throw new Error(ws.error_message || text("invalid_path_1f83ecf9"))
      await appStore.getState().bindWorkspace(project.id, project.revision, { path: trimmed })
      setBindingFor(null)
      setBindingPath("")
    })
  }

  return (
    // Dismiss immediately when the owner closes this surface. Return focus
    // in onCloseAutoFocus without a second timer or an inert overlay.
    <ResponsiveDialog open={props.open} onOpenChange={(open) => { if (!open) close() }}>
      <ResponsiveDialogContent showCloseButton={false} class={cn(managementDialog, "sm:h-[min(40rem,90dvh)] sm:max-w-5xl")}
        onOpenAutoFocus={(event: Event) => {
          event.preventDefault()
          // The focus trap runs after paint. Keep an earlier field selection
          // so the next keystroke cannot land in the project name.
          const dialog = event.currentTarget
          if (dialog instanceof HTMLElement && dialog !== document.activeElement && dialog.contains(document.activeElement)) return
          nameInput?.focus()
        }}
        onCloseAutoFocus={(event: Event) => {
          event.preventDefault()
          if (!props.open) props.onRestoreFocus(startedChat)
          startedChat = false
        }}>
        <div class="flex shrink-0 items-center justify-between gap-3 border-b px-4 py-3 sm:px-6">
          <ResponsiveDialogTitle class="flex items-center gap-2"><Folders aria-hidden="true" class="size-5" />{text("manage_projects_302f96cf")}</ResponsiveDialogTitle>
          <Button size="icon" variant="ghost" aria-label={text("close_3fd47edc")} onClick={close}>
            <X />
          </Button>
        </div>

        <div class={managementBody}>
          <section class={managementPane}>
            <form class="space-y-5" onSubmit={(event) => {
              event.preventDefault()
              void submitProject()
            }}>
              <h3 class="text-base font-semibold">{text("new_project_0e1a7040")}</h3>
              <div class="grid gap-4">
                <div class="grid min-w-0 gap-2">
                  <label for="project-name" class="text-sm font-medium">{text("name_d44e9b3d")}</label>
                  <Input id="project-name" placeholder={text("e_g_zenith_60cf008b")}
                    ref={(element) => { nameInput = element }} value={name()} readonly={creating()}
                    onInput={(event) => { setName(event.currentTarget.value); setCreateError(null) }} />
                </div>
                <div class="grid min-w-0 gap-2">
                  <label for="project-path" class="text-sm font-medium">{text("primary_directory_absolute_path_35a7dd77")}</label>
                  <div class="flex flex-wrap items-center gap-2">
                    <Input id="project-path" class="min-w-0 flex-1 basis-56" placeholder="/Users/you/project"
                      ref={(element) => { pathInput = element }} value={path()} readonly={creating()}
                      aria-invalid={pathError() ? "true" : undefined}
                      aria-describedby={pathError() ? "project-path-host project-path-error" : "project-path-host"}
                      onInput={(event) => changePath(event.currentTarget.value)} />
                    <Show when={directory.scope()}>{(scope) =>
                      <HostFolderBrowseButton projectRecents scope={scope()} label={text("host_folder_browse")}
                        initialPath={!pathError() && isAbsoluteHostFolder(path().trim()) ? path().trim() : undefined}
                        selectLabel={text("host_folder_select")} disabled={creating()} validate={directory.validate}
                        onSelect={changePath} />
                    }</Show>
                  </div>
                  <p id="project-path-host" class="text-xs text-muted-foreground">{text("host_folder_server", { host: getBackendHost() })}</p>
                  <Show when={pathError()}>
                    <p id="project-path-error" role="alert" class="text-xs text-destructive">{pathError()}</p>
                  </Show>
                </div>
              </div>
              <Show when={createError()}><p role="alert" class="text-xs text-destructive">{createError()}</p></Show>
              <Button type="submit" class="w-full sm:w-auto" disabled={!name().trim() || !path().trim() || creating()}>
                {creating() ? <Loader2 class="size-4 animate-spin" /> : <Plus class="size-4" />}
                {text("create_cde2cd07")}
              </Button>
            </form>

            <Show when={created()}>{(project) =>
              <div class="space-y-3 rounded-xl border bg-muted/30 p-4">
                <div role="status" class="space-y-1">
                  <p class="text-sm font-medium">{text("project_creation_created", { name: project().name })}</p>
                  <Show when={project().project_path}>{(path) =>
                    <p class="break-all text-xs text-muted-foreground">{text("project_creation_directory", { path: path() })}</p>
                  }</Show>
                </div>
                <Show when={projects()[project().id]?.status === "active" && projects()[project().id]?.project_path_status === "configured"}>
                  <Show when={props.hasNewChatDraft}>
                    <p class="text-xs text-muted-foreground">{text("project_creation_use_chat_draft")}</p>
                  </Show>
                  <Button type="button" size="sm" ref={(element) => { startChatButton = element }} onClick={() => {
                    if (!props.onStartChat(project().id)) return
                    startedChat = true
                    setCreated(undefined)
                    close()
                  }}>{text("project_creation_start_chat")}</Button>
                </Show>
              </div>
            }</Show>
          </section>
          <section class={cn(managementPane, "border-t bg-muted/30 lg:border-t-0 lg:border-l")}>
            <h3 class="flex items-center gap-2 text-base font-semibold">
              {text("discussion_session_all_projects")}
              <span class="rounded-full bg-muted px-2 text-xs font-medium tabular-nums">{sorted().length}</span>
            </h3>
            {projectsError() ? (
              <p class="rounded-md bg-destructive/10 px-2.5 py-2 text-xs text-destructive">
                {projectsError()}
              </p>
            ) : null}
            {actionError() ? (
              <p class="rounded-md bg-destructive/10 px-2.5 py-2 text-xs text-destructive">
                {actionError()}
              </p>
            ) : null}

            {projectsLoading() && sorted().length === 0 ? (
              <p class="text-xs text-muted-foreground">{text("loading_4927a53b")}</p>
            ) : sorted().length === 0 ? (
              <p class="text-xs text-muted-foreground">{text("no_projects_yet_4550442e")}</p>
            ) : (
              <ul class="space-y-3">
                <For each={sorted()} keyed={(project) => project.id}>{(entry) => {
                  const project = entry
                  const archived = () => project().status === "archived"
                  const isActive = () => activeProjectId() === project().id
                  return (
                    <li class={cn("rounded-xl border bg-card p-4", archived() && "opacity-60")}>
                      <div class="flex items-start gap-2">
                        <div class="min-w-0 flex-1">
                          <div class="flex items-center gap-2">
                            <span class="truncate text-sm font-medium">{project().name}</span>
                            {archived() ? (
                              <span class="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{text("archived_82395d42")}</span>
                            ) : null}
                          </div>
                          <div class="truncate text-xs text-muted-foreground" title={project().project_path ?? undefined}>
                            {project().project_path || text("no_primary_directory_configured_095fa19f")}
                          </div>
                          {project().workspace_bindings.length > 0 ? (
                            <details class="mt-2 text-xs text-muted-foreground">
                              <summary class="cursor-pointer rounded py-1">
                                {text("project_bound_folders", { count: project().workspace_bindings.length })}
                              </summary>
                              <ul class="max-h-36 space-y-2 overflow-y-auto overscroll-contain py-2">
                                <For each={project().workspace_bindings} keyed={(binding) => binding.path}>{(binding) => (
                                  <li class="flex min-w-0 items-start gap-2">
                                    <FolderClosed aria-hidden="true" class="size-3.5 shrink-0" />
                                    <span class="min-w-0 wrap-anywhere" title={binding().path}>{binding().path}</span>
                                  </li>
                                )}</For>
                              </ul>
                            </details>
                          ) : null}
                        </div>
                        {busyId() === project().id ? (
                          <Loader2 class="size-4 shrink-0 animate-spin text-muted-foreground" />
                        ) : null}
                      </div>

                      <div class="mt-2 flex flex-wrap items-center gap-1.5">
                        {!archived() ? (
                          <Button
                            size="sm"
                            variant="outline"
                            class="px-2"
                            disabled={isActive() || !!busyId()}
                            onClick={() => appStore.getState().setActiveProjectId(project().id)}
                          >
                            {isActive() ? text("current_default_f50585ee") : text("set_as_default_35721109")}
                          </Button>
                        ) : null}
                        {!archived() ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            class="px-2"
                            disabled={!!busyId()}
                            onClick={() => {
                              setBindingFor(bindingFor() === project().id ? null : project().id)
                              setBindingPath("")
                            }}
                          >
                            <FolderPlus class="size-3.5" />{text("attach_directory_66c84cb7")}</Button>
                        ) : null}
                        <Button
                          size="sm"
                          variant="ghost"
                          class="px-2"
                          disabled={!!busyId()}
                          onClick={() =>
                            runAction(project().id, () =>
                              archived()
                                ? appStore.getState().unarchiveProject(project().id, project().revision)
                                : appStore.getState().archiveProject(project().id, project().revision),
                            )
                          }
                        >
                          {archived() ? (
                            <>
                              <ArchiveRestore class="size-3.5" />{text("restore_e0534b8a")}</>
                          ) : (
                            <>
                              <Archive class="size-3.5" />{text("archive_5292ab1a")}</>
                          )}
                        </Button>
                      </div>

                      {bindingFor() === project().id ? (
                        <div class="mt-3 space-y-2">
                          <label for="project-binding-path" class="text-xs">{text("absolute_working_directory_path_b1c49808")}</label>
                          <div class="flex flex-wrap items-center gap-2">
                            <Input id="project-binding-path" class="h-8 min-w-0 flex-1 basis-48"
                              placeholder={text("absolute_working_directory_path_b1c49808")}
                              value={bindingPath()} readonly={!!busyId()} aria-describedby="project-bind-host"
                              ref={(element) => queueMicrotask(() => element.isConnected && element.focus())}
                              onInput={(event) => setBindingPath(event.currentTarget.value)}
                              onKeyDown={(event) => {
                                if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229) void submitBinding(project())
                              }} />
                            <Show when={directory.scope()}>{(scope) =>
                              <HostFolderBrowseButton projectRecents scope={scope()} label={text("host_folder_browse")}
                                initialPath={isAbsoluteHostFolder(bindingPath().trim()) ? bindingPath().trim() : undefined}
                                selectLabel={text("host_folder_select")} disabled={!!busyId()} validate={directory.validate}
                                onSelect={(folder) => { if (bindingFor() === project().id) setBindingPath(folder) }} />
                            }</Show>
                            <Button size="sm" class="h-8" onClick={() => void submitBinding(project())} disabled={!bindingPath().trim() || !!busyId()}>
                              {text("attach_3dd97f4d")}
                            </Button>
                          </div>
                          <p id="project-bind-host" class="text-xs text-muted-foreground">{text("host_folder_server", { host: getBackendHost() })}</p>
                        </div>
                      ) : null}
                    </li>
                  )
                }}</For>
              </ul>
            )}
          </section>
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
