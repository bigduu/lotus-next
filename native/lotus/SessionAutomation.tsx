import { cleanup, computed, signal, Text, View, effect, untracked } from "nsh"
import { Input } from "nsh/base"
import { SelectField } from "./SelectField"
import { Button, Modal } from "./ui"
import type { ActionContext } from "./ConversationActions"
import type { Goal } from "./messageProjection"
import { canResumeGoal, type GoalResumeBinding, type GoalReview } from "./GoalReview"
import { validRevision } from "./BambooSession"
import {
  parseSessionLoopCommand,
  type SessionLoopStatus,
  type SessionLoopCommand,
} from "../../src/services/chat/sessionLoop"

type GoalCommand = "on" | "off" | "clear" | "set_prompt"
type Dialog = GoalCommand | "status" | "goal" | "resume-goal" | "reverify-goal" | "loop" | "stop" | "resume"
const labels: Record<Dialog, string> = {
  on: "启用自动目标",
  off: "暂停目标",
  clear: "清除目标",
  set_prompt: "设置并执行目标",
  status: "循环状态",
  goal: "设置目标",
  "resume-goal": "继续执行目标",
  "reverify-goal": "重新验证目标",
  loop: "创建循环",
  stop: "停止循环",
  resume: "恢复循环",
}
const states: Record<string, string> = {
  active: "进行中",
  complete: "已完成",
  blocked: "受阻",
  need_input: "等待输入",
  budget_limited: "预算不足",
}
const loopStates = { scheduled: "已安排", paused: "已暂停", stopped: "已停止", expired: "已过期" }
const field = "min-h-9 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground"
function goalLabel(g?: Goal) {
  if (!g) return "设置目标"
  return "目标 · " + (g.enabled ? states[g.status] || "已启用" : "已暂停")
}
export function SessionAutomation(props: { ctx: ActionContext }) {
  const { c, api, write, disabled, info, active, changed, refresh } = props.ctx
  const expanded = () => !c.automation
  const goal = computed(() => c.lines().goal)
  const created = computed(() => info()?.created)
  const locked = () => disabled() || c.running() || c.loading() || !!info()?.waiting || !info()?.canSend
  const sourceDraft = signal(""),
    visible = signal<Dialog | null>(null),
    task = signal(""),
    mode = signal(""),
    autoAnswer = signal(false),
    minutes = signal("5")
  const supported = signal(false),
    loop = signal<SessionLoopStatus["loop"]>(null),
    failed = signal(false)
  let epoch = 0,
    capable: Promise<boolean> | undefined
  async function update() {
    const version = ++epoch
    try {
      capable ??= api.hasLoop()
      if (!(await capable) || !active() || epoch !== version) return
      supported.set(true)
      const result = await api.loop()
      if (active() && epoch === version) {
        loop.set(result)
        failed.set(false)
      }
    } catch {
      if (active() && epoch === version) {
        failed.set(true)
        capable = undefined
      }
    }
  }
  effect(() => {
    changed()
    untracked(() => void update())
  })
  const review = signal<GoalReview | null>(null)
  let reviewEpoch = 0
  async function updateReview() {
    const version = ++reviewEpoch
    const identity = created()
    review.set(null)
    if (!identity || !active() || c.loading() || c.running()) return
    const snapshot = await api.readGoalReview(identity, goal()?.updatedAt).catch(() => ({}))
    if (active() && version === reviewEpoch && created() === identity) review.set(snapshot)
  }
  effect(() => {
    changed()
    goal()
    created()
    c.loading()
    untracked(() => void updateReview())
  })
  const complete = () => goal()?.status === "complete"
  const canResume = () =>
    canResumeGoal(goal(), info()?.birth && validRevision(info()?.etag ?? null) ? review()?.needsReverification : undefined)
  const resumeDialog = () => (complete() ? "reverify-goal" : "resume-goal")
  let observedGoal: Goal | undefined, etag: string | null, observedLoop: SessionLoopStatus["loop"]
  let binding: GoalResumeBinding = {}
  let pendingGoal: { id: string; text: string } | undefined
  const noExtras = () => !c.prompt?.() && !c.skillIds?.().length && !c.images?.items().length && !c.images?.loading()
  function open(dialog: Dialog, command = "") {
    sourceDraft.set(command)
    observedGoal = goal()
    etag = info()?.etag ?? null
    binding = { created: created(), birth: info()?.birth, observedAt: review()?.observedAt, etag }
    if (dialog === "goal" && complete()) void updateReview()
    autoAnswer.set(observedGoal?.config?.auto_answer_enabled === true)
    observedLoop = loop()
    task.set(dialog === "goal" ? (observedGoal?.objective ?? "") : (observedLoop?.prompt ?? ""))
    if (dialog === "goal")
      mode.set(
        observedGoal && !observedGoal.enabled
          ? "paused"
          : observedGoal?.config?.auto_continue_enabled
            ? "auto"
            : "manual",
      )
    else {
      mode.set(observedLoop?.mode === "adaptive" ? "adaptive" : "fixed")
      minutes.set(String((observedLoop?.interval_seconds ?? 300) / 60))
    }
    visible.set(dialog)
  }
  async function resumeCommand(text: string) {
    const checkpoint = goal()
    if (complete() && !canResume()) await updateReview()
    if (!active() || locked() || visible() || text !== c.draft() || !noExtras()) return
    if (!canResume() || checkpoint !== goal()) {
      c.notice.set("当前目标没有可恢复的检查点。")
      return
    }
    open(resumeDialog(), text)
  }
  effect(() => {
    const request = c.command?.()
    if (!request) return
    untracked(() => {
      c.command?.set(null)
      if (!active() || locked() || visible() || request.text !== c.draft() || !noExtras()) return
      const text = request.text.trim()
      if (/^\/goal(?:\s|$)/i.test(text)) {
        const arg = text.slice(5).trim().toLowerCase()
        if (arg === "resume") {
          void resumeCommand(request.text)
        } else if (!arg || arg === "status" || (!goal() && ["on", "enable", "enabled"].includes(arg)))
          open("goal", request.text)
        else {
          const kind: GoalCommand = ["off", "disable", "disabled"].includes(arg)
            ? "off"
            : ["clear", "reset"].includes(arg)
              ? "clear"
              : ["on", "enable", "enabled"].includes(arg)
                ? "on"
                : "set_prompt"
          open(kind, request.text)
        }
        return
      }
      const command = parseSessionLoopCommand(text)
      if (!supported() || failed()) {
        c.notice.set("当前无法核实循环功能，请稍后再试。")
        return
      }
      if (command === "natural" || command === "invalid" || !command) {
        c.notice.set("请输入循环任务，例如 /loop 5m 检查进度，或使用 /loop status、stop、resume。")
        return
      }
      if (command.action === "status") {
        void update()
        open("status", request.text)
        return
      }
      if (command.action === "stop" || command.action === "resume") {
        if (command.action === "stop" ? loop()?.state !== "scheduled" : loop()?.state !== "paused") {
          c.notice.set("当前循环状态不支持此操作。")
          return
        }
        open(command.action, request.text)
      } else if ("prompt" in command) {
        if (loop()?.state === "scheduled" || loop()?.state === "paused") {
          c.notice.set("请先停止已有循环。")
          return
        }
        open("loop", request.text)
        mode.set(command.action === "start" ? "fixed" : "adaptive")
        task.set(command.prompt)
        if (command.action === "start") minutes.set(String(command.interval_seconds / 60))
      }
    })
  })
  const valid = () => {
    if (locked() || (sourceDraft() && (sourceDraft() !== c.draft() || !noExtras()))) return false
    switch (visible()) {
      case "resume-goal":
      case "reverify-goal":
        return (
          canResume() &&
          binding.birth === info()?.birth &&
          binding.created === created() &&
          (!complete() || binding.etag === info()?.etag) &&
          JSON.stringify(observedGoal) === JSON.stringify(goal())
        )
      case "goal":
        return validRevision(etag) && !!task().trim()
      case "loop":
        return (
          !failed() &&
          !!task().trim() &&
          (mode() === "adaptive" ||
            (/^\d+(?:\.\d+)?$/.test(minutes()) &&
              Number(minutes()) >= 1 &&
              Number(minutes()) <= 1440 &&
              Number.isInteger(Number(minutes()) * 60)))
        )
      default:
        return true
    }
  }
  function confirm() {
    const dialog = visible()
    if (!dialog || !valid()) return
    const birth = info()?.birth
    const text = sourceDraft()
    visible.set(null)
    if (dialog === "status") {
      if (text && c.draft() === text) c.draft.set("")
      return
    }
    void write(async () => {
      if (dialog === "goal") {
        if (!etag) throw Error()
        await api.saveGoal(
          observedGoal,
          task().trim(),
          mode() !== "paused",
          mode() === "auto" || (mode() === "paused" && observedGoal?.config?.auto_continue_enabled === true),
          autoAnswer(),
          etag,
          birth,
        )
      } else if (dialog === "on" || dialog === "off" || dialog === "clear" || dialog === "set_prompt") {
        if (!pendingGoal || pendingGoal.text !== text) pendingGoal = { text, id: crypto.randomUUID() }
        await api.configureGoal(observedGoal, dialog, "/goal " + text.trim().slice(5).trim(), pendingGoal.id, birth)
        pendingGoal = undefined
      } else if (dialog === "resume-goal" || dialog === "reverify-goal") {
        const resumed = await api.resumeGoal(observedGoal, binding)
        if (active() && !resumed) c.notice.set("交付证据已更新，无需继续运行。")
      } else {
        if (JSON.stringify(observedLoop) !== JSON.stringify(await api.loop())) throw Error()
        const command: SessionLoopCommand =
          dialog !== "loop"
            ? { action: dialog }
            : mode() === "adaptive"
              ? { action: "start_adaptive", prompt: task().trim() }
              : { action: "start", prompt: task().trim(), interval_seconds: Number(minutes()) * 60 }
        const result = await api.loop(command, birth)
        if (active()) loop.set(result)
      }
      if (active() && text === c.draft() && noExtras()) c.draft.set("")
    })
  }
  const loopLabel = () => {
    const item = loop()
    if (!item) return "创建循环"
    if (item.state === "scheduled" && item.last_run_status === "running") return "循环 · 运行中"
    return (
      "循环 · " +
      loopStates[item.state] +
      (item.state === "scheduled" && item.next_fire_at ? " · 下次 " + new Date(item.next_fire_at).toLocaleString() : "")
    )
  }
  const controls = {
    goalDisabled: () => locked() || !validRevision(info()?.etag ?? null),
    loopDisabled: () => locked() || !supported() || failed(),
    goal: () => {
      if (!controls.goalDisabled()) open("goal")
    },
    loop: () => {
      if (!controls.loopDisabled())
        open(loop()?.state === "scheduled" ? "stop" : loop()?.state === "paused" ? "resume" : "loop")
    },
    loopTitle: () => (loop() ? loopLabel() : supported() ? "隔一段时间，重复做同一件事" : "当前无法核实循环功能"),
  }
  c.automation?.set(controls)
  cleanup(() => {
    if (c.automation?.() === controls) c.automation.set(null)
  })
  function ReviewSummary() {
    const guardian = () => review()?.guardian
    return (
      <>
        <If when={complete() && goal()?.enabled && !!review()}>
          <Text class="text-xs text-muted-foreground">
            {review()?.needsReverification === true
              ? "交付证据 · 需要重新验证"
              : review()?.needsReverification === false
                ? "交付证据 · 无需重新验证"
                : "交付证据 · 暂无法核实"}
          </Text>
        </If>
        <If when={!!guardian()}>
          <Text class="text-xs text-muted-foreground">
            {"Guardian 最近评审 · " +
              (guardian()?.verdict === "approved" ? "通过" : "未通过") +
              " · " +
              guardian()?.findingCount +
              " 个问题"}
          </Text>
        </If>
      </>
    )
  }
  return (
    <View class="items-end gap-1">
      <ReviewSummary />
      <View class="flex-row flex-wrap items-center justify-end gap-2">
        <If when={!!goal() || (expanded() && !locked() && validRevision(info()?.etag ?? null))}>
          <Button
            id="goal-edit"
            label={goalLabel(goal())}
            compact
            disabled={locked() || !validRevision(info()?.etag ?? null)}
            onPress={() => open("goal")}
          />
          <If when={canResume()}>
            <Button
              id="goal-resume"
              label={labels[resumeDialog()]}
              compact
              disabled={locked()}
              onPress={() => open(resumeDialog())}
            />
          </If>
        </If>
        <If when={supported() && !failed() && (!!loop() || (expanded() && !locked()))}>
          <Button
            id="loop-edit"
            label={loopLabel()}
            compact
            disabled={locked()}
            onPress={() =>
              open(loop()?.state === "scheduled" ? "stop" : loop()?.state === "paused" ? "resume" : "loop")
            }
          />
        </If>
        <If when={failed() && supported()}>
          <Button id="loop-refresh" label="重试读取循环" compact onPress={refresh} />
        </If>
      </View>
      <If when={!!visible()}>
        <Modal
          title={labels[visible()!]}
          action={visible() === "status" ? "完成" : visible() === "goal" ? "保存" : labels[visible()!]}
          danger={visible() === "stop" || visible() === "clear"}
          disabled={!valid()}
          cancel={() => visible.set(null)}
          confirm={confirm}
        >
          <If when={visible() === "status"}>
            <Text class="text-sm text-foreground">
              {loop() ? loopLabel() + "\n" + (loop()?.prompt ?? "") : "当前未设置循环。"}
            </Text>
          </If>
          <If when={visible() === "on" || visible() === "off" || visible() === "clear" || visible() === "set_prompt"}>
            <Text class="text-sm text-foreground">
              {visible() === "on"
                ? "将开启自动回答和自动继续，可能产生额外的模型费用。"
                : visible() === "clear"
                  ? "清除此会话的目标配置，无法撤销。"
                  : visible() === "off"
                    ? "暂停目标并关闭自动回答和自动继续。"
                    : "将立即执行目标，允许自动回答和自动继续，可能产生额外的模型费用。"}
            </Text>
            <Text class="text-sm text-muted-foreground">
              {visible() === "set_prompt" ? sourceDraft().trim().slice(5).trim() : goal()?.objective}
            </Text>
          </If>
          <If when={visible() === "goal"}>
            <ReviewSummary />
            <Text class="text-sm text-foreground">目标描述</Text>
            <Input
              testID="goal-text"
              class={field}
              value={task()}
              onChange={(e) => task.set(e.value)}
              accessibilityLabel="目标描述"
              placeholder="完成后应达到什么效果？"
            />
            <SelectField
              id="goal-mode"
              label="目标模式"
              options={[
                { value: "manual", label: "开启目标，手动继续" },
                { value: "auto", label: "开启目标，自动继续" },
                { value: "paused", label: "暂停目标" },
              ]}
              value={mode()}
              onChange={(v) => mode.set(v)}
            />
            <SelectField
              id="goal-answer-mode"
              label="澄清问题"
              options={[
                { value: "manual", label: "由我回答澄清问题" },
                { value: "auto", label: "允许模型自动回答澄清问题" },
              ]}
              value={autoAnswer() ? "auto" : "manual"}
              onChange={(v) => autoAnswer.set(v === "auto")}
            />
            <Text class="text-xs text-muted-foreground">
              {mode() === "auto"
                ? "允许 Bamboo 在目标未完成时自动发起后续运行，可能产生额外的模型费用。"
                : "保存后可通过发送消息继续。关闭自动继续也会关闭重启恢复与自动恢复。"}
            </Text>
            <If when={!!goal()?.last}>
              <Text class="text-sm text-muted-foreground">{goal()?.last}</Text>
            </If>
          </If>
          <If when={visible() === "resume-goal" || visible() === "reverify-goal"}>
            <Text class="text-sm text-foreground">
              {(visible() === "reverify-goal"
                ? "上次目标评估已完成。将开始新的运行，重新验证交付证据，可能产生模型费用。"
                : "将按当前目标开始新的运行。") +
                "\n" +
                (observedGoal?.objective ?? "")}
            </Text>
          </If>
          <If when={visible() === "loop"}>
            <Input
              testID="loop-text"
              class={field}
              value={task()}
              onChange={(e) => task.set(e.value)}
              accessibilityLabel="循环任务"
              placeholder="每次运行要执行的任务"
            />
            <SelectField
              id="loop-mode"
              label="循环模式"
              options={[
                { value: "fixed", label: "固定间隔" },
                { value: "adaptive", label: "由模型决定间隔" },
              ]}
              value={mode()}
              onChange={(v) => mode.set(v)}
            />
            <If when={mode() === "fixed"}>
              <Text class="text-sm text-foreground">间隔（1 至 1440 分钟）</Text>
              <Input
                testID="loop-interval"
                class={field}
                value={minutes()}
                onChange={(e) => minutes.set(e.value)}
                accessibilityLabel="间隔分钟数"
              />
            </If>
            <Text class="text-xs text-muted-foreground">循环会在后台重复执行任务，可能产生额外的模型费用。</Text>
          </If>
          <If when={visible() === "resume" || visible() === "stop"}>
            <Text class="text-sm text-foreground">
              {(visible() === "stop" ? "停止此循环，不再安排后续运行。" : "恢复此循环，允许自动执行任务。") +
                "\n" +
                (loop()?.prompt ?? "")}
            </Text>
          </If>
        </Modal>
      </If>
    </View>
  )
}
