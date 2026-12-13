import { For, Show, createEffect, createMemo, createSignal, createUniqueId } from "solid-js"
import { getApiErrorCode, isApiError } from "@services/api/errors"
import { agentClient, type CreateSessionRequest } from "@services/chat/AgentService"
import { discussionsService, type DiscussionBinding, type DiscussionMember, type DiscussionSettings } from "@services/discussions"
import type { ProjectManifest } from "@services/project"
import type { ChatItem } from "@shared/types/chatMessages"
import { appStore } from "@shared/store/appStore/state"
import { getProjectSections, type ProjectSectionPreferences } from "@/lib/projectSidebarPreferences"
import { assignSessionToSection } from "@/lib/projectSidebarWrites"
import { Button } from "../ui/button"
import { Input } from "../ui/input"
import { SearchablePicker } from "../ui/searchable-picker"
import { ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogDescription, ResponsiveDialogTitle } from "../ui/responsive-dialog"
import { createUiText } from "./uiText"
import { DiscussionSessionPicker, discussionSessionLocation } from "./DiscussionSessionPicker"
import { discussionSessionChoices, eligibleDiscussionSessions } from "./discussionSessionChoices"

const field = "min-h-9 w-full min-w-0 rounded-md border border-input bg-background px-2 py-1.5 text-sm"
const label = "grid min-w-0 gap-1.5 text-sm font-medium"

const presets = ["custom", "implementer", "reviewer", "researcher"] as const
type Preset = typeof presets[number]

type SessionCreation = {
  operationId: string
  request: CreateSessionRequest
  sessionId?: string
  sectionAttempted?: boolean
}

export function DiscussionDialog(props: {
  binding?: DiscussionBinding
  member?: DiscussionMember
  sessions: readonly ChatItem[]
  autoParticipation: boolean
  projects: Record<string, ProjectManifest>
  sectionPreferences: ProjectSectionPreferences
  currentSession?: string
  onClose: () => void
  onSave: (binding: DiscussionBinding) => void
}) {
  const text = createUiText()
  const adding = () => !!props.binding && !props.member
  const sessions = createMemo(() => eligibleDiscussionSessions(props.sessions, props.binding))
  const choices = createMemo(() => discussionSessionChoices(sessions(), props.projects, props.sectionPreferences))
  const [source, setSource] = createSignal<"existing" | "new">()
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal("")
  const [selected, setSelected] = createSignal<string | undefined>()
  const session = () => adding()
    ? source() === "existing" ? selected() ?? "" : ""
    : selected() ?? sessions().find(entry => entry.id === props.currentSession)?.id ?? sessions()[0]?.id ?? ""
  const [name, setName] = createSignal("")
  const [preset, setPreset] = createSignal<Preset>("custom")
  // Preserve each draft for the lifetime of this dialog, including freeform edits.
  const [drafts, setDrafts] = createSignal<Partial<Record<Preset, string>>>({ custom: props.member?.role ?? "" })
  const role = () => drafts()[preset()] ?? ""
  const setRole = (key: Preset, value: string) => setDrafts(current => ({ ...current, [key]: value }))
  const choosePreset = (key: Preset) => {
    setPreset(key)
    if (key !== "custom" && drafts()[key] === undefined) setRole(key, text(`discussion_preset_${key}_role`))
  }
  const [title, setTitle] = createSignal("")
  const [wake, setWake] = createSignal(props.autoParticipation)
  const [memberParticipation, setMemberParticipation] = createSignal<boolean>()
  const [participationChange, setParticipationChange] = createSignal<boolean>()
  const participate = () => participationChange() ?? (props.member ? memberParticipation() === true : true)
  const [projectId, setProjectId] = createSignal("")
  const [sectionId, setSectionId] = createSignal("")
  const [creation, setCreation] = createSignal<SessionCreation>()
  const [bindingAttempted, setBindingAttempted] = createSignal(false)
  const projects = createMemo(() => Object.values(props.projects)
    .filter(project => project.status === "active" && project.project_path_status === "configured")
    .sort((first, second) => second.updated_at.localeCompare(first.updated_at)))
  const sections = () => getProjectSections(props.sectionPreferences, projectId(), props.projects[projectId()]?.section)
  const sectionAvailable = () => !sectionId() || sections().some(section => section.id === sectionId())
  let pendingCreate: { key: string; id: string } | undefined

  createEffect(() => props.autoParticipation && props.binding && props.member
    ? { groupId: props.binding.group_id, memberId: props.member.id }
    : null, scope => {
    if (!scope) return
    const controller = new AbortController()
    void discussionsService.list(controller.signal).then(bindings => {
      if (controller.signal.aborted) return
      const link = bindings.find(binding => binding.group_id === scope.groupId)
        ?.local_members.find(member => member.member_id === scope.memberId)
      if (link) setMemberParticipation(link.auto_participate === true)
      else setError(text("discussion_read_failed"))
    }).catch(failure => {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : text("discussion_read_failed"))
    })
    return () => controller.abort()
  })

  const action = () => text(props.member ? "discussion_edit_role" : props.binding ? "discussion_add_local_agent" : "discussion_create")
  const validSession = () => {
    if (adding() && (!source() || (source() === "existing" && !session()))) return false
    return session() ? sessions().some(entry => entry.id === session())
      : (creation() || !projectId() || projects().some(project => project.id === projectId())) && sectionAvailable()
  }
  const reasonId = createUniqueId()
  const missing = () => {
    if (!props.binding && !title().trim()) return text("discussion_name")
    if (!props.member && !validSession()) return text("discussion_session")
    if (!props.member && !name().trim()) return text("discussion_display_name")
    if (!role().trim()) return text("discussion_role")
    return null
  }
  const requiredLabel = (name: string) => <span>{name}<span class="ml-1 text-destructive" aria-hidden="true">*</span></span>

  const createSession = async (name: string) => {
    setSelected("")
    let operation = creation()
    if (!operation) {
      operation = { operationId: crypto.randomUUID(), request: { title: name, project_id: projectId() || undefined } }
      setCreation(operation)
    }
    let sessionId = operation.sessionId
    if (!sessionId) {
      try {
        const created = await agentClient.createSession(operation.request, operation.operationId)
        sessionId = created.session.id
      } catch (failure) {
        // Keep the same request after an ambiguous failure so Bamboo can replay its receipt.
        if (isApiError(failure)) {
          const code = getApiErrorCode(failure)
          if (failure.status === 400 || failure.status === 404 ||
              (failure.status === 409 && code?.startsWith("project_")) ||
              ["session_create_conflict", "session_create_failed", "session_result_gone"].includes(code ?? "")) {
            setCreation(undefined)
          }
        }
        throw failure
      }
      operation = { ...operation, sessionId }
      setCreation(operation)
      void appStore.getState().refreshChatsNow().catch(() => {})
    }
    const project = operation.request.project_id
    const section = sectionId() || null
    if (project && (section || operation.sectionAttempted)) {
      setCreation({ ...operation, sectionAttempted: true })
      const saved = await assignSessionToSection(appStore.getState, project, sessionId, section, props.projects[project]?.section)
      const current = appStore.getState().projects[project]?.sidebar?.session_sections[sessionId] ?? null
      if (!saved || current !== section) throw new Error(text("discussion_session_section_failed"))
    }
    return sessionId
  }

  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    if (busy() || missing()) return
    const displayName = name().trim()
    const responsibility = role().trim()
    const discussionTitle = title().trim()
    if (!props.member && !session()) {
      const encoder = new TextEncoder()
      const invalidText = (value: string, max: number) =>
        !value || value.includes("\0") || encoder.encode(value).length > max
      if (!props.binding && invalidText(discussionTitle, 160)) {
        setError(text("discussion_session_invalid_title"))
        return
      }
      if (invalidText(displayName, 96) || invalidText(responsibility, 512)) {
        setError(text("discussion_session_invalid_member"))
        return
      }
    }
    setBusy(true)
    setError("")
    try {
      if (props.member && props.binding) {
        const autoParticipate = props.autoParticipation ? participationChange() : undefined
        props.onSave(await discussionsService.updateMemberRole(props.binding.group_id, props.member.id, responsibility, autoParticipate))
        return
      }
      const settings: DiscussionSettings = {
        session_id: session() || await createSession(displayName),
        name: displayName,
        role: responsibility,
        wake_on_mention: wake(),
        auto_participate: props.autoParticipation ? participate() : undefined,
      }
      if (creation()) setBindingAttempted(true)
      if (props.binding) {
        props.onSave(await discussionsService.addMember(props.binding.group_id, settings))
      } else {
        const key = JSON.stringify([discussionTitle, settings])
        if (pendingCreate?.key !== key) pendingCreate = { key, id: crypto.randomUUID() }
        props.onSave(await discussionsService.create(pendingCreate.id, discussionTitle, settings))
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : text("discussion_write_failed"))
    } finally {
      setBusy(false)
    }
  }

  return <ResponsiveDialog open onOpenChange={open => { if (!open && !busy()) props.onClose() }}>
    <ResponsiveDialogContent class="max-h-[92dvh] gap-4 overflow-y-auto p-5 sm:max-w-lg" dismissable={!busy()}>
      <ResponsiveDialogTitle>{action()}</ResponsiveDialogTitle>
      <ResponsiveDialogDescription>{props.member
        ? text("discussion_edit_role_description", { v0: props.member.name })
        : props.binding ? text("discussion_add_description", { v0: props.binding.title }) : text("discussion_description")}</ResponsiveDialogDescription>
      <Show when={error()}><p role="alert" class="text-sm text-destructive">{error()}</p></Show>
      <form onSubmit={submit}>
        <fieldset class="grid min-w-0 gap-3.5" disabled={busy()}>
          <Show when={!props.binding}>
            <label class={label}>{requiredLabel(text("discussion_name"))}
              <Input required maxlength={160} disabled={bindingAttempted()} value={title()} onInput={event => setTitle(event.currentTarget.value)} />
            </label>
          </Show>
          <Show when={!props.member}>
            <Show when={adding()} fallback={<>
              <label class={label}>{text("discussion_session")}
                <select class={field} disabled={!!creation()} value={session()} onChange={event => setSelected(event.currentTarget.value)}>
                  <For each={sessions()}>{entry => <option value={entry.id}>{entry.title}</option>}</For>
                  <option value="">{text("discussion_new_session")}</option>
                </select>
              </label>
              <Show when={!session()}>
                <label class={label}>{text("discussion_session_project")}
                  <select class={field} disabled={!!creation()} value={projectId()} onChange={event => {
                    setProjectId(event.currentTarget.value)
                    setSectionId("")
                  }}>
                    <option value="">{text("discussion_session_no_project")}</option>
                    <For each={projects()}>{project => <option value={project.id}>{project.name}</option>}</For>
                  </select>
                </label>
                <Show when={projectId()}>
                  <label class={label}>{text("discussion_session_section")}
                    <select class={field} value={sectionId()} onChange={event => setSectionId(event.currentTarget.value)}>
                      <option value="">{text("discussion_session_no_section")}</option>
                      <Show when={!sectionAvailable()}>
                        <option value={sectionId()} disabled selected>{text("sidebar_section_select_target")}</option>
                      </Show>
                      <For each={sections()}>{section => <option value={section.id}>{section.name}</option>}</For>
                    </select>
                  </label>
                </Show>
              </Show>
            </>}>
              <div class="flex flex-wrap gap-2" role="group" aria-label={text("discussion_session_source")}>
                <Button type="button" variant={source() === "existing" ? "secondary" : "outline"}
                  aria-pressed={source() === "existing" ? "true" : "false"} disabled={!!creation()} onClick={() => setSource("existing")}>
                  {text("discussion_session_use_existing")}
                </Button>
                <Button type="button" variant={source() === "new" ? "secondary" : "outline"}
                  aria-pressed={source() === "new" ? "true" : "false"} onClick={() => setSource("new")}>
                  {text("discussion_new_session")}
                </Button>
              </div>
              <Show when={source() === "existing" && props.binding}>{binding => (
                <DiscussionSessionPicker binding={binding()} sessions={props.sessions} projects={props.projects}
                  preferences={props.sectionPreferences} choices={choices()} currentId={props.currentSession}
                  selectedId={selected()} disabled={busy()} onSelect={setSelected} />
              )}</Show>
              <Show when={source() === "new"}>
                <div class={label}>
                  <span>{text("discussion_session_project")}</span>
                  <SearchablePicker label={text("discussion_session_project")} searchLabel={text("discussion_session_find_project")}
                    options={[{ value: "", label: text("discussion_session_no_project") },
                      ...projects().map(project => ({ value: project.id, label: project.name }))]}
                    value={projectId()} disabled={busy() || !!creation()} onSelect={value => {
                      setProjectId(value)
                      setSectionId("")
                    }} />
                </div>
                <Show when={projectId()}>
                  <div class={label}>
                    <span>{text("discussion_session_section")}</span>
                    <SearchablePicker label={text("discussion_session_section")} searchLabel={text("discussion_session_find_section")}
                      options={[{ value: "", label: text("discussion_session_no_section") },
                        ...sections().map(section => ({ value: section.id, label: section.name }))]}
                      value={sectionId()} disabled={busy()}
                      selectedLabel={sectionAvailable() ? undefined : text("sidebar_section_select_target")}
                      onSelect={setSectionId} />
                  </div>
                </Show>
                <p data-discussion-new-session-destination="" class="text-xs text-muted-foreground">
                  {text("discussion_session_create_destination", { v0: discussionSessionLocation({
                    projectId: projectId() || null,
                    projectName: props.projects[projectId()]?.name,
                    sectionName: sections().find(section => section.id === sectionId())?.name,
                  }, text) })}
                </p>
              </Show>
            </Show>
            <label class={label}>{requiredLabel(text("discussion_display_name"))}
              <Input required placeholder={text("discussion_display_name_example")} maxlength={96} disabled={!!creation()} value={name()} onInput={event => setName(event.currentTarget.value)} />
            </label>
          </Show>
          <Show when={adding()}>
            <fieldset class="grid min-w-0 gap-1.5" disabled={bindingAttempted()}>
              <legend class="mb-1.5 text-sm font-medium">{text("discussion_preset_label")}</legend>
              <div class="flex flex-wrap gap-1.5">
                <For each={presets}>{key => (
                  <Button type="button" size="sm" variant={preset() === key ? "default" : "outline"}
                    title={text(key === "custom" ? "discussion_role_example" : `discussion_preset_${key}_role`)}
                    aria-pressed={preset() === key ? "true" : "false"} onClick={() => choosePreset(key)}>
                    {text(`discussion_preset_${key}`)}
                  </Button>
                )}</For>
              </div>
              <p class="text-xs text-muted-foreground">{text("discussion_preset_hint")}</p>
            </fieldset>
          </Show>
          <label class={label}>{requiredLabel(text("discussion_role"))}
            <textarea class={field} required placeholder={text("discussion_role_example")} rows={2} maxlength={512} disabled={bindingAttempted()} value={role()} onInput={event => setRole(preset(), event.currentTarget.value)} />
          </label>
          <Show when={props.autoParticipation}>
            <label class="flex items-start gap-2 text-sm">
              <input class="mt-0.5" type="checkbox"
                disabled={bindingAttempted() || (!!props.member && memberParticipation() === undefined)}
                checked={participate()} onChange={event => setParticipationChange(event.currentTarget.checked)} />
              {text("discussion_participation_control")}
            </label>
          </Show>
          <Show when={!props.member}>
            <label class="flex items-start gap-2 text-sm">
              <input class="mt-0.5" type="checkbox" disabled={bindingAttempted()} checked={wake()} onChange={event => setWake(event.currentTarget.checked)} />{text("discussion_wake")}
            </label>
          </Show>
          <Show when={!props.member}>
            <p class="text-xs leading-relaxed text-muted-foreground">{text(props.autoParticipation
              ? "discussion_participation_hint" : "discussion_wake_hint")}</p>
          </Show>
          <Show when={missing()}>{(field) => (
            <p id={reasonId} role="status" class="text-xs text-muted-foreground">{text("discussion_complete_field", { v0: field() })}</p>
          )}</Show>
          <div class="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="ghost" disabled={busy()} onClick={props.onClose}>{text("cancel_2cd0f3be")}</Button>
            <Button type="submit" disabled={busy() || !!missing()} aria-describedby={missing() ? reasonId : undefined}>{props.member ? text("save_a3030bf8") : action()}</Button>
          </div>
        </fieldset>
      </form>
    </ResponsiveDialogContent>
  </ResponsiveDialog>
}
