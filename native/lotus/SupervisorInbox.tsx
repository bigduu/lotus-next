import { PersonalHome, type PersonalActions } from "./PersonalAssistant"
import { SupervisorDecision, type DecisionHost } from "./SupervisorDecision"
import { nativeProfileScope } from "./ProfileIdentity"
import { ProjectAccount } from "./ProjectAccount"
import { sameAuthorization } from "./Transport"
import { supervisorLabels as labels } from "./SupervisorLabels"
import { cleanup, computed, effect, signal, Text, untracked, View } from "nsh"
import { Button, Card, Modal, typography } from "../lotus-kit"
import { pendingQuestion, sessionActions, type Choice, type Question } from "./SessionActions"
import { ensure, projectClient, safeId, supervisorId, type ProjectClient } from "./ProjectService"

interface Host extends DecisionHost {
  list(): { id: string; has_pending_question?: boolean; created_at?: string; updated_at?: string }[]
  select(id: string): void
  refreshList(): unknown
}

type CardData = {
  session_id: string
  created_at: string
  title: string
  workspace_path?: string
  supervisor_handoff_at?: string
  pending: unknown
}
type Item = Omit<CardData, "pending"> & { key: string; question: Question }
type Decision = { item: Item; choice: Choice }
const decision = (choice: Choice) =>
  ({ allow_once: labels.allowOnce, deny_once: labels.denyOnce, allow_session: labels.allowSession })[choice]

export async function readSupervisorApprovals(api: ProjectClient) {
  await api.owner()
  const { approvals } = await api.call<{ approvals: CardData[] }>("supervisor/default/approvals")
  ensure(Array.isArray(approvals) && approvals.length <= 8)
  const seen = new Map<string, Item>()
  for (const { pending, ...card } of approvals) {
    ensure(
      safeId(card.session_id) &&
        card.session_id !== supervisorId &&
        typeof card.title === "string" &&
        typeof card.created_at === "string" &&
        Number.isFinite(Date.parse(card.created_at)),
    )
    const question = pendingQuestion(card.session_id, pending, card.workspace_path)
    ensure(question?.permission)
    const key = JSON.stringify([card.session_id, card.created_at, question.id, question.permission.generation])
    const item = { ...card, key, question }
    const previous = seen.get(card.session_id)
    if (previous) ensure(JSON.stringify(previous) === JSON.stringify(item))
    seen.set(card.session_id, item)
  }
  return Array.from(seen.values())
}

export function SupervisorInbox(props: { chat: Host; personal?: PersonalActions }) {
  const c = props.chat
  return (
    <Each of={c.selected() === supervisorId && c.base() ? [c.base()] : []} key={base => base}>
      {base => (
        <ProjectAccount origin={base()} id="supervisor-reconnect"
          available={c.owner?.() === true && !c.connecting() && !!c.info()?.created}
          render={() => (
            <Each of={[JSON.stringify([nativeProfileScope(base()), c.info()?.created, c.info()?.birth])]} key={k => k}>
              {() => <Inbox chat={c} personal={props.personal} />}
            </Each>
          )} />
      )}
    </Each>
  )
}

function Inbox(props: { chat: Host; personal?: PersonalActions }) {
  const c = props.chat
  const base = c.base(), account = sameAuthorization(base), profile = nativeProfileScope(base)
  const created = c.info()?.created, birth = c.info()?.birth
  let live = true
  cleanup(() => {
    live = false
  })
  const current = () =>
    live &&
    account() &&
    profile === nativeProfileScope(base) &&
    birth === c.info()?.birth &&
    c.base() === base &&
    c.owner() &&
    !c.connecting() &&
    c.selected() === supervisorId &&
    created === c.info()?.created
  const api = projectClient(base, current)
  const cards = signal<Item[]>([])
  const receipts = signal<{ key: string; text: string; item: Item }[]>([])
  const verifying = signal<Decision | null>(null)
  const error = signal("")
  const busy = signal(false)
  const decisionVisit = signal(0)
  const unavailable = () => busy() || c.busy() || !current()
  const observe = computed(() =>
    JSON.stringify(
      c
        .list()
        .filter((r) => r.has_pending_question)
        .map((r) => [r.id, r.created_at, r.updated_at]),
    ),
  )
  let changed = false
  async function refresh(manual = false) {
    if (!current()) return
    if (busy()) {
      changed = true
      return
    }
    changed = false
    busy.set(true)
    verifying.set(null)
    cards.set([])
    if (error()) decisionVisit.set(0)
    error.set("")
    try {
      const items = await readSupervisorApprovals(api)
      if (!current()) return
      cards.set(items.filter((item) => !receipts().some((r) => r.key === item.key)))
      // Changes to another session's permissions must not restart the work
      // search. An explicit Refresh still requests a complete new decision.
      if (manual || !decisionVisit()) decisionVisit.update(n => n + 1)
    } catch {
      receipts.set([])
      if (current()) error.set(labels.approvalError)
    } finally {
      busy.set(false)
      if (changed) void refresh()
    }
  }
  effect(() => {
    observe()
    untracked(() => void refresh())
  })
  async function open(item: Item) {
    if (unavailable()) return
    busy.set(true)
    try {
      await api.owner()
      const session = await api.pending(item.session_id, item.created_at)
      if (current()) c.select(session)
    } catch {
      receipts.set([])
      cards.set([])
      if (current()) error.set(labels.changed)
    } finally {
      busy.set(false)
      if (changed) void refresh()
    }
  }
  async function decide() {
    const pending = verifying()
    if (!pending || unavailable() || !cards().includes(pending.item)) return
    const { item, choice } = pending
    busy.set(true)
    verifying.set(null)
    try {
      const fresh = (await readSupervisorApprovals(api)).find((entry) => entry.key === item.key)
      ensure(fresh && JSON.stringify(fresh) === JSON.stringify(item))
      const session = await api.pending(item.session_id, item.created_at)
      const actions = sessionActions({ base, session }, current)
      const continued = await actions.answer(item.question, choice, undefined, item.created_at)
      if (!current()) return
      const text =
        (item.title || session) +
        " · " +
        decision(choice) +
        (continued ? " · " + labels.confirmed : " · " + labels.recorded)
      receipts.set([...receipts(), { key: item.key, text, item }].slice(-8))
      cards.set(cards().filter((entry) => entry.key !== item.key))
      void c.refreshList()
      changed = true
    } catch {
      // A missing response is never a reason to resubmit this decision.
      changed = false
      cards.set([])
      receipts.set([])
      error.set(labels.unconfirmed)
    } finally {
      busy.set(false)
      if (changed) void refresh()
    }
  }
  return (
    <View class="gap-2">
      <View class="flex-row flex-wrap items-center justify-between gap-2">
        <Text class={typography.subtitle}>{labels.inbox + " · " + cards().length}</Text>
        <Button
          id="inbox-refresh"
          compact
          label={labels.refresh}
          disabled={unavailable()}
          onPress={() => void refresh(true)}
        />
      </View>
      <Each of={!error() && decisionVisit() ? [decisionVisit()] : []} key={n => n}>
        {() => <SupervisorDecision chat={c} paused={busy()} />}
      </Each>
      <If when={!!props.personal && !busy() && !error() && !cards().length && !receipts().length}>
        <PersonalHome state={props.personal!} />
      </If>
      <If when={!!error()}>
        <Text testID="inbox-error" class="text-sm text-destructive">
          {error()}
        </Text>
      </If>
      <Each of={receipts()} key={(r) => r.key}>
        {(r) => (
          <Card gap={1}>
            <Text testID={"inbox-receipt-" + r().item.session_id} class={typography.subtitle}>
              {r().text}
            </Text>
            <Text class={typography.muted}>{r().item.question.permission?.operation}</Text>
            <Text class="font-mono text-xs text-muted-foreground">{labels.request + " " + r().item.question.id}</Text>
            <Button
              id={"inbox-receipt-open-" + r().item.session_id}
              compact
              label={labels.viewSession}
              disabled={unavailable()}
              onPress={() => void open(r().item)}
            />
          </Card>
        )}
      </Each>
      <Each of={cards()} key={(item) => item.key}>
        {(item) => (
          <Card gap={2}>
            <Text class={typography.subtitle}>{item().title || item().session_id}</Text>
            <Text class={typography.muted}>{item().question.permission?.tool}</Text>
            <If when={!!item().supervisor_handoff_at && Number.isFinite(Date.parse(item().supervisor_handoff_at!))}>
              <Text class={typography.muted}>
                {labels.handoff(new Date(item().supervisor_handoff_at!).toLocaleString())}
              </Text>
            </If>
            <View selectable class="gap-1">
              <Text class="font-mono text-xs text-foreground">{item().question.permission?.operation}</Text>
              <If when={!!item().question.permission?.workdir}>
                <Text class={typography.muted}>{labels.workdir + " · " + item().question.permission?.workdir}</Text>
              </If>
              <If when={!!item().question.permission?.resource}>
                <Text class={typography.muted}>{labels.resource + " · " + item().question.permission?.resource}</Text>
              </If>
            </View>
            <View class="flex-row flex-wrap gap-2">
              <Each of={item().question.permission!.choices} key={(choice) => choice}>
                {(choice) => (
                  <Button
                    id={"inbox-" + item().session_id + "-" + choice()}
                    label={decision(choice())}
                    compact
                    disabled={unavailable()}
                    onPress={() => verifying.set({ item: item(), choice: choice() })}
                  />
                )}
              </Each>
              <Button
                id={"inbox-open-" + item().session_id}
                label={labels.openSession}
                compact
                disabled={unavailable()}
                onPress={() => void open(item())}
              />
            </View>
          </Card>
        )}
      </Each>
      <If when={!!verifying()}>
        <Modal
          title={decision(verifying()!.choice)}
          subject={verifying()!.item.title || verifying()!.item.session_id}
          description={[
            verifying()!.item.question.permission?.operation,
            verifying()!.item.question.permission?.workdir,
            verifying()!.item.question.permission?.resource,
          ]
            .filter(Boolean)
            .join("\n")}
          danger={verifying()?.choice !== "deny_once"}
          disabled={unavailable()}
          action={labels.confirmDecision}
          cancel={() => verifying.set(null)}
          confirm={() => void decide()}
        />
      </If>
    </View>
  )
}
