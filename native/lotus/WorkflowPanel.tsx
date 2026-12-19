import { Button, Card, Modal, PaneHeading, SelectField, TextField, typography } from "../lotus-kit"
import { cleanup, signal, Text, View } from "nsh"
import {
  workflowCatalogClient,
  type WorkflowTransport,
  type WorkflowText,
  type WorkflowCatalogEntry,
} from "../../src/services/workflow/catalogProtocol"
import { workflowRunClient, type WorkflowRunSnapshot } from "../../src/services/workflow/runProtocol"
import {
  workflowProposalClient,
  type WorkflowProposal,
  type WorkflowDraftProposal,
} from "../../src/services/workflow/proposalProtocol"
import { text, type LabelKey } from "./preferences"
import type { Conversation } from "./conversation"
import { withPanel, jsonBody } from "./WorkbenchParts"

const tr: WorkflowText = (key, values) =>
  text(key as LabelKey).replace(/{{\s*(\w+)\s*}}/g, (_, k: string) => String(values?.[k] ?? ""))
const status: Record<string, string> = {
  queued: "排队中",
  running: "运行中",
  suspended: "已暂停",
  succeeded: "已完成",
  failed: "失败",
  cancelled: "已取消",
  skipped: "已跳过",
}
export function reviewProposal(value: WorkflowDraftProposal) {
  const previous = value.base
  const next = value.definition
  const before = new Map(previous?.definition.steps.map((s) => [s.id, s] as const))
  const after = new Map(next.steps.map((s) => [s.id, s] as const))
  const removed = [...before.keys()].filter((id) => !after.has(id))
  const changed = next.steps.filter((s) => before.has(s.id) && JSON.stringify(s) !== JSON.stringify(before.get(s.id)))
  const added = next.steps.filter((s) => !before.has(s.id))
  const parts = [
    added.length ? "新增步骤  " + added.map((s) => s.id).join("、") : "",
    changed.length ? "修改步骤  " + changed.map((s) => s.id).join("、") : "",
    removed.length ? "删除步骤  " + removed.join("、") : "",
    "拟保存的定义\n" + value.description + "\n" + JSON.stringify(next, null, 2),
    previous ? "当前定义\n" + previous.description + "\n" + JSON.stringify(previous.definition, null, 2) : "",
  ]
  return parts.filter(Boolean).join("\n\n")
}

export function WorkflowPanel(p: { chat: Conversation }) {
  const io = withPanel(p.chat),
    sid = io.ref.session
  const route = (path: string) => io.root + path.replace(/^\//, "")
  const port: WorkflowTransport = {
    get: (path, options) => io.read(route(path), options),
    postOnce: (path, data) => io.read(route(path), jsonBody(data)),
    putOnce: (path, data) => io.read(route(path), jsonBody(data, "PUT")),
  }
  const { getWorkflowCatalog } = workflowCatalogClient(port, tr)
  const {
    workflowRuns: api,
    workflowRunUnavailableReason: reason,
    prepareWorkflowRun,
    isWorkflowRunTerminal,
  } = workflowRunClient(port, tr)
  const { workflowProposals: proposals } = workflowProposalClient(port, tr)
  const catalog = signal<WorkflowCatalogEntry[]>([]),
    runs = signal<WorkflowRunSnapshot[]>([])
  const selected = signal(""),
    args = signal("{}"),
    author = signal(""),
    proposal = signal<WorkflowProposal | null>(null)
  const current = () => catalog().find((entry) => entry.id === selected())
  const saved = signal(""),
    ask = signal<{ message: string; action: string; detail?: string; commit: () => Promise<void> } | null>(null)
  let timer: ReturnType<typeof setTimeout> | undefined
  cleanup(() => clearTimeout(timer))
  const schedule = () => {
    clearTimeout(timer)
    if (io.alive() && runs().some((r) => !isWorkflowRunTerminal(r))) timer = setTimeout(poll, 4500)
  }
  function poll() {
    if (!io.alive()) return
    if (ask() || io.pending()) return schedule()
    void io.run(readRuns).finally(schedule)
  }
  const readRuns = async () => {
    const list = await api.list(sid)
    runs.set(list)
    schedule()
  }
  const readCatalog = async () => {
    const { entries } = await getWorkflowCatalog(sid)
    catalog.set(entries.filter((e) => !reason(e)))
  }
  const refresh = () =>
    io.run(async () => {
      const result = await Promise.allSettled([readRuns(), readCatalog()])
      for (const outcome of result) if (outcome.status === "rejected") throw outcome.reason
    })
  const start = () => {
    const entry = current()
    if (!entry) return
    const draft = { entry, argsText: args() }
    try {
      prepareWorkflowRun(draft)
    } catch (err) {
      io.error.set(err instanceof Error ? err.message : "请检查参数")
      return
    }
    ask.set({
      message: "将使用当前会话运行 " + entry.name + "  ·  v" + entry.revision + "，可能调用工具或派生子代理。",
      action: "开始运行",
      detail: "运行参数\n" + draft.argsText,
      commit: async () => {
        const run = await api.start(sid, draft)
        runs.set([run, ...runs().filter((item) => item.run_id !== run.run_id)])
        args.set("{}")
        await readRuns()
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
        ? "没有需要变更的内容"
        : ""
  }
  const publish = () => {
    const value = draft()
    if (!value || value.project_id !== p.chat.info()?.projectId) return
    ask.set({
      action: "保存工作流",
      detail: reviewProposal(value),
      message:
        "将工作流 " + value.definition.id + " v" + value.definition.revision + " 保存到项目 " + value.project_id + "。",
      commit: async () => {
        if (value.project_id !== p.chat.info()?.projectId) throw Error("会话所属项目已变化")
        const result = await proposals.publish(sid, value)
        proposal.set(null)
        saved.set(result.catalogAvailable ? "已保存工作流" : "工作流已保存，目录暂不可用")
        await readCatalog()
      },
    })
  }
  void refresh()
  return (
    <View class="gap-3">
      <PaneHeading label="工作流" refresh={refresh} pending={io.pending()} error={io.error()} />
      <If when={!!saved()}>
        <Text class={typography.body}>{saved()}</Text>
      </If>
      <Card variant="panel">
        <Text class={typography.subtitle}>运行工作流</Text>
        <SelectField
          id="choose-workflow"
          label="选择工作流"
          searchable
          value={selected()}
          placeholder={catalog().length ? "选择工作流" : "暂无可运行的工作流"}
          disabled={!catalog().length || io.pending()}
          onChange={(v) => {
            selected.set(v)
            args.set("{}")
          }}
          options={catalog().map((e) => ({ value: e.id, label: e.name + "  ·  v" + e.revision }))}
        />
        <If when={!!current()}>
          <Text class={typography.muted}>{current()?.description}</Text>
          <Text class={typography.muted}>
            {"参数  ·  " + Object.keys((current()?.argument_schema?.properties ?? {}) as object).join("、")}
          </Text>
          <TextField
            testID="workflow-args"
            accessibilityLabel="工作流 JSON 参数"
            variant="textarea"
            value={args()}
            class="h-20 px-2 py-1 font-mono"
            onChange={(e) => args.set(e.value)}
            disabled={io.pending()}
          />
          <Button id="start-workflow" label="运行" variant="primary" disabled={io.pending()} onPress={start} />
        </If>
      </Card>
      <If when={!!p.chat.info()?.projectId && p.chat.owner()}>
        <Card variant="panel">
          <Text class={typography.subtitle}>编写项目工作流</Text>
          <TextField
            testID="workflow-instruction"
            variant="textarea"
            class="h-16 p-2"
            placeholder="描述任务、输入和步骤…"
            value={author()}
            disabled={io.pending()}
            onChange={(e) => author.set(e.value)}
          />
          <Button
            id="workflow-draft"
            compact
            label={current() ? "建议修改已选工作流" : "生成草案"}
            disabled={!author().trim() || io.pending()}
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
              label={"查看草案  ·  " + status[proposal()?.status ?? ""]}
              disabled={io.pending()}
              onPress={() =>
                void io.run(async () => {
                  proposal.set(await proposals.read(sid, proposal()!.run_id))
                })
              }
            />
            <Text class={typography.muted}>{question() || draft()?.description}</Text>
            <Each of={draft()?.definition.steps ?? []} key={(s) => s.id}>
              {(s) => <Text class={typography.body}>{[s().id, s().type, s().tool, s().agent].filter(Boolean).join("  ·  ")}</Text>}
            </Each>
            <If when={!!draft()}>
              <Button
                id="publish-workflow"
                label="保存工作流"
                disabled={io.pending() || p.chat.info()?.projectId !== draft()?.project_id}
                onPress={publish}
              />
            </If>
          </If>
        </Card>
      </If>
      <Text class={typography.subtitle}>运行记录</Text>
      <If when={!runs().length && !io.pending()}>
        <Text class={typography.muted}>暂无运行记录</Text>
      </If>
      <Each of={runs()} key={(r) => r.run_id}>
        {(r) => (
          <Card variant="panel">
            <Text class={typography.subtitle}>{r().workflow_id + "   ·   " + status[r().status]}</Text>
            <Text class={typography.muted}>
              {"步骤 " + r().usage.steps + " / " + r().budget.max_steps + "  ·  " + r().usage.tokens + " tokens"}
            </Text>
            <Each of={r().steps} key={(s) => s.id}>
              {(s) => (
                <Text class={typography.body}>
                  {s().id + "   " + status[s().status] + (s().failure ? " · " + s().failure?.code : "")}
                </Text>
              )}
            </Each>
            <If when={r().can_cancel}>
              <Button
                id={"stop-workflow-" + r().run_id}
                compact
                label="取消运行"
                disabled={io.pending()}
                onPress={() => {
                  const item = r()
                  ask.set({
                    action: "取消运行",
                    message: "确定停止 " + item.workflow_id + " 的当前运行？",
                    commit: async () => {
                      await api.cancel(sid, item.run_id)
                      await readRuns()
                    },
                  })
                }}
              />
            </If>
          </Card>
        )}
      </Each>
      <If when={!!ask()}>
        <Modal
          title={ask()?.action ?? ""}
          action={ask()?.action ?? ""}
          description={ask()?.message}
          detail={ask()?.detail}
          width={ask()?.detail ? 624 : 464}
          disabled={io.pending()}
          cancel={() => ask.set(null)}
          confirm={() => {
            const choice = ask()
            if (!choice || io.pending() || !io.alive()) return
            ask.set(null)
            void io.run(choice.commit).finally(schedule)
          }}
        />
      </If>
    </View>
  )
}
