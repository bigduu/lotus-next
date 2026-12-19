import { nativeText } from "./locales/native"
import { Button, Card, Modal, PaneHeading, SelectField, TextField, typography } from "../lotus-kit"
import { computed, signal, Text, View } from "nsh"
import {
  workflowCatalogClient,
  type WorkflowTransport,
  type WorkflowText,
  type WorkflowCatalogEntry,
} from "../../src/services/workflow/catalogProtocol"
import { workflowRunClient } from "../../src/services/workflow/runProtocol"
import {
  SKILL_CURATOR_ID,
  workflowProposalClient,
  type WorkflowProposal,
  type WorkflowDraftProposal,
} from "../../src/services/workflow/proposalProtocol"
import { createWorkflowHistory, statusLabel, WorkflowHistory } from "./WorkflowHistory"
import { listSeparator, panelMessage } from "./WorkbenchLabels"
import { localize, text, type LabelKey } from "./preferences"
import type { Conversation } from "./conversation"
import { PanelError, withPanel, jsonBody } from "./WorkbenchParts"
import { sensitive } from "./ConversationHistory"

const tr: WorkflowText = (key, values) => {
  // The shared protocols ask for this string only to throw a validation error.
  // Keep the label until render so switching locale does not replay the request.
  if (key === "workflow_run_invalid_response") throw new PanelError(() => text(key))
  return text(key as LabelKey).replace(/{{\s*(\w+)\s*}}/g, (_, k: string) => String(values?.[k] ?? ""))
}
const keyOf = (entry: WorkflowCatalogEntry) => JSON.stringify([entry.source, entry.id, entry.revision])
const entryLabel = (entry: WorkflowCatalogEntry) =>
  entry.name + "  ·  " + text(("workflow_picker_source_" + entry.source) as LabelKey) + " · r" + entry.revision

export function reviewProposal(value: WorkflowDraftProposal) {
  const previous = value.base
  const next = value.definition
  const before = new Map(previous?.definition.steps.map((s) => [s.id, s] as const))
  const after = new Map(next.steps.map((s) => [s.id, s] as const))
  const removed = [...before.keys()].filter((id) => !after.has(id))
  const changed = next.steps.filter((s) => before.has(s.id) && JSON.stringify(s) !== JSON.stringify(before.get(s.id)))
  const added = next.steps.filter((s) => !before.has(s.id))
  const parts = [
    added.length ? nativeText("stepsAdded") + "  " + added.map((s) => s.id).join(listSeparator()) : "",
    changed.length ? nativeText("stepsChanged") + "  " + changed.map((s) => s.id).join(listSeparator()) : "",
    removed.length ? nativeText("stepsRemoved") + "  " + removed.join(listSeparator()) : "",
    nativeText("proposedDefinition") + "\n" + value.description + "\n" + JSON.stringify(next, null, 2),
    previous
      ? nativeText("currentDefinition") +
        "\n" +
        previous.description +
        "\n" +
        JSON.stringify(previous.definition, null, 2)
      : "",
  ]
  return parts.filter(Boolean).join("\n\n")
}

export function WorkflowPanel(p: { chat: Conversation; initialRunId?: string }) {
  const io = withPanel(p.chat),
    sid = io.ref.session
  const route = (path: string) => io.root + path.replace(/^\//, "")
  const port: WorkflowTransport = {
    get: (path, options) => io.read(route(path), options),
    postOnce: (path, data) => io.read(route(path), jsonBody(data)),
    putOnce: (path, data) => io.read(route(path), jsonBody(data, "PUT")),
  }
  const { getWorkflowCatalog } = workflowCatalogClient(port, tr)
  const client = workflowRunClient(port, tr)
  const { workflowRuns: api, workflowRunUnavailableReason: reason, prepareWorkflowRun } = client
  const { workflowProposals: proposals } = workflowProposalClient(port, tr)
  const catalog = signal<WorkflowCatalogEntry[]>([])
  const selected = signal<WorkflowCatalogEntry | null>(null)
  // In-memory drafts live only for this panel and session. Another revision or
  // another source of a workflow must not inherit its input, even invalid JSON.
  const argumentsByVersion = signal(new Map<string, string>())
  const args = () => (selected() ? (argumentsByVersion().get(keyOf(selected()!)) ?? "{}") : "{}")
  const author = signal(""),
    proposal = signal<WorkflowProposal | null>(null)
  const current = () => (selected() ? catalog().find((e) => keyOf(e) === keyOf(selected()!)) : undefined)
  const options = () => {
    const entries = catalog().map((e) => ({ value: keyOf(e), label: entryLabel(e), disabled: !!reason(e) }))
    if (selected() && !current())
      entries.unshift({ value: keyOf(selected()!), label: entryLabel(selected()!), disabled: true })
    return entries
  }
  const validation = computed(() => {
    if (!selected()) return ""
    const entry = current()
    if (!entry) return text("workflow_run_revision_unavailable")
    try {
      prepareWorkflowRun({ entry, argsText: args() })
      return ""
    } catch (error) {
      return error instanceof Error ? error.message : text("workflow_run_rejected")
    }
  })
  const saved = panelMessage(),
    ask = signal<{
      message: () => string
      action: LabelKey
      detail?: () => string
      commit: () => Promise<void>
    } | null>(null)
  const actionLabel = () => {
    const current = ask()
    return current ? text(current.action) : ""
  }
  const history = createWorkflowHistory(io, client, () => !!ask(), p.initialRunId)
  async function readCatalog() {
    try {
      const { entries } = await getWorkflowCatalog(sid)
      if (!io.alive()) return
      const visible = entries.filter((e) => e.kind === "orchestration" && e.id !== SKILL_CURATOR_ID)
      if (new Set(visible.map(keyOf)).size !== visible.length) throw Error()
      catalog.set(visible)
    } catch {
      if (io.alive()) catalog.set([])
      throw new PanelError(() => text("workflow_run_catalog_unavailable"))
    }
  }
  const refresh = () =>
    io.run(async () => {
      const [catalogResult] = await Promise.allSettled([readCatalog(), history.refresh()])
      if (catalogResult.status === "rejected") throw catalogResult.reason
    })
  const start = () => {
    const entry = current()
    if (!entry || validation()) return
    const draft = { entry, argsText: args() }
    const prepared = prepareWorkflowRun(draft)
    ask.set({
      message: () => entryLabel(entry) + " · " + nativeText("workflowRunHint"),
      action: "workflow_run_start",
      // Keep secret handles and credential fields out of secondary UI surfaces.
      detail: () =>
        text("workflow_run_arguments") +
        "\n" +
        JSON.stringify(
          prepared.args,
          (key, value) =>
            sensitive.test(key) || (typeof value === "string" && sensitive.test(value))
              ? localize("[redacted]", "[redacted]", "[已遮蔽]", "[非表示]", "[masqué]", "[छिपाया गया]")
              : value,
          2,
        ),
      commit: async () => {
        const run = await api.start(sid, draft)
        if (!io.alive()) return
        history.adopt(run)
        await history.refresh()
      },
    })
  }
  const draft = (): WorkflowDraftProposal | undefined => {
    const value = proposal()?.result
    return value?.decision === "draft" ? value : undefined
  }
  const question = () => {
    const result = proposal()?.result
    return result?.decision === "clarify"
      ? result.question
      : result?.decision === "no_change"
        ? text("workflow_authoring_no_change")
        : ""
  }
  const publish = () => {
    const value = draft()
    if (!value || value.project_id !== p.chat.info()?.projectId) return
    ask.set({
      action: "workflow_authoring_save",
      detail: () => reviewProposal(value),
      message: () =>
        value.definition.id +
        " · r" +
        value.definition.revision +
        "\n" +
        tr("workflow_authoring_project", { v0: value.project_id }),
      commit: async () => {
        if (value.project_id !== p.chat.info()?.projectId)
          throw new PanelError(() => text("workflow_authoring_conflict"))
        const result = await proposals.publish(sid, value)
        proposal.set(null)
        saved.set(() =>
          tr(result.catalogAvailable ? "workflow_authoring_saved" : "workflow_authoring_saved_refresh", {
            v0: value.definition.revision,
          }),
        )
        await readCatalog()
      },
    })
  }
  void refresh()
  return (
    <View class="gap-3">
      <PaneHeading label={text("workflow_run_title")} refresh={refresh} pending={io.pending()} error={io.error()} />
      <If when={!!saved()}>
        <Text class={typography.body}>{saved()}</Text>
      </If>
      <Card variant="panel">
        <Text class={typography.subtitle}>{text("workflow_run_start_section")}</Text>
        <SelectField
          id="choose-workflow"
          label={text("workflow_run_choose")}
          searchable
          value={selected() ? keyOf(selected()!) : ""}
          placeholder={catalog().length ? text("workflow_run_choose") : text("workflow_run_no_definitions")}
          disabled={!catalog().length || io.pending()}
          onChange={(key) => {
            const entry = catalog().find((item) => keyOf(item) === key)
            if (entry && !reason(entry)) selected.set(entry)
          }}
          options={options()}
        />
        <If when={!!selected()}>
          <Text class={typography.muted}>{(current() ?? selected())?.description}</Text>
          <Text class={typography.muted}>
            {text("workflow_run_arguments") +
              "  ·  " +
              Object.keys(((current() ?? selected())?.argument_schema?.properties ?? {}) as object).join(
                listSeparator(),
              )}
          </Text>
          <TextField
            testID="workflow-args"
            verbatim
            accessibilityLabel={text("workflow_run_arguments")}
            variant="textarea"
            value={args()}
            class="h-20 px-2 py-1 font-mono"
            onChange={(e) => {
              const entry = selected()
              if (entry) argumentsByVersion.set(new Map(argumentsByVersion()).set(keyOf(entry), e.value))
            }}
            disabled={io.pending()}
          />
          <If when={!!validation()}>
            <Text testID="workflow-args-error" class="text-sm text-destructive">
              {validation()}
            </Text>
          </If>
          <View class="flex-row flex-wrap gap-2">
            <Button
              id="clear-workflow"
              label={text("workflow_authoring_new")}
              disabled={io.pending()}
              onPress={() => selected.set(null)}
            />
            <Button
              id="start-workflow"
              label={text("workflow_run_start")}
              variant="primary"
              disabled={!!validation() || io.pending()}
              onPress={start}
            />
          </View>
        </If>
      </Card>
      <If when={!!p.chat.info()?.projectId && p.chat.owner()}>
        <Card variant="panel">
          <Text class={typography.subtitle}>{text("workflow_authoring_title")}</Text>
          <TextField
            testID="workflow-instruction"
            variant="textarea"
            class="h-16 p-2"
            placeholder={text("workflow_authoring_instruction")}
            value={author()}
            disabled={io.pending()}
            onChange={(e) => author.set(e.value)}
          />
          <Button
            id="workflow-draft"
            compact
            label={current() ? text("workflow_authoring_edit") : text("workflow_authoring_generate")}
            disabled={
              !author().trim() || io.pending() || (!!selected() && (!current() || current()?.source !== "project"))
            }
            onPress={() =>
              void io.run(async () => {
                saved.set("")
                proposal.set(await proposals.start(sid, author().trim(), current()?.id))
              })
            }
          />
          <If when={!!proposal()}>
            <Button
              id="workflow-result"
              compact
              label={text("workflow_authoring_review") + "  ·  " + (proposal() ? statusLabel(proposal()!.status) : "")}
              disabled={io.pending()}
              onPress={() =>
                void io.run(async () => {
                  proposal.set(await proposals.read(sid, proposal()!.run_id))
                })
              }
            />
            <Text class={typography.muted}>{question() || draft()?.description}</Text>
            <Each of={draft()?.definition.steps ?? []} key={(s) => s.id}>
              {(s) => (
                <Text class={typography.body}>
                  {[s().id, s().type, s().tool, s().agent].filter(Boolean).join("  ·  ")}
                </Text>
              )}
            </Each>
            <If when={!!draft()}>
              <Button
                id="publish-workflow"
                label={text("workflow_authoring_save")}
                disabled={io.pending() || p.chat.info()?.projectId !== draft()?.project_id}
                onPress={publish}
              />
            </If>
          </If>
        </Card>
      </If>
      <WorkflowHistory
        history={history}
        busy={io.pending()}
        canReview={!!p.chat.info()?.projectId && p.chat.owner()}
        review={(id) =>
          void io.run(async () => {
            proposal.set(await proposals.read(sid, id))
          })
        }
        cancel={(item) =>
          ask.set({
            action: "workflow_run_cancel",
            message: () => item.workflow_id + " · r" + item.workflow_revision + " · " + item.run_id,
            commit: async () => {
              const result = await api.cancel(sid, item.run_id)
              if (!io.alive()) return
              history.adopt(result)
              await history.refresh()
            },
          })
        }
      />
      <If when={!!ask()}>
        <Modal
          title={actionLabel()}
          action={actionLabel()}
          description={ask()?.message()}
          detail={ask()?.detail?.()}
          width={ask()?.detail ? 624 : 464}
          disabled={io.pending()}
          cancel={() => ask.set(null)}
          confirm={() => {
            const choice = ask()
            if (!choice || io.pending() || !io.alive()) return
            ask.set(null)
            void io.run(choice.commit)
          }}
        />
      </If>
    </View>
  )
}
