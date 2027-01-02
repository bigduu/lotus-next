import { createEffect, createMemo, createSignal, For, Show, type Accessor } from "solid-js"
import { getBackendStorageScope, isApiError } from "@services/api"
import type { ProjectManifest } from "@services/project"
import type { ProjectBoardPage } from "@services/tickets/projectBoard"
import { createUiLocale, createUiText } from "../shell/uiText"
import { Button } from "../ui/button"
import type { createProjectScan } from "./createProjectScan"
import { executionDefaults, roleModels, sessionUsage, workUsage } from "./readProjectUsage"

export type OpenProjectSettings = (tab: "system" | "providers", trigger: HTMLElement) => void
interface UsageProps {
  revision: number
  project: ProjectManifest
  scan: ReturnType<typeof createProjectScan>
  page: ProjectBoardPage | null
  onSettings?: OpenProjectSettings
}

// Independent reads let older Hosts supply part of the snapshot. Scope each
// response to its input so a changed session or board hides stale values at once.
function createRead<K, T>(source: Accessor<K | null>, load: (key: K, signal: AbortSignal) => Promise<T | null>) {
  const text = createUiText()
  const key = createMemo(source)
  const [result, setResult] = createSignal<{ key: K; value: T | null; denied?: boolean }>()
  createEffect(key, current => {
    setResult(undefined)
    if (current === null) return
    const controller = new AbortController()
    const host = getBackendStorageScope()
    const valid = () => !controller.signal.aborted && getBackendStorageScope() === host
    void load(current, controller.signal).then(value => {
      if (valid()) setResult({ key: current, value })
    }, error => {
      if (valid()) setResult({ key: current, value: null, denied: isApiError(error) && [401, 403].includes(error.status) })
    })
    return () => controller.abort()
  })
  const read = () => result()?.key === key() ? result() : undefined
  return {
    value: () => read()?.value,
    placeholder: () => text(key() !== null && !read() ? "loading_4927a53b"
      : read()?.denied ? "project_usage_denied" : "project_usage_missing"),
  }
}

function UsageSnapshot(props: UsageProps) {
  const text = createUiText()
  const locale = createUiLocale()
  const number = createMemo(() => new Intl.NumberFormat(locale()))
  const format = (value?: number | null) => value == null || !Number.isSafeInteger(value) || value < 0
    ? text("project_usage_missing") : number().format(value)
  const scan = props.scan.status
  const managerId = () => props.project.project_manager_session_id || null
  const workerId = () => scan()?.last_dispatch?.worker_session_id || null
  const same = () => !!managerId() && managerId() === workerId()
  const manager = createRead(managerId, sessionUsage)
  const worker = createRead(() => same() ? null : workerId(), sessionUsage)
  const ledger = createRead(() => props.page?.data.project_id === props.project.id ? props.page : null, workUsage)
  const providers = createRead(() => props.project.id, (_, signal) => roleModels(signal))
  const settings = createRead(() => props.project.id, (_, signal) => executionDefaults(signal))
  const session = (read: typeof manager) => {
    const data = read.value()
    return data ? [format(data.tokens), data.model].filter(Boolean).join(" · ") : read.placeholder()
  }
  const role = (key: "manager" | "worker") => {
    const model = providers.value()?.[key]
    const work = settings.value()
    const inherited = model ? model.effort || text("project_usage_auto") : providers.placeholder()
    const effort = key === "manager" ? inherited
      : work?.ultra ? "Ultra" : work?.effort === undefined ? settings.placeholder()
      : work.effort || inherited
    return [model?.name ?? providers.placeholder(), text("project_usage_effort", { effort })].join(" · ")
  }
  const concurrency = () => {
    const value = settings.value()?.parallel
    if (value === null) return text("project_usage_scheduler")
    return text("project_usage_parallel", { limit: value === undefined ? settings.placeholder() : value })
  }
  return (
    <div class="grid min-w-0 gap-3 py-2 leading-5 wrap-anywhere tabular-nums">
      <div>
        <p>{text("project_usage_coverage")}</p>
        <dl class="mt-1 grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-2 text-foreground">
          <dt>{text("project_usage_manager")}</dt><dd>{session(manager)}</dd>
          <dt>{text("project_usage_worker")}</dt><dd>{same() ? text("project_usage_same") : session(worker)}</dd>
          <dt>{text("project_scan_title")}</dt>
          <dd>
            {format(scan()?.usage?.tokens?.total_tokens)}
            <Show when={scan()?.usage?.unknown_requests}>{count => <span> · {text("project_scan_unknown_usage", { count: count() })}</span>}</Show>
          </dd>
        </dl>
      </div>
      <div>
        <p class="font-medium text-foreground">{text("project_usage_ledger")}</p>
        <Show when={ledger.value()} fallback={<p>{ledger.placeholder()}</p>}>{value => (
          <>
            <ul class="max-h-44 overflow-y-auto">
              <For each={value().entries} keyed={item => item.id} fallback={<li>{text("project_usage_empty")}</li>}>{item => (
                <li class="flex flex-wrap justify-between gap-x-2">
                  <span>{item().title}</span><span>{format(item().charged)} / {format(item().cap)}</span>
                </li>
              )}</For>
            </ul>
            <Show when={value().total} fallback={<p>{text("project_usage_off")}</p>}>
              <p>{text("project_usage_shared", { day: format(value().day), total: format(value().total) })}</p>
              <p>{text("work_token_limits_explicit")}</p>
            </Show>
            <p>{text("project_usage_manage")}</p>
            <Show when={value().halted}><p class="text-destructive">{text("project_usage_halted")}</p></Show>
            <Show when={value().pending || value().unknown}>
              <p>{text("project_usage_pending", { pending: value().pending, unknown: value().unknown })}</p>
            </Show>
          </>
        )}</Show>
      </div>
      <div>
        <p class="font-medium text-foreground">{text("project_usage_settings")}</p>
        <p>{text("project_usage_manager")} · Chat · {role("manager")}</p>
        <p>{text("project_usage_new_worker")} · Fast · {role("worker")}</p>
        <Show when={providers.value()?.fallback}><p>{text("project_usage_fallback")}</p></Show>
        <p>{concurrency()}</p>
        <Show when={settings.value()?.disabled}><p>{text("project_usage_dispatch")}</p></Show>
        <p>{text("project_usage_future")}</p>
      </div>
    </div>
  )
}

export function ProjectUsage(props: UsageProps) {
  const text = createUiText()
  const [expanded, setExpanded] = createSignal(false)
  let disclosure!: HTMLDetailsElement
  let summary!: HTMLElement
  const navigate = (tab: "system" | "providers") => {
    // Returning from settings must not show the pre-edit snapshot.
    disclosure.open = false
    props.onSettings?.(tab, summary)
  }
  return (
    <details ref={node => { disclosure = node }} data-project-usage="" class="min-w-0 text-xs text-muted-foreground open:w-full" onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary ref={node => { summary = node }} class="w-fit cursor-pointer rounded py-1.5 hover:text-foreground">{text("project_usage_title")}</summary>
      <Show when={expanded()}>
        <Show when={props.revision} keyed>{(_revision) => <UsageSnapshot {...props} />}</Show>
        <Show when={props.onSettings}>
          <div class="flex flex-wrap gap-1">
            <Button size="sm" variant="ghost" onClick={() => navigate("providers")}>{text("project_usage_providers")}</Button>
            <Button size="sm" variant="ghost" onClick={() => navigate("system")}>{text("system_settings_68ea5dd4")}</Button>
          </div>
        </Show>
      </Show>
    </details>
  )
}
