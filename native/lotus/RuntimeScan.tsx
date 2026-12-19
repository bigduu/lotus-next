import { cleanup, signal, Text, View } from "nsh"
import { sendRequest } from "./Transport"
import { projectClient, type ProjectSummary, ensure } from "./ProjectService"
import { isRecord } from "./messageProjection"
import type { MaintenanceHost } from "./RuntimeMaintenance"
import { Button, Modal } from "./ui"
import { SelectField } from "./SelectField"
import { text } from "./preferences"
import { settingsCard } from "./settingsStyle"

const controls = { off: "enable", enabled: "pause", paused: "resume" } as const
const destination = { enable: "enabled", resume: "enabled", pause: "paused", disable: "off" } as const
type Action = keyof typeof destination
type State = {
  mode: keyof typeof controls
  available: boolean
  model: string | null
  modelRequired: boolean
  running: boolean
}
type Review = { action: Action; project: ProjectSummary; state: State }

async function status(base: string, project: string, signal: AbortSignal, action?: Action): Promise<State> {
  const response = await sendRequest(base + "/api/v1/projects/" + encodeURIComponent(project) + "/scan", {
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    ...(action
      ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) }
      : {}),
  })
  if (!action && [404, 405].includes(response.status)) throw Error("unsupported")
  ensure(response.ok)
  const s: unknown = await response.json()
  ensure(
    isRecord(s) &&
      s.project_id === project &&
      typeof s.mode === "string" &&
      Object.hasOwn(controls, s.mode) &&
      typeof s.in_flight === "boolean" &&
      typeof s.available === "boolean" &&
      (s.model_required === undefined || typeof s.model_required === "boolean") &&
      (s.model === null || typeof s.model === "string"),
  )
  return {
    mode: s.mode as State["mode"],
    available: s.available,
    model: s.model,
    modelRequired: s.model_required !== false,
    running: s.in_flight,
  }
}

const needsModel = (s: State) => s.modelRequired && !s.model?.trim()
function allowed(s: State, a: Action) {
  if (a === "disable") return s.mode !== "off"
  return controls[s.mode] === a && (a === "pause" || (s.available && !needsModel(s)))
}
const label = (a: Action) => text(`project_scan_${a}`)

export function ProjectScan(props: MaintenanceHost) {
  const { base } = props
  const controller = new AbortController()
  const active = () => !controller.signal.aborted && props.base === base
  const client = projectClient(base, active)
  const projects = signal<ProjectSummary[]>([]),
    id = signal(""),
    state = signal<State | null>(null)
  const busy = signal(false),
    review = signal<Review | null>(null),
    notice = signal("")
  const locked = () => props.disabled || busy()
  const project = () => projects().find((p) => p.id === id())
  const list = async () => (await client.list()).filter((p) => p.status === "active")
  let polling = false
  // Refresh only after inspection. A changed selection or a write supersedes
  // an outstanding observation, even if the same project is selected again.
  async function poll() {
    const before = state()
    if (!before || locked() || review() || !active() || polling) return
    polling = true
    const commit = () => active() && !locked() && !review() && state() === before
    try {
      const latest = await status(base, id(), controller.signal)
      if (commit()) {
        if (latest.mode !== before.mode) notice.set("")
        state.set(latest)
      }
    } catch {
      if (commit()) {
        state.set(null)
        notice.set("无法核实扫描状态，请刷新重试。")
      }
    } finally {
      polling = false
    }
  }
  const interval = setInterval(() => void poll(), 8000)
  cleanup(() => {
    controller.abort()
    clearInterval(interval)
  })

  // Only request project data when the user expands this section.
  async function refresh(next?: string) {
    if (locked() || review() || !active()) return
    busy.set(true)
    state.set(null)
    notice.set("")
    try {
      if (next === undefined) {
        const result = await list()
        if (!active()) return
        projects.set(result)
        if (!project()) id.set(result[0]?.id ?? "")
      } else if (projects().some((p) => p.id === next)) id.set(next)
      if (!project()) {
        notice.set(text("worktrees_no_projects"))
        return
      }
      const result = await status(base, id(), controller.signal)
      if (active()) state.set(result)
    } catch (e) {
      if (active())
        notice.set(
          e instanceof Error && e.message === "unsupported"
            ? text("project_scan_unsupported")
            : "无法读取项目扫描状态，请确认权限后重试。",
        )
    } finally {
      if (active()) busy.set(false)
    }
  }
  function ask(action: Action) {
    const p = project(),
      s = state()
    if (!p || !s || locked() || !allowed(s, action)) return
    review.set({ action, project: p, state: s })
  }
  async function apply() {
    const intent = review()
    if (!intent || locked() || !active()) return
    const { action, project: before, state: previous } = intent
    const current = () => active() && id() === before.id
    review.set(null)
    notice.set("")
    busy.set(true)
    props.writing(true)
    let sent = false
    try {
      // Scan control does not take a revision. Check both the project and the
      // exact transition again, issue one command, and verify its effect.
      const fresh = (await list()).find((p) => p.id === before.id)
      ensure(current() && fresh && fresh.revision === before.revision && fresh.name === before.name)
      const seen = await status(base, before.id, controller.signal)
      ensure(current() && seen.mode === previous.mode && allowed(seen, action))
      if (destination[action] === "enabled")
        ensure(seen.model === previous.model && seen.modelRequired === previous.modelRequired)
      sent = true
      const receipt = await status(base, before.id, controller.signal, action)
      ensure(current() && receipt.mode === destination[action])
      const after = await status(base, before.id, controller.signal)
      ensure(current() && after.mode === receipt.mode)
      state.set(after)
      notice.set("已核对项目扫描状态。")
    } catch {
      if (current()) {
        state.set(null)
        notice.set(sent ? "未确认扫描状态，请刷新核对。" : "项目、权限或扫描状态已变更，请刷新核对。")
      }
    } finally {
      if (active()) {
        busy.set(false)
        props.writing(false)
      }
    }
  }
  const description = () => {
    const next = review()
    if (!next) return ""
    return (
      next.project.name +
      " · " +
      next.project.id +
      "\n" +
      base +
      "\n\n" +
      (destination[next.action] === "enabled"
        ? "Bamboo 可能创建项目经理会话，定期检查就绪工单并自动派发任务。扫描和执行可能产生模型费用。"
        : "将停止新的扫描，取消等待中的派发与通知。已派发的任务会继续执行。")
    )
  }
  return (
    <View class={settingsCard + " gap-3 p-4"}>
      <View class="flex-row items-center gap-2">
        <Text class="min-w-0 flex-1 text-sm font-semibold text-foreground">{text("project_scan_title")}</Text>
        <Button
          id="scan-refresh"
          compact
          disabled={locked()}
          label={busy() ? "请稍候…" : projects().length ? "刷新" : "查看项目"}
          onPress={() => void refresh()}
        />
      </View>
      <If when={projects().length > 0}>
        <SelectField
          id="scan-project"
          label={text("project_79f326be")}
          searchable
          options={projects().map((p) => ({ value: p.id, label: p.name }))}
          value={id()}
          disabled={locked()}
          onChange={(v) => void refresh(v)}
        />
      </If>
      <If when={!!state()}>
        <View class="flex-row flex-wrap items-center gap-2">
          <Text class="text-sm text-foreground">
            {text(`project_scan_${state()!.mode}`) + (state()?.running ? " · " + text("project_scan_scanning") : "")}
          </Text>
          <Button
            compact
            id="scan-primary"
            label={label(controls[state()!.mode])}
            disabled={locked() || !allowed(state()!, controls[state()!.mode])}
            onPress={() => ask(controls[state()!.mode])}
          />
          <If when={state()?.mode !== "off"}>
            <Button
              compact
              id="scan-disable"
              label={label("disable")}
              disabled={locked()}
              onPress={() => ask("disable")}
            />
          </If>
        </View>
        <If when={needsModel(state()!)}>
          <Text class="text-sm text-muted-foreground">{text("project_scan_model_required")}</Text>
        </If>
        <If when={!state()?.available}>
          <Text class="text-sm text-muted-foreground">{text("project_scan_dispatch_required")}</Text>
        </If>
      </If>
      <If when={!!notice()}>
        <Text testID="scan-notice" class="text-sm text-muted-foreground">
          {notice()}
        </Text>
      </If>
      <If when={!!review()}>
        <Modal
          title={label(review()!.action)}
          description={description()}
          danger
          compact
          action={label(review()!.action)}
          cancel={() => review.set(null)}
          disabled={locked()}
          confirm={() => void apply()}
        />
      </If>
    </View>
  )
}
