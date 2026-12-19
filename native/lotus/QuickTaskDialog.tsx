import { signal, Text, View, cleanup } from "nsh"
import { Input } from "nsh/base"
import { SelectField } from "./SelectField"
import { Modal, Button } from "./ui"
import type { Conversation } from "./conversation"
import { normalizeLabel } from "./SessionPlacement"
import { executeTask, prepareTask, taskProject, type TaskAttempt, type TaskProject } from "./QuickTask"

const pending = new WeakMap<Conversation, Map<string, TaskAttempt>>()
export function QuickTaskDialog(props: { chat: Conversation; project: string; close: () => void }) {
  const c = props.chat,
    project = props.project,
    base = c.base(),
    key = JSON.stringify([base, project])
  const tasks = pending.get(c) ?? new Map<string, TaskAttempt>()
  pending.set(c, tasks)
  const prior = tasks.get(key),
    attempt = signal(prior),
    destination = signal<TaskProject | null>(null),
    text = signal(prior?.text ?? ""),
    choice = signal(prior?.category ? "saved:" + prior.category : "none"),
    draft = signal(""),
    loading = signal(false),
    saving = signal(false),
    error = signal("")
  let alive = true
  cleanup(() => {
    alive = false
  })
  const active = () => alive && base === c.base() && project === props.project && !c.connecting()
  const locked = () => !active() || loading() || saving() || c.busy()
  const name = () =>
    choice() === "new"
      ? normalizeLabel(draft())
      : choice().startsWith("saved:")
        ? choice().slice(6)
        : choice() === "automatic"
          ? undefined
          : null
  const valid = () =>
    !!text().trim() && !text().trim().startsWith("/") && (choice() !== "new" || !!name()) && !!destination()
  async function load() {
    loading.set(true)
    error.set("")
    try {
      const data = await taskProject(base, project, active)
      if (active()) {
        if (prior?.category && !data.categories.includes(prior.category)) data.categories.push(prior.category)
        destination.set(data)
      }
    } catch {
      if (active()) error.set("无法读取项目或分类，请确认项目尚未归档。")
    } finally {
      if (alive) loading.set(false)
    }
  }
  function open(id: string) {
    if (!active()) return
    tasks.delete(key)
    c.select(id)
    void c.refreshList()
    props.close()
  }
  async function start() {
    if (locked() || !valid()) return
    saving.set(true)
    c.busy.set(true)
    error.set("")
    let result: { id: string; failed: boolean } | undefined
    try {
      const next = attempt() ?? (await prepareTask(base, destination()!, text().trim(), name(), active))
      if (!active()) return
      tasks.set(key, next)
      attempt.set(next)
      result = await executeTask(next, active)
    } catch {
      if (active()) {
        if (attempt()?.rejected || !attempt()?.submitted) {
          tasks.delete(key)
          attempt.set(undefined)
        }
        error.set(attempt() ? "尚未确认，重新核对会沿用本次创建和消息标识。" : "未创建任务，请检查配置与分类后重试。")
      }
    } finally {
      c.busy.set(false)
      if (alive) saving.set(false)
    }
    if (result && active()) {
      open(result.id)
      if (result.failed) c.notice.set("任务已接收，运行未启动，请核对会话。")
    }
  }
  void load()
  return (
    <Modal
      title="项目快速任务"
      cancel={() => {
        if (!saving()) props.close()
      }}
      action={saving() ? "正在核对…" : attempt() ? "核对并继续" : "创建并运行"}
      disabled={locked() || !valid()}
      confirm={() => void start()}
    >
      <If when={!!destination()}>
        <Text class="text-sm font-medium text-foreground">{destination()?.name}</Text>
        <Text class="truncate text-xs text-muted-foreground">{destination()?.path}</Text>
        <Input
          testID="quick-task-text"
          multiline
          class="h-20 rounded-lg border border-border bg-background p-2 text-sm text-foreground"
          accessibilityLabel="快速任务"
          placeholder="描述希望完成的任务"
          value={text()}
          onChange={(e) => text.set(e.value)}
          readonly={locked() || !!attempt()}
        />
        <SelectField
          id="quick-task-category"
          label="任务分类"
          value={choice()}
          onChange={(v) => choice.set(v)}
          searchable
          disabled={locked() || !!attempt()}
          options={[
            { value: "none", label: "未分类" },
            { value: "automatic", label: "自动建议分类" },
            { value: "new", label: "新建分类" },
            ...(destination()?.categories ?? []).map((label) => ({ value: "saved:" + label, label })),
          ]}
        />
        <If when={choice() === "new"}>
          <Input
            testID="quick-task-name"
            class="h-9 rounded-lg border border-border px-3 text-sm text-foreground"
            accessibilityLabel="分类名称"
            placeholder="最多 80 个字符"
            value={draft()}
            onChange={(e) => draft.set(e.value)}
            readonly={locked() || !!attempt()}
          />
        </If>
        <Text class="text-xs text-muted-foreground">
          使用项目目录、默认模型和普通权限创建新会话并运行，可能产生模型费用。
        </Text>
        <If when={text().trim().startsWith("/")}>
          <Text class="text-xs text-destructive">请使用普通文字描述任务。</Text>
        </If>
      </If>
      <If when={loading() || !!error()}>
        <View class="gap-2">
          <Text class="text-sm text-muted-foreground">{loading() ? "读取项目…" : error()}</Text>
          <If when={!loading() && !destination()}>
            <Button id="quick-retry" label="重新读取" compact onPress={() => void load()} />
          </If>
          <If when={!!attempt()?.session && !saving()}>
            <Button
              id="quick-open"
              label="仅打开已创建的会话"
              compact
              onPress={() => {
                const id = attempt()?.session?.id
                if (id) open(id)
              }}
            />
          </If>
        </View>
      </If>
    </Modal>
  )
}
