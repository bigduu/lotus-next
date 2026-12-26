import { createMemo, createSignal, For, onSettled, Show, untrack } from "solid-js"
import Gauge from "@lucide/solid/icons/gauge"
import { getErrorMessage, isApiError } from "@services/api"
import type { ScopeBinding, Work } from "@services/tickets/types"
import {
  maxWorkTokenLimits, parseWorkTokenLimit, readWorkTokenBudget, sameWorkTokenLimits, saveWorkTokenLimits,
  type WorkTokenBudget, type WorkTokenLimits,
} from "@services/tickets/workTokenBudget"
import { createUiLocale, createUiText } from "../../shell/uiText"
import {
  ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogDescription, ResponsiveDialogTitle, ResponsiveDialogTrigger,
} from "../../ui/responsive-dialog"

interface SettingsProps {
  binding: ScopeBinding
  authorityEpoch: number
  works: readonly Work[]
  canEdit: boolean
}

type Notice = "work_token_limits_unavailable" | "work_token_limits_unsupported" | "work_token_limits_denied"
  | "work_token_limits_changed" | "work_token_limits_save_unconfirmed" | "work_token_limits_saved"

function denied(error: unknown): boolean {
  return isApiError(error) && (error.status === 401 || error.status === 403)
}

function BudgetUsage(props: { value: NonNullable<WorkTokenBudget["accounting"]> }) {
  const text = createUiText()
  const locale = createUiLocale()
  const number = createMemo(() => new Intl.NumberFormat(locale()))
  const day = () => {
    if (props.value.accounting_utc_day === null) return null
    const date = new Date(props.value.accounting_utc_day * 86_400_000)
    return Number.isFinite(date.getTime())
      ? new Intl.DateTimeFormat(locale(), { dateStyle: "medium", timeZone: "UTC" }).format(date) : null
  }
  return <section data-testid="work-token-budget-usage" class="space-y-3 rounded-xl border bg-muted/30 p-3 text-sm [overflow-wrap:anywhere]">
    <h3 class="font-medium">{text("work_token_usage_heading")}</h3>
    <Show when={day()}>{(date) => <p class="text-xs text-muted-foreground">{text("work_token_usage_day", { date: date() })}</p>}</Show>
    <dl class="grid grid-cols-2 gap-3 tabular-nums sm:grid-cols-3 [&_dt]:text-xs [&_dt]:text-muted-foreground [&_dd]:font-medium">
      <div><dt>{text("work_token_usage_daily")}</dt><dd>{number().format(props.value.daily_charged)}</dd></div>
      <div><dt>{text("work_token_usage_total")}</dt><dd>{number().format(props.value.total_charged)}</dd></div>
      <div><dt>{text("work_token_usage_reserved")}</dt><dd>{number().format(props.value.reservations.total)}</dd></div>
      <div><dt>{text("work_token_usage_pending")}</dt><dd>{number().format(props.value.reservations.pending_usage)}</dd></div>
      <div><dt>{text("work_token_usage_known")}</dt><dd>{number().format(props.value.reservations.known_usage)}</dd></div>
      <div><dt>{text("work_token_usage_unknown")}</dt><dd>{number().format(props.value.reservations.unknown_usage)}</dd></div>
      <div><dt>{text("work_token_usage_over_cap")}</dt><dd>{number().format(props.value.reservations.over_cap_usage)}</dd></div>
    </dl>
    <Show when={props.value.accounting_halted}>
      <p role="status" class="text-destructive">{text("work_token_usage_halted")}</p>
    </Show>
  </section>
}

function LimitsForm(props: SettingsProps) {
  const text = createUiText()
  const locale = createUiLocale()
  const number = createMemo(() => new Intl.NumberFormat(locale()))
  const scope = { binding: { ...props.binding }, authorityEpoch: props.authorityEpoch }
  const lifetime = new AbortController()

  const [budget, setBudget] = createSignal<WorkTokenBudget | null>(null)
  const [busy, setBusy] = createSignal(false)
  const [notice, setNotice] = createSignal<Notice | null>(null)
  const [refusal, setRefusal] = createSignal<string | null>(null)
  const [daily, setDaily] = createSignal("")
  const [total, setTotal] = createSignal("")
  const [work, setWork] = createSignal<ReadonlyMap<string, string>>(new Map())
  const [edited, setEdited] = createSignal(false)

  const titles = createMemo(() => new Map(props.works.map((ticket) => [ticket.id, ticket.contract.title])))
  const workIds = createMemo(() => [...new Set([
    ...props.works.filter((ticket) => ticket.kind === "work" && !ticket.archived).map((ticket) => ticket.id),
    ...Object.keys(budget()?.current_configuration?.limits?.work_tokens ?? {}),
    ...Object.keys(budget()?.accounting?.work_charged ?? {}),
    ...work().keys(),
  ])])
  const limits = createMemo<WorkTokenLimits | null>(() => {
    const utc_day_tokens = parseWorkTokenLimit(daily())
    const total_tokens = parseWorkTokenLimit(total())
    if (utc_day_tokens === null || total_tokens === null) return null
    const entries: [string, number][] = []
    for (const [id, raw] of work()) {
      if (!raw.trim()) continue
      const value = parseWorkTokenLimit(raw)
      if (value === null) return null
      entries.push([id, value])
    }
    if (!entries.length || entries.length > maxWorkTokenLimits) return null
    return { utc_day_tokens, total_tokens, work_tokens: Object.fromEntries(entries) }
  })
  const canEdit = () => props.canEdit && !busy() && budget() !== null
  const canSave = () => canEdit() && limits() !== null
    && !sameWorkTokenLimits(limits(), budget()?.current_configuration?.limits ?? null)

  async function readCurrent() {
    try {
      const current = await readWorkTokenBudget(scope, lifetime.signal)
      if (lifetime.signal.aborted) return null
      setBudget(current)
      const caps = current.current_configuration?.limits
      setDaily(caps ? String(caps.utc_day_tokens) : "")
      setTotal(caps ? String(caps.total_tokens) : "")
      setWork(new Map(Object.entries(caps?.work_tokens ?? {}).map(([id, cap]) => [id, String(cap)])))
      setEdited(false)
      return current
    } catch (error) {
      if (!lifetime.signal.aborted) {
        setBudget(null)
        setNotice(denied(error) ? "work_token_limits_denied"
          : isApiError(error) && error.status === 404 ? "work_token_limits_unsupported" : "work_token_limits_unavailable")
      }
      return null
    }
  }

  async function refresh() {
    if (busy()) return
    setBusy(true)
    setNotice(null)
    setRefusal(null)
    await readCurrent()
    if (!lifetime.signal.aborted) setBusy(false)
  }
  onSettled(() => {
    untrack(() => void refresh())
    return () => lifetime.abort()
  })

  async function save() {
    const current = budget()
    const next = limits()
    if (!current || !next || !canSave()) return
    setBusy(true)
    setNotice(null)
    setRefusal(null)
    try {
      let receipt: Awaited<ReturnType<typeof saveWorkTokenLimits>> | undefined
      let conflicted = false
      try {
        receipt = await saveWorkTokenLimits(scope, current.budget_revision, next, lifetime.signal)
      } catch (error) {
        if (lifetime.signal.aborted) return
        if (denied(error)) {
          setBudget(null)
          setNotice("work_token_limits_denied")
          return
        }
        if (isApiError(error) && [400, 422, 423].includes(error.status)) {
          setRefusal(getErrorMessage(error))
          return
        }
        conflicted = isApiError(error) && error.status === 409
      }
      const saved = await readCurrent()
      if (lifetime.signal.aborted) return
      if (!saved) {
        if (notice() === "work_token_limits_unavailable") setNotice("work_token_limits_save_unconfirmed")
        return
      }
      if (conflicted || (receipt && saved.budget_revision > receipt.revision)) {
        setNotice("work_token_limits_changed")
      } else if (receipt && saved.current_configuration?.revision === receipt.revision
        && saved.current_configuration.committed_seq === receipt.committed_seq
        && sameWorkTokenLimits(saved.current_configuration.limits, receipt.limits)) {
        setNotice("work_token_limits_saved")
      } else {
        setNotice("work_token_limits_save_unconfirmed")
      }
    } finally {
      if (!lifetime.signal.aborted) setBusy(false)
    }
  }

  const input = "w-full rounded-md border bg-background px-2 py-1.5 text-sm disabled:opacity-50"
  return <form class="min-h-0 overflow-y-auto p-4 sm:p-5" aria-busy={busy() ? "true" : "false"} onSubmit={(event) => {
    event.preventDefault()
    void save()
  }}>
    <Show when={notice()}>{(message) =>
      <p role={message() === "work_token_limits_saved" ? "status" : "alert"} class="mb-3 text-sm">{text(message())}</p>
    }</Show>
    <Show when={refusal()}>{(reason) =>
      <p role="alert" class="mb-3 text-sm text-destructive">{reason()}</p>
    }</Show>
    <Show when={busy() && !budget()}><p role="status" class="text-sm">{text("loading_4927a53b")}</p></Show>
    <Show when={budget()}>{(current) => <>
      <Show when={current().accounting} fallback={<p class="text-sm text-muted-foreground">{text("work_token_usage_empty")}</p>}>
        {(usage) => <BudgetUsage value={usage()} />}
      </Show>
      <Show when={!props.canEdit}><p role="status" class="mt-3 text-sm text-muted-foreground">{text("work_token_limits_read_only")}</p></Show>
      <fieldset disabled={!canEdit()} class="mt-4 min-w-0 space-y-3">
        <div class="grid grid-cols-2 gap-3">
          <label class="space-y-1 text-sm">
            <span>{text("work_token_limits_daily")}</span>
            <input class={input} inputmode="numeric" value={daily()} onInput={(event) => { setDaily(event.currentTarget.value); setEdited(true) }} />
          </label>
          <label class="space-y-1 text-sm">
            <span>{text("work_token_limits_total")}</span>
            <input class={input} inputmode="numeric" value={total()} onInput={(event) => { setTotal(event.currentTarget.value); setEdited(true) }} />
          </label>
        </div>
        <h3 class="text-sm font-medium">{text("work_token_limits_items")}</h3>
        <p class="text-xs text-muted-foreground">{text("work_token_limits_explicit")}</p>
        <For each={workIds()}>{(id) => {
          const charged = () => current().accounting?.work_charged[id]
          return <div class="space-y-1">
            <label class="flex items-center justify-between gap-3 text-sm">
              <span class="min-w-0 break-words">{text("work_token_limits_item", { title: titles().get(id) ?? id })}</span>
              <input class={input + " max-w-36"} inputmode="numeric" value={work().get(id) ?? ""} onInput={(event) => {
                const value = event.currentTarget.value
                setWork((previous) => new Map(previous).set(id, value))
                setEdited(true)
              }} />
            </label>
            <Show when={charged() !== undefined}>
              <p class="text-xs text-muted-foreground">{text("work_token_usage_item_charged", { tokens: number().format(charged() ?? 0) })}</p>
            </Show>
          </div>
        }}</For>
      </fieldset>
      <Show when={(edited() && !limits()) || !workIds().length}>
        <p class="mt-2 text-xs text-muted-foreground">{text("work_token_limits_values")}</p>
      </Show>
    </>}</Show>
    <div class="mt-4 flex justify-end gap-3">
      <button type="button" class="rounded-md border px-3 py-1.5 text-sm disabled:opacity-50" disabled={busy()} onClick={() => void refresh()}>{text("refresh_aee88743")}</button>
      <Show when={budget()}>
        <button type="submit" class="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-50" disabled={!canSave()}>{text("work_token_limits_save")}</button>
      </Show>
    </div>
  </form>
}

export function WorkTokenLimitsSettings(props: SettingsProps) {
  const text = createUiText()
  const [open, setOpen] = createSignal(false)
  return <ResponsiveDialog open={open()} onOpenChange={setOpen}>
    <ResponsiveDialogTrigger type="button" class="inline-flex min-h-8 items-center gap-1.5 rounded-lg px-2 text-xs font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">
      <Gauge class="size-4 shrink-0" aria-hidden="true" />{text("work_token_limits_title")}
    </ResponsiveDialogTrigger>
    <ResponsiveDialogContent tabIndex={-1} class="sm:max-w-xl">
      <div class="shrink-0 px-4 pt-3 pr-12 sm:px-5">
        <ResponsiveDialogTitle>{text("work_token_limits_title")}</ResponsiveDialogTitle>
        <ResponsiveDialogDescription class="mt-1 text-xs">{text("work_token_limits_description")}</ResponsiveDialogDescription>
      </div>
      <Show when={open()}><LimitsForm {...props} /></Show>
    </ResponsiveDialogContent>
  </ResponsiveDialog>
}
