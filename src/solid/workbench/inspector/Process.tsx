import { createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { orchestrationClient, outlineText, type Orchestration, type ProcessPlan } from "@services/chat/orchestration"
import { copyText } from "@shared/utils/clipboard"
import { createUiText } from "../../shell/uiText"

const labels = { pending: "org_pending", in_progress: "org_plan_active", blocked: "org_blocked", completed: "org_plan_reported" } as const

// Polling can replace the entire response while only progress changes.
// Bind the review to the owning session, revision and fields it discloses.
function outlineIdentity(snapshot: Orchestration, plan: ProcessPlan) {
  return JSON.stringify([snapshot.session_id, snapshot.created_at, snapshot.scoped_actions_v2?.project_id,
    plan.created_at, plan.revision, plan.valid, plan.total,
    plan.steps.map(step => [step.id, step.parent, step.depends_on, step.phase, step.criteria])])
}

export function Process(props: { plan: ProcessPlan, snapshot: Orchestration }) {
  const text = createUiText()
  const identity = createMemo(() => outlineIdentity(props.snapshot, props.plan))
  const [preview, setPreview] = createSignal<{ identity: string, value?: string }>()
  const [busy, setBusy] = createSignal(false)
  const [copy, setCopy] = createSignal<"org_plan_copy" | "org_plan_copied" | "org_plan_manual">("org_plan_copy")
  const lifetime = new AbortController()
  onCleanup(() => lifetime.abort())
  async function review() {
    const key = identity(), before = props.snapshot, plan = props.plan
    setBusy(true)
    setCopy("org_plan_copy")
    const row = await orchestrationClient.read(before.session_id, lifetime.signal, true).catch(() => undefined)
    if (lifetime.signal.aborted) return
    setBusy(false)
    if (identity() !== key) return
    const fresh = row?.process_v1 && outlineIdentity(row, row.process_v1) === key
    setPreview({ identity: key, value: fresh ? outlineText(plan, row.review_outline) : undefined })
  }
  return <details class="my-2 rounded border border-border p-2" data-process-plan>
    <summary class="cursor-pointer font-medium">
      {text("org_plan", { version: props.plan.revision, count: props.plan.total })}
    </summary>
    <p class="mt-2 text-muted-foreground">{text("org_plan_help")}</p>
    <ol class="my-2 max-h-80 divide-y divide-border overflow-y-auto">
      <For each={props.plan.steps} keyed={step => step.id}>{step => <li class="space-y-0.5 py-1.5">
        <div class="flex flex-wrap items-baseline justify-between gap-x-2">
          <strong>{step().id}<Show when={step().group}> · {text("org_plan_group")}</Show></strong>
          <span class="text-muted-foreground">{step().ready ? text("org_ready") : text(labels[step().status])}</span>
        </div>
        <Show when={step().parent !== step().held_by && step().parent}>{p =>
          <p>{text("org_plan_parent")} · {p()}</p>
        }</Show>
        <Show when={step().depends_on.length > 0}><p>{text("org_plan_requires")} · {step().depends_on.join(", ")}</p></Show>
        <Show when={step().held_by}>{id =>
          <p>{text("org_plan_held", { id: id() })}</p>
        }</Show>
        <Show when={step().status === "completed" && !step().completed}><p>{text("org_plan_open")}</p></Show>
        <Show when={step().criteria + step().evidence > 0}>
          <p class="text-muted-foreground">{text("org_plan_counts", { criteria: step().criteria, notes: step().evidence })}</p>
        </Show>
      </li>}</For>
    </ol>
    <Show when={props.plan.valid && props.plan.total === props.plan.steps.length} fallback={<p>{text("org_plan_incomplete")}</p>}>
      <button class="py-1 text-primary hover:underline focus-visible:ring-2" type="button" disabled={busy()} onClick={() => void review()}>
        {text("org_plan_outline")}
      </button>
      <Show when={preview()?.identity === identity()}>
        <Show when={preview()?.value} fallback={<p role="alert">{text("org_plan_changed")}</p>}>{value => <>
          <p class="text-muted-foreground">{text("org_plan_review")}</p>
          <textarea class="my-1 w-full rounded border border-border bg-transparent p-1 font-mono" rows={5}
            aria-label={text("org_plan_outline")} readonly value={value()} />
          <button class="py-1 text-primary hover:underline focus-visible:ring-2" type="button"
            onClick={() => void copyText(value()).then(() => setCopy("org_plan_copied"), () => setCopy("org_plan_manual"))}>
            {text(copy())}
          </button>
        </>}</Show>
      </Show>
    </Show>
  </details>
}
