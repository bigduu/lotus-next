import { createEffect, createMemo, createSignal, type Accessor } from "solid-js"
import { metricsService, type SessionDetail } from "@services/metrics"

export type RuntimePhase = "running" | "waiting" | "idle"
export type InspectorMetrics = ReturnType<typeof createInspectorMetrics>

export function runtimeRecords(detail: SessionDetail, phase: RuntimePhase) {
  const { session } = detail
  const start = Date.parse(session.started_at)
  const end = Date.parse(session.completed_at ?? "")
  const rounds = detail.rounds.flatMap(round => {
    const from = Date.parse(round.started_at)
    const to = Date.parse(round.completed_at ?? "")
    const live = phase === "running" && session.status === "running" && round.status === "running" && round.completed_at == null
    if (!Number.isFinite(from) || (!live && !(to >= from))) return []
    return [{ from, to, live, tools: round.tool_calls?.length }]
  }).sort((a, b) => a.from - b.from)

  // A nested evaluation can overlap its parent. Merge closed spans once per response.
  let covered = 0
  let cursor = -Infinity
  let runningSince: number | undefined
  for (const { from, to, live } of rounds) {
    if (live) {
      runningSince = from
      break
    }
    covered += Math.max(0, to - Math.max(cursor, from))
    cursor = Math.max(cursor, to)
  }
  const liveStart = runningSince == null ? undefined : Math.max(cursor, runningSince)
  const activeAt = (now: number) => rounds.length
    ? covered + (liveStart == null ? 0 : Math.max(0, now - liveStart))
    : undefined
  const elapsedAt = (now: number) => {
    const until = phase === "idle" ? end : now
    return until >= start ? until - start : undefined
  }
  return { start, end, rounds, activeAt, elapsedAt }
}

export function createInspectorMetrics(selected: Accessor<string | null>, phase: Accessor<RuntimePhase>) {
  const sessionId = createMemo(selected)
  const [response, setResponse] = createSignal<{ id: string; result: SessionDetail | null }>()
  const [failed, setFailed] = createSignal(false)
  const [revision, setRevision] = createSignal(0)
  const refresh = () => setRevision(value => value + 1)
  const detail = createMemo(() => response()?.id === sessionId() ? response()?.result : undefined)
  const currentPhase = createMemo(phase)
  const records = createMemo(() => {
    const data = detail()
    return data ? runtimeRecords(data, currentPhase()) : undefined
  })
  const [now, setNow] = createSignal(Date.now())
  const elapsed = createMemo(() => records()?.elapsedAt(now()))
  const active = createMemo(() => records()?.activeAt(now()))

  createEffect(() => ({ id: sessionId(), state: currentPhase(), revision: revision() }), ({ id, state }, previous) => {
    if (id !== previous?.id) setResponse(undefined)
    setFailed(false)
    if (!id) return
    const controller = new AbortController()
    const { signal } = controller
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = async () => {
      try {
        const result = await metricsService.getSessionDetail(id, signal)
        if (signal.aborted) return
        if (result && result.session.session_id !== id) throw new Error("Unexpected session in Inspector metrics")
        setResponse({ id, result })
        setFailed(false)
      } catch {
        if (!signal.aborted) setFailed(true)
      }
      if (state === "running" && !signal.aborted) timer = setTimeout(read, 15_000)
    }
    void read()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  })

  createEffect(() => !!detail() && currentPhase() !== "idle", live => {
    if (!live) return
    const tick = () => setNow(Date.now())
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  })
  return { detail, failed, refresh, phase: currentPhase, records, now, elapsed, active }
}
