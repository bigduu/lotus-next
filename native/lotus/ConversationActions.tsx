import { exceedsChatLimit } from "../../src/lib/chatImagePolicy"
import { canClear, withdrawalScope, withdrawalSubject } from "./QueueWithdrawal"
import { localize as l, text as tr } from "./preferences"
import { nativeProfileScope } from "./ProfileIdentity"
import { Button, Modal, SelectField, TextField } from "../lotus-kit"
import { cleanup, computed, effect, signal, untracked, Text, View } from "nsh"
import { Attachments, Reasoning, ToolCard } from "./HistoryCards"
import type { InteractiveConversation } from "./ChatView"
import {
  sessionActions,
  childKey,
  hiddenChild,
  type Choice,
  type Timing,
  type ChildRequest,
  type Question,
  type Guidance,
} from "./SessionActions"
import { matchesLifetime, type SessionSnapshot } from "./BambooSession"
import { childApprovalHints } from "./ActorScope"
import { SessionAutomation } from "./SessionAutomation"

type Details = SessionSnapshot & { birth?: string; planStatus?: string; executionAllowed?: boolean }
function context(c: InteractiveConversation) {
  const target = { base: c.base(), session: c.selected() }
  const info = () => c.info() as Details | null
  const birth = info()?.birth
  let alive = true
  cleanup(() => {
    alive = false
  })
  const active = () =>
    alive && c.sessionAccess?.() !== false && c.base() === target.base && c.selected() === target.session &&
    (!birth || birth === info()?.birth)
  const api = sessionActions(target, active)
  const revision = signal(0),
    error = signal("")
  const refresh = () => {
    if (active()) {
      revision.update((v) => v + 1)
      c.refreshCurrent?.()
    }
  }
  const disabled = () => c.busy() || c.connecting() || !active() || info()?.executionAllowed !== true
  async function write(fn: () => Promise<void>) {
    if (disabled()) return
    error.set("")
    c.busy.set(true)
    try {
      await fn()
    } catch {
      if (active()) error.set("操作未确认，请核对最新状态后再试。")
    } finally {
      c.busy.set(false)
      refresh()
    }
  }
  const changed = computed(() => [revision(), c.running(), info()?.waiting, c.lines().activity?.revision].join("/"))
  const approvalsChanged = computed(() =>
    [revision(), c.online?.(), c.lines().activity?.approvalRevision ?? 0].join("/"),
  )
  return { c, target, active, info, api, disabled, refresh, write, error, changed, approvalsChanged }
}
export type ActionContext = ReturnType<typeof context>
const labels = { allow_once: "允许一次", allow_session: "本会话允许", deny_once: "拒绝" }
type Approval = { question: Question; decision: Choice } | { child: ChildRequest; approved: boolean }
const planLabels: Record<string, string> = {
  exploring: "正在调研",
  designing: "正在设计",
  reviewing: "正在检查",
  finalizing: "正在整理",
  awaiting_approval: "等待审批",
}
function Questions(props: { ctx: ActionContext }) {
  const { info, c, active, api, disabled, write, changed, refresh } = props.ctx
  const pending = signal<Question | null>(null),
    draft = signal(""),
    confirmation = signal<Approval | null>(null),
    children = signal<ChildRequest[]>([]),
    unavailable = signal(false),
    failed = signal(false)
  const submitted = new Set<string>()
  const waiting = () => info()?.waiting || info()?.planStatus === "awaiting_approval"
  const hints = childApprovalHints(c)
  const submittedChildren = new Set<string>()
  let childEpoch = 0, childVisit = 0, childScope = ""
  effect(() => {
    props.ctx.approvalsChanged()
    const scope = hints.scope(), version = ++childEpoch
    untracked(() => {
      if (childScope !== scope) {
        childScope = scope
        childVisit++
        hints.clear()
        submittedChildren.clear()
        children.set([])
        unavailable.set(false)
        const open = confirmation()
        if (open && "child" in open) confirmation.set(null)
      }
      if (!scope || !active()) return
      // An older response cannot restore a resolved approval after a stream
      // update. No event carries sufficient authority to approve on its own.
      void api
        .children()
        .then((items) => {
          if (!active() || version !== childEpoch || scope !== hints.scope()) return
          const open = confirmation()
          if (open && "child" in open && !items.some((x) => JSON.stringify(x) === JSON.stringify(open.child)))
            confirmation.set(null)
          unavailable.set(false)
          const pending = items.filter((x) => !submittedChildren.has(JSON.stringify(x)))
          children.set(pending)
          hints.publish(scope, pending)
        })
        .catch(() => {
          if (!active() || version !== childEpoch || scope !== hints.scope()) return
          hints.clear()
          const open = confirmation()
          if (open && "child" in open) confirmation.set(null)
          if (children().length || c.lines().activity?.approvalRevision) unavailable.set(true)
          children.set([])
        })
    })
  })
  let epoch = 0
  effect(() => {
    changed()
    const version = ++epoch
    if (!waiting() && !untracked(() => c.lines().activity?.revision)) {
      pending.set(null)
      const open = untracked(confirmation)
      if (open && "question" in open) confirmation.set(null)
      return
    }
    untracked(() => {
      if (!active()) return
      void api
        .pending(info()?.workspace)
        .then((question) => {
          if (!active() || version !== epoch) return
          failed.set(false)
          if (question && submitted.has(JSON.stringify(question))) question = null
          if (JSON.stringify(question) !== JSON.stringify(pending())) {
            pending.set(question)
            draft.set("")
            const open = confirmation()
            if (open && "question" in open) confirmation.set(null)
          }
        })
        .catch(() => {
          if (active() && version === epoch) {
            pending.set(null)
            failed.set(true)
          }
        })
    })
  })
  function answer(q: Question, value: string) {
    void write(async () => {
      const resumed = await api.answer(q, value, info()?.birth)
      if (active()) {
        submitted.add(JSON.stringify(q))
        pending.set(null)
        draft.set("")
        if (!resumed) c.notice.set("已提交回复，尚未确认恢复运行。")
      }
    })
  }
  function confirm() {
    const item = confirmation()
    if (!item) return
    confirmation.set(null)
    if ("question" in item && pending() === item.question) answer(item.question, item.decision)
    else if ("child" in item && children().some((x) => JSON.stringify(x) === JSON.stringify(item.child))) {
      const visit = childVisit
      const current = () => active() && visit === childVisit && childScope === hints.scope()
      // Revalidate the visit after the preflight reads and before any decision.
      const actions = sessionActions(props.ctx.target, current)
      void write(async () => {
        await actions.child(item.child, item.approved, info()?.birth)
        if (current()) {
          submittedChildren.add(JSON.stringify(item.child))
          children.update((items) => items.filter((x) => childKey(x) !== childKey(item.child)))
          hints.publish(childScope, children())
        }
      })
    }
  }
  function childDescription(item: ChildRequest) {
    const details = hiddenChild(item)
      ? ["敏感操作详情已隐藏，仅可拒绝。"]
      : [item.tool, item.permission, "授权资源 · " + item.resource]
    return ["子任务 · " + item.session + " · 第 " + item.attempt + " 次尝试", ...details].join("\n")
  }
  function description() {
    const item = confirmation()
    if (!item) return ""
    if ("child" in item) return childDescription(item.child)
    const p = item.question.permission
    return [
      p?.tool,
      p?.operation,
      p?.workdir ? "工作目录 · " + p.workdir : "",
      p?.resource ? "授权资源 · " + p.resource : "",
      item.decision === "allow_session" ? "本会话中与该资源完全匹配的后续请求将获准执行。" : "",
    ]
      .filter(Boolean)
      .join("\n")
  }
  function action() {
    const item = confirmation()
    return !item ? "确认" : "child" in item ? (item.approved ? "允许一次" : "拒绝") : labels[item.decision]
  }
  return (
    <View class="gap-2">
      <If when={!!info()?.planStatus && !!planLabels[info()!.planStatus!]}>
        <Text class="text-sm font-medium text-foreground">{"计划 · " + planLabels[info()!.planStatus!]}</Text>
      </If>
      <If when={!!waiting() && !pending()}>
        <View class="flex-row flex-wrap items-center gap-2">
          <Text class="text-sm text-muted-foreground">
            {failed()
              ? "无法读取待处理请求"
              : info()?.planStatus === "awaiting_approval"
                ? "尚未收到可提交的审批请求"
                : "等待用户回复"}
          </Text>
          <Button id="check-request" compact label="重新读取" onPress={refresh} />
        </View>
      </If>
      <Each of={pending() ? [pending()!] : []} key={(q) => JSON.stringify(q)}>
        {(q) => (
          <View class="gap-3 rounded-xl border border-border bg-card p-4">
            <Text class="text-sm font-semibold text-foreground">{q().question}</Text>
            <If
              when={!!q().permission}
              else={
                <View class="gap-2">
                  <View class="flex-row flex-wrap gap-2">
                    <Each of={q().options} key={(_opt, i) => i}>
                      {(option, i) => (
                        <Button
                          compact
                          id={"answer-" + i()}
                          label={option()}
                          disabled={disabled()}
                          onPress={() => answer(q(), option())}
                        />
                      )}
                    </Each>
                  </View>
                  <If when={q().custom}>
                    <TextField
                      testID="custom-answer"
                      variant="compact"
                      class="w-full"
                      accessibilityLabel="自定义回复"
                      placeholder="输入回复"
                      value={draft()}
                      readonly={c.busy()}
                      onChange={(e) => draft.set(e.value)}
                    />
                    <View class="items-end">
                      <Button
                        id="answer-custom"
                        variant="primary"
                        compact
                        label="提交回复"
                        disabled={disabled() || !draft().trim()}
                        onPress={() => answer(q(), draft())}
                      />
                    </View>
                  </If>
                </View>
              }
            >
              <View selectable class="gap-2">
                <Text class="text-sm text-foreground">{q().permission?.tool}</Text>
                <Text class="font-mono text-xs text-foreground">{q().permission?.operation}</Text>
                <If when={!!q().permission?.workdir}>
                  <Text class="text-xs text-muted-foreground">{"工作目录 · " + q().permission?.workdir}</Text>
                </If>
                <If when={!!q().permission?.resource}>
                  <Text class="text-xs text-muted-foreground">{"授权资源 · " + q().permission?.resource}</Text>
                </If>
              </View>
              <View class="flex-row flex-wrap gap-2">
                <Each of={q().permission?.choices ?? []} key={(v) => v}>
                  {(choice) => (
                    <Button
                      id={"permission-" + choice()}
                      label={labels[choice()]}
                      compact
                      disabled={disabled()}
                      onPress={() => confirmation.set({ question: q(), decision: choice() })}
                    />
                  )}
                </Each>
              </View>
            </If>
          </View>
        )}
      </Each>
      <If when={unavailable()}>
        <View class="flex-row items-center gap-2">
          <Text class="text-sm text-muted-foreground">无法读取子任务审批</Text>
          <Button id="check-children" compact label="重新读取" onPress={refresh} />
        </View>
      </If>
      <Each of={children()} key={childKey}>
        {(child) => (
          <View class="gap-2 rounded-xl border border-border bg-card p-3">
            <Text class="text-sm font-medium text-foreground">子任务审批</Text>
            <Text class="text-xs text-muted-foreground">{childDescription(child())}</Text>
            <View class="flex-row gap-2">
              <Button
                id={"approve-" + childKey(child())}
                label="允许一次"
                compact
                disabled={disabled() || hiddenChild(child())}
                onPress={() => confirmation.set({ child: child(), approved: true })}
              />
              <Button
                id={"decline-" + childKey(child())}
                label="拒绝"
                compact
                disabled={disabled()}
                onPress={() => confirmation.set({ child: child(), approved: false })}
              />
            </View>
          </View>
        )}
      </Each>
      <If when={!!confirmation()}>
        <Modal
          title="确认审批决定"
          description={description()}
          action={action()}
          disabled={disabled()}
          cancel={() => confirmation.set(null)}
          confirm={confirm}
        />
      </If>
    </View>
  )
}
const retries = new WeakMap<InteractiveConversation, Map<string, { id: string; signature: string }>>()
function GuidancePanel(props: { ctx: ActionContext }) {
  const { c, info, active, api, disabled, write, refresh, changed, target } = props.ctx
  const extras = () =>
    Boolean(
      c.workReference?.() || c.supervisor?.blocked() ||
      c.photoOffer?.() ||
      c.files?.items().length ||
      c.files?.pending() ||
      c.prompt?.() ||
      c.skillIds?.().length ||
      /^\/(?:goal|loop|side|compact|workflow)(?:\s|$)/i.test(c.draft().trim()),
    )
  const cache = retries.get(c) ?? new Map<string, { id: string; signature: string }>()
  retries.set(c, cache)
  const key = JSON.stringify([target, info()?.birth, info()?.created])
  const mode = signal<Timing>("after_round"),
    queued = signal<(Guidance & { awaitingRead?: true })[]>([]),
    failed = signal(false),
    accepted = signal<Guidance[]>([])
  const saved = computed(() => c.lines().history)
  effect(() => {
    const history = saved()
    untracked(() => {
      if (!accepted().length) return
      const delivered = new Set(history.filter((m) => m.role === "user").map((m) => m.id))
      accepted.update((items) => items.filter((m) => !delivered.has(m.id)))
    })
  })
  const visible = computed(() => {
    const received = new Set(
      c
        .rows()
        .filter((m) => m.role === "user")
        .map((m) => m.id),
    )
    const pending = queued()
    return [
      ...pending,
      ...accepted().filter(
        (item) => !pending.some((m) => m.id === item.id) && !received.has(item.id) && item.mode === "after_round",
      ),
    ]
  })
  const canGuide = () => c.running() && !info()?.waiting && !c.supervisor?.pending() &&
    !(c.supervisor?.channel.state() && (info()?.mode === "ultra" || c.workReference?.()))
  const scope = () => c.owner?.() && !c.routingStale?.() ? withdrawalScope(info()) : undefined
  const binding = () => ({
    scope: scope(), subject: withdrawalSubject(info()), profile: nativeProfileScope(target.base), service: c.capabilities?.(),
  })
  const observed = signal<ReturnType<typeof binding> | undefined>(undefined)
  function sameVisit(seen: ReturnType<typeof binding>) {
    return !c.connecting() && seen.profile === nativeProfileScope(target.base) &&
      seen.service === c.capabilities?.()
  }
  function matches(seen = observed()) {
    return !!seen?.scope && active() && sameVisit(seen) && seen.scope === scope()
  }
  const result = signal<{ remaining: number; uncertain: number } | undefined>(undefined)
  function consistentWithDraft(item: Guidance) {
    const saved = c.retention?.current()?.value
    if (saved?.delivery?.id !== item.id) return true
    // A retained upload contains bytes. The queue contains server references.
    // Equal list lengths do not establish that they identify the same upload.
    return saved.delivery.guidance === item.mode && saved.content.text === item.text &&
      !saved.content.images.length && !item.images.length
  }
  // POST confirms acceptance, not the queue timestamp or attachment references.
  // A legacy GET without a timestamp is still a server row for single withdrawal.
  const serverRows = computed(() => queued().filter(item => !item.awaitingRead))
  const canWithdraw = (item: Guidance) => serverRows().includes(item) && !item.incomplete &&
    !item.images.some(src => src.startsWith("data:"))
  const candidates = computed(() => serverRows().filter(item => canClear(item) && consistentWithDraft(item)))
  let epoch = 0, clearing = false
  // On remount wait for a previous panel's write before reading the queue.
  let pendingOnMount = untracked(() => c.busy())
  effect(() => {
    changed()
    if (pendingOnMount && c.busy()) return
    pendingOnMount = false
    const identity = binding()
    const version = ++epoch
    untracked(() => {
      if (!active() || clearing) return
      void api
        .queue()
        .then((items) => {
          if (active() && version === epoch) {
            observed.set(identity)
            queued.set(items)
            failed.set(false)
            // Queue visibility alone cannot prove activation. Keep an ambiguous retry ID.
          }
        })
        .catch(() => {
          if (active() && version === epoch) failed.set(true)
        })
    })
  })
  function signature() {
    return JSON.stringify([c.draft(), mode(), c.images?.items().map((i) => i.id) ?? []])
  }
  // Guidance has no atomic expected_root_mode precondition. A filled draft
  // needs ordinary chat admission. A saved activation retry is already bound
  // to the original guidance ID, timing and bytes by retention.blocksSend.
  const deferDraft = () => {
    const saved = c.retention?.current()
    return (c.protectedDraft?.() && !saved?.value.delivery?.guidance) ||
      (!!saved && !c.retention.memoryOnly(saved) && (!info()?.expectedRootMode || info()?.mode !== "standard"))
  }
  const ready = () =>
    canGuide() &&
    !deferDraft() &&
    !c.executionBlocked?.() &&
    !disabled() &&
    !failed() &&
    !c.retention?.blocksSend(mode()) &&
    !c.imageStatus?.()?.blocked &&
    !extras() &&
    !c.images?.loading() &&
    !!(c.draft().trim() || c.images?.items().length)
  function queueVisit() {
    const visit = c.captureVisit?.() ?? active
    return () => visit() && !c.connecting() && c.base() === target.base && c.selected() === target.session
  }
  function enqueue() {
    if (!ready()) return
    const sig = signature(),
      previous = c.retention?.scope() ? undefined : cache.get(key)
    const images = (c.images?.items() ?? []).map(({ name, base64, type, size }) => ({ name, base64, type, size }))
    const item = {
      text: c.draft(),
      mode: mode(),
      id: c.retention?.current()?.value.delivery?.id ?? (previous?.signature === sig ? previous.id : crypto.randomUUID()),
      images,
    }
    if (exceedsChatLimit(item)) {
      c.notice.set(tr("image_request_rejected"))
      return
    }
    const seen = info()
    if (!seen) return
    const sameVisit = queueVisit()
    // The transcript can disappear after POST. Only its original, still
    // identifiable conversation may consume that specific receipt.
    const receiving = () => {
      const live = info()
      return sameVisit() && live?.executionAllowed === true && matchesLifetime(seen, live) &&
        (active() || !!(seen.birth && seen.created))
    }
    const client = sessionActions(target, () => active() && receiving(), receiving)
    const saved = c.retention?.current()
    const retained = saved && !c.retention.memoryOnly(saved) ? seen : undefined
    const destination = saved && c.retention.guidanceTarget()
    const current = () => active() && receiving() && canGuide() && !c.executionBlocked?.() &&
      signature() === sig && !extras() && (!saved || destination === c.retention.guidanceTarget())
    void write(async () => {
      if (!current()) throw Error()
      const dispatch = await client.prepareGuidance(item, seen.birth, retained, seen.created)
      const photos = images.length ? await c.checkImages("guidance") : undefined
      if (images.length && !photos) return
      if (!current() || deferDraft() || c.retention?.current() !== saved) throw Error()
      cache.set(key, { id: item.id, signature: sig })
      const held = await c.retention?.begin(item.id, undefined, item.mode)
      if (!current() || (saved && !held) || (photos && !photos.current())) throw Error()
      try {
        await dispatch()
      } catch (error) {
        if (!sameVisit()) return
        if (active()) throw error
        c.notice?.set(tr("desktop_still_unknown"))
        return
      }
      if (!receiving()) return
      if (held) await c.retention.accepted(held)
      if (!receiving()) return
      if (cache.get(key)?.id === item.id) cache.delete(key)
      if (sig === signature() && !extras()) {
        c.draft.set("")
        c.images?.replace([])
      }
      if (active()) {
        const visible = { ...item, images: images.map((file) => "data:" + file.type + ";base64," + file.base64) }
        if (item.mode === "after_round") accepted.update((items) => [...items.slice(-7), visible])
        ++epoch
        queued.update((items) => [...items.filter((m) => m.id !== item.id), { ...visible, awaitingRead: true }])
      }
    })
  }
  function rememberRemoval(item: Guidance) {
    c.withdrawals?.hold(item)
    if (cache.get(key)?.id === item.id) cache.delete(key)
    if (!active()) return
    queued.update(items => items.filter(m => m.id !== item.id))
    accepted.update(items => items.filter(m => m.id !== item.id))
  }
  async function retire(removed: Guidance[]) {
    const held = c.retention?.current()
    const attempt = held?.value.delivery
    if (held && attempt?.guidance && removed.some(item => item.id === attempt.id && consistentWithDraft(item)))
      await c.retention.accepted(held)
  }
  const checkWithdrawal = () => l("撤回结果待核对，未自动重试。", "Check the withdrawal status. No automatic retries.",
    "撤回結果待核對，未自動重試。", "取り消し結果を確認してください。自動再試行は行いません。",
    "Vérifiez le retrait. Aucun nouvel essai automatique.", "वापसी की स्थिति जाँचें। अपने आप दोबारा प्रयास नहीं होगा।")
  // A DELETE sent from a split pane can finish after its transcript unmounts.
  // New requests require the visible panel. Only the terminal acknowledgement
  // belongs to the surviving conversation and its original login.
  function withdrawal() {
    const seen = info()
    const visit = queueVisit()
    const witness = () => info() ?? c.interruptedSession?.()
    const receiving = () => {
      const latest = witness()
      return visit() && !!seen?.birth && latest?.executionAllowed === true && matchesLifetime(seen, latest)
    }
    return { seen, witness, receiving, client: sessionActions(target, () => active() && !!info() && receiving(), receiving) }
  }
  function withdraw(item: Guidance) {
    if (!canWithdraw(item) || failed()) return
    void write(async () => {
      const { seen, receiving, client } = withdrawal()
      const held = c.retention?.current()
      const removed = await client.withdraw(item, seen?.birth, seen?.created).catch(error => {
        if (!active() && receiving()) c.notice.set(checkWithdrawal())
        throw error
      })
      if (!receiving()) return
      rememberRemoval(removed)
      if (held && c.retention.current() === held) await retire([removed])
    })
  }
  const canClearQueue = () => !disabled() && !failed() && !clearing && !!c.withdrawals &&
    !c.withdrawals.reading() && !c.retention?.busy() && matches() && !!candidates().length
  function clearQueue() {
    const seen = observed(), identity = seen?.scope
    if (!seen?.subject || !identity || !canClearQueue()) return
    const rows = candidates(), revision = c.retention?.current()?.value.revision
    const sameDraft = () => c.retention?.current()?.value.revision === revision
    const current = () => matches(seen) && sameDraft()
    const wave = withdrawal()
    const receiving = () => wave.receiving() && sameVisit(seen) && !!c.owner?.() &&
      seen.subject === withdrawalSubject(wave.witness())
    void write(async () => {
      clearing = true
      ++epoch
      result.set(undefined)
      const confirmed: Guidance[] = []
      try {
        const report = await wave.client.clearQueue(rows, identity, current, receiving, item => {
          confirmed.push(item)
          rememberRemoval(item)
        })
        if (active()) {
          result.set(report)
          // Replacing a recycled session remounts this panel. Carry over only
          // the neutral warning, never the withdrawn text or recovery state.
          if (report.changed) c.notice.set(tr("session_delete_selection_changed"))
        } else if (receiving() && report.remaining) {
          c.notice.set(report.uncertain ? checkWithdrawal() :
            tr("queue_clear_incomplete").replace("{{count}}", String(report.remaining)))
        }
        if (receiving() && sameDraft()) await retire(confirmed)
      } finally {
        clearing = false
      }
    })
  }
  return (
    <View class="gap-2">
      <Each of={visible()} key={(item) => item.id}>
        {(item) => (
          <View class="self-end gap-2 rounded-xl border border-border bg-card px-3 py-2" style={{ maxWidth: "85%" }}>
            <If when={!c.rows().some((r) => r.role === "user" && r.id === item().id)}>
              <If when={!!item().images.length}>
                <Attachments images={item().images} />
              </If>
              <Text class="text-sm text-foreground">{item().text}</Text>
            </If>
            <View class="flex-row flex-wrap items-center justify-end gap-2">
              <Text class="text-xs text-muted-foreground">
                {item().mode === "after_run"
                  ? "运行结束后发送"
                  : queued().some((m) => m.id === item().id)
                    ? "本轮结束后补充"
                    : "已发送"}
              </Text>
              <If when={canWithdraw(item())}>
                <Button
                  id={"withdraw-" + item().id}
                  label="撤回"
                  compact
                  disabled={disabled() || failed() || !info()?.birth}
                  onPress={() => withdraw(item())}
                />
              </If>
            </View>
          </View>
        )}
      </Each>
      <If when={serverRows().some(item => item.mode === "after_run") && !!c.withdrawals}>
        <View class="flex-row items-center gap-2">
          <Text class="flex-1 text-xs text-muted-foreground">{tr("message_queue_after_run")}</Text>
          <Button id="clear-queue" compact label={tr("clear_pending_queue") + " · " + candidates().length}
            disabled={!canClearQueue()} onPress={clearQueue} />
        </View>
      </If>
      <If when={serverRows().some(item => item.mode === "after_run" && !consistentWithDraft(item))}>
        <Text testID="queue-draft-conflict" class="text-xs text-muted-foreground">
          {l("部分消息无法与本机草稿核对，请单独检查。", "Some messages could not be matched to a local draft. Review them separately.",
            "部分訊息無法與本機草稿核對，請個別檢查。", "端末の下書きと照合できないメッセージは個別に確認してください。",
            "Certains messages ne correspondent pas au brouillon local. Vérifiez-les séparément.",
            "कुछ संदेश स्थानीय ड्राफ़्ट से मेल नहीं खा सके। उनकी अलग से जाँच करें।")}
        </Text>
      </If>
      <If when={!!result()?.remaining}>
        <Text testID="queue-incomplete" class="text-xs text-destructive">
          {tr("queue_clear_incomplete").replace("{{count}}", String(result()?.remaining))}
        </Text>
        <If when={!!result()?.uncertain}>
          <Text testID="queue-unconfirmed" class="text-xs text-destructive">
            {checkWithdrawal()}
          </Text>
        </If>
      </If>
      <If when={canGuide()}>
        <View class="gap-2 rounded-xl border border-border p-3">
          <If when={c.retention?.guidanceChanged()}>
            <Text testID="guide-changed" class="text-xs text-muted-foreground">
              {l("无法核对原发送目标。请先检查消息是否送达。", "The original destination could not be verified. Check delivery first.",
                "無法核對原傳送目標。請先檢查訊息是否送達。", "元の送信先を確認できません。まず配信状況を確認してください。",
                "La destination initiale est incertaine. Vérifiez d’abord si le message a été reçu.",
                "मूल गंतव्य की पुष्टि नहीं हो सकी। पहले देखें कि संदेश पहुँचा या नहीं।")}
            </Text>
          </If>
          <If when={!c.retention?.guidanceChanged() && deferDraft()}>
            <Text testID="guide-wait" class="text-xs text-muted-foreground">
              {l("草稿已保留。请等待运行结束，核对会话后再发送。", "Your draft is intact. When the run ends, review the chat before sending.",
                "草稿已保留。請等候執行結束，核對會話後再傳送。", "下書きを保持しています。実行終了後に会話を確認してから送信してください。",
                "Votre brouillon est conservé. À la fin de l’exécution, vérifiez la conversation avant l’envoi.",
                "आपका ड्राफ़्ट सुरक्षित है। रन पूरा होने पर भेजने से पहले चैट की जाँच करें।")}
            </Text>
          </If>
          <If when={extras()}>
            <Text class="text-xs text-muted-foreground">
              {c.files?.items().length || c.files?.pending()
                ? "文件需在运行结束后发送。"
                : "补充消息仅支持文字和图片。请先移除技能、提示词或命令。"}
            </Text>
          </If>
          <View class="flex-row flex-wrap items-center justify-end gap-2">
            <SelectField
              width={190}
              id="guide-mode"
              label="发送时机"
              disabled={disabled()}
              value={mode()}
              options={[
                { value: "after_round", label: "本轮结束后补充" },
                { value: "after_run", label: "运行结束后发送" },
              ]}
              onChange={(v) => mode.set(v === "after_run" ? "after_run" : "after_round")}
            />
            <Button id="guide-send" label="加入队列" variant="primary" compact disabled={!ready()} onPress={enqueue} />
          </View>
        </View>
      </If>
      <If when={failed() && (canGuide() || !!queued().length)}>
        <Button id="queue-refresh" label="重试读取队列" compact onPress={refresh} />
      </If>
    </View>
  )
}

export function ConversationActions(props: { chat: InteractiveConversation }) {
  // The transcript may stay mounted across a login in another window.
  // Drop the previous account's dialogs and subscriptions as one unit.
  return (
    <If when={props.chat.sessionAccess?.() !== false}>
      <ActiveActions chat={props.chat} />
    </If>
  )
}

function ActiveActions(props: { chat: InteractiveConversation }) {
  const c = props.chat
  const ctx = context(c)
  const tools = computed(() => {
    const seen = new Set(c.rows().flatMap((m) => m.tools?.map((t) => t.id) ?? []))
    return (c.lines().activity?.tools ?? []).filter((t) => !seen.has(t.id))
  })
  return (
    <View class="gap-2">
      <If when={c.running() && !!c.lines().activity?.reasoning}>
        <Reasoning
          target={ctx.target}
          row={{ role: "assistant", id: "live", content: "", created_at: "", reasoning: c.lines().activity?.reasoning }}
        />
      </If>
      <Each of={tools()} key={(t) => t.id}>
        {(tool) => <ToolCard call={tool()} />}
      </Each>
      <Questions ctx={ctx} />
      <GuidancePanel ctx={ctx} />
      <If when={ctx.target.session !== "bamboo-default-supervisor"}>
        <SessionAutomation ctx={ctx} />
      </If>
      <If when={!!ctx.error()}>
        <Text class="text-xs text-destructive">{ctx.error()}</Text>
      </If>
    </View>
  )
}
