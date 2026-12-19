import { text as tr } from "./preferences"
import { supervisorLabels as labels } from "./SupervisorLabels"
import { cleanup, computed, signal, Text, untracked, View } from "nsh"
import { Button, Card, Modal, TextField } from "../lotus-kit"
import {
  parseWorkTokenLimit,
  sameWorkTokenLimits as same,
  validBudget,
  validConfiguration,
  validLimits,
  type WorkTokenBudget,
  type WorkTokenLimits,
} from "../../src/services/tickets/workTokenProtocol"
import { ensure, projectError, type ProjectClient } from "./ProjectService"
import type { Ticket } from "./ProjectTickets"
import { supervisorTickets, writable, type WorkScope } from "./SupervisorTickets"

type Configuration = NonNullable<WorkTokenBudget["current_configuration"]>
const path = "tickets/token-budget"
const parse = (raw: string) => parseWorkTokenLimit(raw) ?? 0

export async function readBudget(api: ProjectClient, scope: WorkScope) {
  await api.owner()
  const b = await api.call<WorkTokenBudget>(path)
  ensure(validBudget({ binding: scope.binding, authorityEpoch: scope.overview.snapshot.authority_epoch }, b))
  return b
}

export async function saveBudget(
  api: ProjectClient,
  scope: WorkScope,
  before: WorkTokenBudget,
  limits: WorkTokenLimits,
) {
  ensure(validLimits(limits) && !same(limits, before.current_configuration?.limits ?? null))
  const current = await supervisorTickets(api).authority(scope)
  const latest = await readBudget(api, current)
  if (
    before.budget_revision !== latest.budget_revision ||
    !same(before.current_configuration?.limits ?? null, latest.current_configuration?.limits ?? null)
  )
    throw Error("conflict")
  const receipt = await api.call<Configuration>(path, "PUT", {
    binding: current.binding,
    authority_epoch: current.overview.snapshot.authority_epoch,
    expected_revision: latest.budget_revision,
    limits,
  })
  ensure(validConfiguration(receipt) && receipt.revision === latest.budget_revision + 1 && same(receipt.limits, limits))
  const after = await readBudget(api, current)
  ensure(
    after.budget_revision === receipt.revision &&
      after.current_configuration?.committed_seq === receipt.committed_seq &&
      same(after.current_configuration.limits, limits),
  )
  return after
}

export function SupervisorBudget(props: {
  api: ProjectClient
  scope: WorkScope
  tickets: Ticket[]
  disabled: boolean
  save: (action: () => Promise<string>) => void
  close: () => void
}) {
  const budget = signal<WorkTokenBudget | null>(null),
    error = signal("")
  const daily = signal(""),
    total = signal(""),
    limits = signal(new Map<string, string>())
  const confirm = signal(false)
  const usage = () => budget()?.accounting
  const edited = computed<WorkTokenLimits | null>(() => {
    const work_tokens = Object.fromEntries(
      [...limits()].filter(([, raw]) => raw.trim()).map(([id, raw]) => [id, parse(raw)]),
    )
    const data = { utc_day_tokens: parse(daily()), total_tokens: parse(total()), work_tokens }
    return validLimits(data) ? data : null
  })
  const ids = computed(() => [
    ...new Set([
      ...props.tickets.filter((t) => t.kind === "work" && !t.archived).map((t) => t.id),
      ...Object.keys(budget()?.current_configuration?.limits?.work_tokens ?? {}),
      ...Object.keys(usage()?.work_charged ?? {}),
    ]),
  ])
  const readOnly = () => !writable(props.scope) || props.disabled
  const canSave = () =>
    !readOnly() && !!budget() && !!edited() && !same(edited(), budget()?.current_configuration?.limits ?? null)
  let live = true
  cleanup(() => {
    live = false
  })
  untracked(
    () =>
      void readBudget(props.api, props.scope)
        .then((value) => {
          if (!live) return
          const caps = value.current_configuration?.limits
          daily.set(String(caps?.utc_day_tokens ?? ""))
          total.set(String(caps?.total_tokens ?? ""))
          limits.set(new Map(Object.entries(caps?.work_tokens ?? {}).map(([id, n]) => [id, String(n)])))
          budget.set(value)
        })
        .catch((e) => {
          if (live) error.set(projectError(e))
        }),
  )
  function save() {
    const before = budget(),
      value = edited()
    if (!live || !before || !value || !canSave() || !confirm()) return
    confirm.set(false)
    props.save(async () => {
      const result = await saveBudget(props.api, props.scope, before, value)
      return labels.budgetVerified + " · " + labels.revision + " " + result.budget_revision
    })
  }
  return (
    <Card>
      <View class="flex-row items-center gap-2">
        <Text class="flex-1 text-base font-medium text-foreground">{labels.budgetTitle}</Text>
        <Button
          compact
          id="budget-close"
          label={tr("collapse_afd4b783")}
          disabled={props.disabled}
          onPress={props.close}
        />
      </View>
      <If when={!!budget()} else={<Text class="text-sm text-muted-foreground">{error() || labels.loadingBudget}</Text>}>
        <Text class="text-sm text-muted-foreground">
          {(budget()?.quotas_enforced ? labels.enforced : labels.unset) +
            " · " +
            labels.revision +
            " " +
            budget()?.budget_revision}
        </Text>
        <If when={!!usage()}>
          <Text class="text-sm text-muted-foreground">
            {labels.charged +
              " " +
              usage()?.total_charged +
              " · " +
              labels.today +
              " " +
              usage()?.daily_charged +
              " · " +
              labels.reserved +
              " " +
              usage()?.reservations.total}
          </Text>
          <Text class="text-sm text-muted-foreground">
            {labels.unsettled +
              " " +
              usage()?.reservations.pending_usage +
              " · " +
              labels.unknown +
              " " +
              usage()?.reservations.unknown_usage +
              " · " +
              labels.overCap +
              " " +
              usage()?.reservations.over_cap_usage}
          </Text>
          <If when={usage()?.accounting_halted}>
            <Text class="text-sm text-destructive">{labels.halted}</Text>
          </If>
        </If>
        <Text class="text-sm text-foreground">{labels.dailyUTC}</Text>
        <TextField
          testID="budget-day"
          accessibilityLabel={labels.daily}
          value={daily()}
          disabled={readOnly()}
          onChange={(e) => daily.set(e.value)}
        />
        <Text class="text-sm text-foreground">{labels.total}</Text>
        <TextField
          testID="budget-total"
          accessibilityLabel={labels.total}
          value={total()}
          disabled={readOnly()}
          onChange={(e) => total.set(e.value)}
        />
        <Text class="text-sm text-muted-foreground">{labels.hint}</Text>
        <Each of={ids()} key={(id) => id}>
          {(id) => (
            <View class="gap-1">
              <Text class="text-sm text-foreground">
                {(props.tickets.find((t) => t.id === id())?.contract.title || id()) +
                  " · " +
                  labels.charged +
                  " " +
                  (usage()?.work_charged[id()] ?? 0)}
              </Text>
              <TextField
                testID={"budget-work-" + id()}
                accessibilityLabel={labels.ticketLimit + " " + id()}
                disabled={readOnly()}
                value={limits().get(id()) ?? ""}
                onChange={(e) => limits.set(new Map(limits()).set(id(), e.value))}
              />
            </View>
          )}
        </Each>
        <Button id="budget-save" label={labels.saveBudget} disabled={!canSave()} onPress={() => confirm.set(true)} />
        <If when={confirm()}>
          <Modal
            title={labels.saveTitle}
            action={labels.confirmSave}
            cancel={() => confirm.set(false)}
            confirm={save}
            disabled={!canSave()}
            description={labels.replaceBudget(daily(), total(), Object.keys(edited()?.work_tokens ?? {}).length)}
          />
        </If>
      </If>
    </Card>
  )
}
