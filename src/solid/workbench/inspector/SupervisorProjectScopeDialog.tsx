import { createMemo, createUniqueId, For, Show, untrack } from "solid-js"
import { FolderClosed, Minus, Plus, RefreshCw, ShieldAlert, ShieldCheck } from "@lucide/solid"
import type { ScopeErrorCode } from "@services/supervisorScope/types"

import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../ui/dialog"
import { createSupervisorProjectScope, type ProjectScopeDependencies } from "./createSupervisorProjectScope"

const noticeKeys = {
  authentication: "supervisor_scope_access_required", saved: "supervisor_scope_saved", conflict: "supervisor_scope_conflict",
  rejected: "supervisor_scope_forbidden", unavailable: "supervisor_scope_unavailable", unknown: "supervisor_scope_unknown",
} as const
const problemKeys = { unsupported: "supervisor_scope_unsupported", missing: "supervisor_scope_missing", authentication: "supervisor_scope_access_required", forbidden: "supervisor_scope_forbidden",
  conflict: "supervisor_scope_conflict", unavailable: "supervisor_scope_storage", invalid: "supervisor_scope_invalid", error: "supervisor_scope_error" } as const
const codeKeys: Record<ScopeErrorCode, Parameters<ReturnType<typeof createUiText>>[0]> = {
  scope_revision_conflict: "supervisor_scope_conflict", project_scope_invalid: "supervisor_scope_invalid",
  host_owner_authorization_unavailable: "supervisor_scope_unavailable", host_owner_authorization_required: "supervisor_scope_rejected",
  scope_authority_invalid: "supervisor_scope_authority_invalid", supervisor_identity_mismatch: "supervisor_scope_identity",
  supervisor_missing: "supervisor_scope_missing", project_unavailable: "supervisor_scope_project_unavailable", project_archived: "supervisor_scope_project_unavailable",
  project_store_unavailable: "supervisor_scope_storage", scope_unavailable: "supervisor_scope_storage",
}

export function SupervisorProjectScopeDialog(props: {
  open: boolean
  onOpenChange: (open: boolean) => void
  dependencies?: ProjectScopeDependencies
  returnFocus?: () => void
}) {
  const text = createUiText()
  const state = createSupervisorProjectScope(() => props.open, untrack(() => props.dependencies))
  const view = state.view
  const prefix = createUniqueId()
  const scope = () => view().observation?.scope
  const currentUser = () => view().observation?.management_access?.kind === "current_user"
  const projects = createMemo(() => new Map(view().projects.map((project) => [project.id, project])))
  const ids = createMemo(() => [...new Set([...projects().keys(), ...(scope()?.allowed_projects ?? []), ...(view().draft ?? [])])].sort())
  const added = () => view().draft?.filter((id) => !scope()?.allowed_projects.includes(id)) ?? []
  const removed = () => scope()?.allowed_projects.filter((id) => !view().draft?.includes(id)) ?? []
  const notice = () => { const item = view().notice; return item && text(item.code && codeKeys[item.code] || noticeKeys[item.kind]) }
  const problem = () => { const item = view().problem; return item && text(item.code && codeKeys[item.code] || problemKeys[item.kind]) }
  const ProjectName = (input: { id: string }) => <span class="flex min-w-0 flex-wrap items-baseline gap-x-2">
    <Show when={projects().get(input.id)?.name}>{(name) => <span class="font-medium">{name()}</span>}</Show>
    <code class="text-xs text-muted-foreground">{input.id}</code>
  </span>
  const ProjectList = (input: { ids: readonly string[] }) => <ul class="divide-y rounded-xl border bg-card text-card-foreground">
    <For each={input.ids}>{(id) => <li class="flex items-center gap-2 px-3 py-2.5">
      <FolderClosed class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" /><ProjectName id={id} />
    </li>}</For>
  </ul>
  return <Dialog open={props.open} onOpenChange={(value) => { if (!view().submitting) props.onOpenChange(value) }}>
    <DialogContent dismissable={!view().submitting} class="pointer-events-auto! z-[70] max-h-[90dvh] grid-cols-1 gap-0 overflow-y-auto rounded-xl p-0 sm:max-w-xl"
      onCloseAutoFocus={(event: Event) => { if (props.returnFocus) { event.preventDefault(); props.returnFocus() } }}>
      <DialogHeader class="border-b p-4 text-start sm:px-5">
        <DialogTitle class="flex items-center gap-2 pe-6 text-base">
          <FolderClosed class="size-4 shrink-0 text-primary" aria-hidden="true" />{text(currentUser() ? "supervisor_scope_current_user_title" : "supervisor_scope_title")}
        </DialogTitle>
        <DialogDescription class="text-[13px] leading-5">{text(currentUser() ? "supervisor_scope_current_user_description" : "supervisor_scope_description")}</DialogDescription>
      </DialogHeader>
      <div class="space-y-3 bg-muted/30 p-4 text-[13px] leading-5 [overflow-wrap:anywhere] sm:px-5 [&_[role=alert]]:text-destructive" data-testid="supervisor-project-scope">
        <Show when={view().reading}><p role="status" class="text-muted-foreground">{text("supervisor_scope_loading")}</p></Show>
        <Show when={problem()}><p role="alert">{problem()}</p></Show>
        <Show when={notice()}><p role={view().notice?.kind === "saved" ? "status" : "alert"} class="font-medium">{notice()}</p></Show>
        <Show when={scope()}>{(observed) => <>
          <div class="space-y-1.5 rounded-xl border bg-card p-3 text-card-foreground">
            <p class="flex items-start gap-2 font-semibold" data-testid="project-scope-current">
              <Show when={currentUser() || state.writeAvailable()} fallback={<ShieldAlert class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}>
                <ShieldCheck class="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
              </Show>
              {text(currentUser() ? "supervisor_scope_current_user_ready"
                : observed().allowed_projects.length ? "supervisor_scope_configured" : "supervisor_scope_empty", { count: observed().allowed_projects.length })}
            </p>
            <Show when={!currentUser() && !view().reading}><p role="status">{text(view().observation?.owner_authorization.kind !== "existing_access"
              ? "supervisor_scope_http_unsupported" : state.writeAvailable() ? "supervisor_scope_http_ready" : "supervisor_scope_unavailable")}</p></Show>
            <p class="text-xs leading-relaxed text-muted-foreground">{text(currentUser() ? "supervisor_scope_current_user_boundaries" : "supervisor_scope_boundaries")}</p>
          </div>
          <Show when={currentUser()} fallback={<>
            <Show when={view().catalogError}><p role="alert">{text("supervisor_scope_catalog_error")}</p></Show>
            <Show when={view().review} fallback={<fieldset disabled={!state.canEdit()} class="min-w-0">
              <legend class="mb-2 font-semibold">{text("supervisor_scope_choose")}</legend>
              <div class="divide-y rounded-xl border bg-card text-card-foreground">
                <For each={ids()} fallback={<p class="p-3 text-muted-foreground">{text("supervisor_scope_no_projects")}</p>}>{(id, index) => {
                  const candidate = () => projects().get(id)
                  const selected = () => view().draft?.includes(id) ?? false
                  return <label for={`${prefix}-${index()}`} class="flex cursor-pointer items-start gap-2.5 px-3 py-2.5 first:rounded-t-xl last:rounded-b-xl hover:bg-muted/60 has-checked:bg-primary/5 has-disabled:cursor-default">
                    <input id={`${prefix}-${index()}`} type="checkbox" class="mt-0.5 size-4 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" checked={selected()}
                      disabled={!selected() && (candidate()?.status !== "active" || (view().draft?.length ?? 0) >= 64)}
                      onChange={(event) => state.edit(id, event.currentTarget.checked)} />
                    <span class="min-w-0">
                      <ProjectName id={id} />
                      <Show when={candidate()?.status !== "active"}><span class="text-xs text-destructive">{text("supervisor_scope_project_unavailable")}</span></Show>
                    </span>
                  </label>
                }}</For>
              </div>
            </fieldset>}>{(review) => <section data-testid="project-scope-review" class="space-y-2">
              <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 rounded-xl border bg-card p-3 text-card-foreground">
                <dt class="flex items-start gap-1.5 text-primary"><Plus class="mt-0.5 size-4 shrink-0" aria-hidden="true" />{text("supervisor_scope_added")}</dt>
                <dd>{added().join(", ") || text("supervisor_scope_none")}</dd>
                <dt class="flex items-start gap-1.5 text-destructive"><Minus class="mt-0.5 size-4 shrink-0" aria-hidden="true" />{text("supervisor_scope_removed")}</dt>
                <dd>{removed().join(", ") || text("supervisor_scope_none")}</dd>
              </dl>
              <p class="text-xs leading-relaxed text-muted-foreground">{text("supervisor_scope_removal_effect")}</p>
              <h3 class="pt-1 font-semibold">{text("supervisor_scope_complete_set", { count: review().mutation.allowed_projects.length })}</h3>
              <Show when={review().mutation.allowed_projects.length} fallback={<p>{text("supervisor_scope_target_empty")}</p>}>
                <ProjectList ids={review().mutation.allowed_projects} />
              </Show>
              <p>{text("supervisor_scope_http_review")}</p>
            </section>}</Show>
            <Show when={state.invalidSelection() && !view().catalogError}><p role="alert">{text("supervisor_scope_invalid_selection")}</p></Show>
          </>}>
            <section class="space-y-2" data-testid="current-user-management">
              <h3 class="font-semibold">{text("supervisor_scope_current_user_legacy", { count: observed().allowed_projects.length })}</h3>
              <Show when={observed().allowed_projects.length}><ProjectList ids={observed().allowed_projects} /></Show>
              <p class="text-muted-foreground">{text("supervisor_scope_current_user_legacy_note")}</p>
            </section>
          </Show>
          <dl class="grid gap-x-3 gap-y-1 rounded-lg bg-muted/80 p-3 text-xs leading-relaxed sm:grid-cols-[auto_minmax(0,1fr)]">
            <dt class="text-muted-foreground">{text("supervisor_scope_identity_label")}</dt>
            <dd class="font-mono">{observed().supervisor.session_id} · {observed().supervisor.incarnation_id}</dd>
            <dt class="text-muted-foreground">{text("supervisor_scope_revision")}</dt><dd class="font-mono">{observed().state_revision}</dd>
          </dl>
          <Show when={!currentUser()}>
            <div class="flex flex-wrap justify-end gap-2 [&_button]:h-auto [&_button]:max-w-full [&_button]:whitespace-normal">
              <Show when={view().review} fallback={<Button disabled={!state.canEdit()} onClick={state.reviewDraft}>{text("supervisor_scope_preview")}</Button>}>
                <Button variant="outline" disabled={view().submitting || view().reading} onClick={state.backToEdit}>{text("supervisor_scope_edit")}</Button>
                <Button disabled={!state.canConfirm()} onClick={() => void state.confirm()}>{text(view().submitting ? "supervisor_scope_http_confirming" : "supervisor_scope_http_confirm")}</Button>
              </Show>
            </div>
          </Show>
        </>}</Show>
      </div>
      <DialogFooter class="flex-row flex-wrap items-center justify-between border-t px-4 py-3 sm:justify-between sm:px-5">
        <Button variant="ghost" class="text-[13px]" disabled={view().reading || view().submitting} onClick={() => void state.refresh()}>
          <RefreshCw aria-hidden="true" class={view().reading ? "motion-safe:animate-spin" : undefined} />{text("supervisor_scope_refresh")}
        </Button>
        <Button variant="outline" disabled={view().submitting} onClick={() => props.onOpenChange(false)}>{text("supervisor_scope_close")}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
