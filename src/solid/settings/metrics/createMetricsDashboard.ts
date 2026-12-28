import { createEffect, createMemo, createSignal, onSettled, untrack } from "solid-js"
import { createThresholdSweep } from "./createThresholdSweep"
import { metricsService } from "@services/metrics"
import type {
  ForwardEndpointMetrics,
  ForwardRequestMetrics,
  MemoryTimelinePoint,
  MetricsDateRange,
  MetricsUsageBreakdownResponse,
  ModelMetrics,
  SessionMetrics,
  UnifiedSummary,
  UnifiedTimelinePoint,
} from "@services/metrics"

interface MetricsFilters extends Required<MetricsDateRange> {
  days: number
}

interface MetricsDrilldown {
  day: string | null
  model: string | null
}

const SESSION_LIMIT = 20
const FORWARD_LIMIT = 50
const POLL_INTERVAL_MS = 30_000

function fetchSections({ days, startDate, endDate }: MetricsFilters) {
  const range = { startDate, endDate }
  const trend = { days, endDate }
  return [
    metricsService.getUnifiedSummary(range),
    metricsService.getUnifiedTimeline(trend),
    metricsService.getByModel(range),
    metricsService.getUsageBreakdown(range),
    metricsService.getSessions({ ...range, limit: SESSION_LIMIT }),
    metricsService.getForwardByEndpoint(range),
    metricsService.getForwardRequests({ ...range, limit: FORWARD_LIMIT }),
    metricsService.getMemoryTimeline(trend),
  ] as const
}

function settledValue<T>(result: PromiseSettledResult<T>, previous: T): T {
  return result.status === "fulfilled" ? result.value : previous
}

const EMPTY_DATA: DashboardData = {
  summary: null,
  timeline: [],
  models: [],
  usage: null,
  sessions: [],
  forwardEndpoints: [],
  forwardRequests: [],
  memoryTimeline: [],
}

function mergeSections(
  [summary, timeline, models, usage, sessions, forwardEndpoints, forwardRequests, memoryTimeline]:
    Awaited<ReturnType<typeof settleSections>>,
  previous: DashboardData,
): DashboardData {
  return {
    summary: settledValue(summary, previous.summary),
    timeline: settledValue(timeline, previous.timeline),
    models: settledValue(models, previous.models),
    usage: settledValue(usage, previous.usage),
    sessions: settledValue(sessions, previous.sessions),
    forwardEndpoints: settledValue(forwardEndpoints, previous.forwardEndpoints),
    forwardRequests: settledValue(forwardRequests, previous.forwardRequests),
    memoryTimeline: settledValue(memoryTimeline, previous.memoryTimeline),
  }
}

interface DashboardData {
  summary: UnifiedSummary | null
  timeline: UnifiedTimelinePoint[]
  models: ModelMetrics[]
  usage: MetricsUsageBreakdownResponse | null
  sessions: SessionMetrics[]
  forwardEndpoints: ForwardEndpointMetrics[]
  forwardRequests: ForwardRequestMetrics[]
  memoryTimeline: MemoryTimelinePoint[]
}

function settleSections(filters: MetricsFilters) {
  return Promise.allSettled(fetchSections(filters))
}

const SECTIONS = [
  ["summary", "overview_a33db573"],
  ["timeline", "trend_9b59e637"],
  ["models", "model_distribution_39f1a54a"],
  ["usage", "usage_breakdown_38f4c70c"],
  ["sessions", "sessions_c980de33"],
  ["forwardEndpoints", "forward_endpoints_3e1263a7"],
  ["forwardRequests", "forward_requests_549199b5"],
  ["memoryTimeline", "memory_trend_73d9cf2f"],
] as const satisfies ReadonlyArray<readonly [keyof DashboardData, string]>

interface SectionError {
  label: (typeof SECTIONS)[number][1]
  message: string
}

type SettledSectionStatus = "available" | "stale" | "unavailable"
export type MetricsSectionStatus = "loading" | SettledSectionStatus

interface DashboardSnapshot {
  range?: MetricsFilters
  sourceRanges: Partial<Record<keyof DashboardData, MetricsFilters>>
  data: DashboardData
  statuses: Partial<Record<keyof DashboardData, SettledSectionStatus>>
  errors: SectionError[]
  lastUpdated: number | null
}

function createScopedSection<Query, Row>(
  query: () => Query | null,
  read: (query: Query, signal: AbortSignal) => Promise<Row[]>,
) {
  const [result, setResult] = createSignal<{ query: Query; data: Row[]; status: SettledSectionStatus }>()
  let request: AbortController | undefined

  async function load(next: Query | null, automatic = false) {
    if (!next || (automatic && request)) return
    request?.abort()
    const controller = new AbortController()
    request = controller
    try {
      const data = await read(next, controller.signal)
      if (!controller.signal.aborted) setResult({ query: next, data, status: "available" })
    } catch {
      if (controller.signal.aborted) return
      setResult((previous) => previous?.query === next && previous.status !== "unavailable"
        ? { ...previous, status: "stale" }
        : { query: next, data: [], status: "unavailable" })
    } finally {
      if (request === controller) request = undefined
    }
  }

  createEffect(query, (next) => {
    void load(next)
    return () => { request?.abort(); request = undefined }
  })

  const state = createMemo(() => {
    const active = query()
    if (!active) return null
    const value = result()
    return value?.query === active ? value : { data: [], status: "loading" as const }
  })
  return { state, refresh: (automatic: boolean) => load(untrack(query), automatic) }
}

export function createMetricsDashboard(filters: () => MetricsFilters, drilldown?: () => MetricsDrilldown) {
  const [snapshot, setSnapshot] = createSignal<DashboardSnapshot>({
    data: EMPTY_DATA, statuses: {}, sourceRanges: {}, errors: [], lastUpdated: null,
  })
  const [refreshing, setRefreshing] = createSignal(true)

  let generation = 0
  let inFlight = false
  let lastAttemptFinishedAt = 0

  const sweep = createThresholdSweep()

  async function load(range: MetricsFilters, automatic = false) {
    // A disk scan must not delay the other metrics or start a second timer.
    void sweep.load(range, automatic)
    const request = ++generation
    inFlight = true
    setRefreshing(true)
    const results = await settleSections(range)
    if (request !== generation) return

    inFlight = false
    const completedAt = Date.now()
    lastAttemptFinishedAt = completedAt
    setSnapshot((previous) => {
      const statuses = { ...previous.statuses }
      const sourceRanges = { ...previous.sourceRanges }
      const errors: SectionError[] = []
      results.forEach((result, index) => {
        const [section, label] = SECTIONS[index]
        if (result.status === "fulfilled") {
          statuses[section] = "available"
          sourceRanges[section] = range
          return
        }

        const priorStatus = previous.statuses[section]
        statuses[section] = priorStatus === "available" || priorStatus === "stale" ? "stale" : "unavailable"
        const reason: unknown = result.reason
        errors.push({ label, message: reason instanceof Error ? reason.message : String(reason) })
      })
      return {
        range, sourceRanges,
        data: mergeSections(results, previous.data),
        statuses,
        errors,
        lastUpdated: errors.length < results.length ? completedAt : previous.lastUpdated,
      }
    })
    setRefreshing(false)
  }

  const day = createMemo(() => drilldown?.().day ?? null)
  const model = createMemo(() => drilldown?.().model ?? null)
  const dayRange = createMemo(() => {
    const date = day()
    if (!date || (date === filters().startDate && date === filters().endDate)) return null
    return { startDate: date, endDate: date }
  })
  const sessionQuery = createMemo(() => {
    const range = dayRange()
    const selected = model()
    if (!range && !selected) return null
    const { startDate, endDate } = range ?? filters()
    return { startDate, endDate, model: selected ?? undefined, limit: SESSION_LIMIT }
  })
  const scoped = {
    models: createScopedSection(dayRange, (range, signal) => metricsService.getByModel(range, signal)),
    sessions: createScopedSection(sessionQuery, (query, signal) => metricsService.getSessions(query, signal)),
    forwardRequests: createScopedSection(dayRange, (range, signal) =>
      metricsService.getForwardRequests({ ...range, limit: FORWARD_LIMIT }, signal)),
  }
  const scopedData = createMemo(() => ({
    models: scoped.models.state()?.data ?? snapshot().data.models,
    sessions: scoped.sessions.state()?.data ?? snapshot().data.sessions,
    forwardRequests: scoped.forwardRequests.state()?.data ?? snapshot().data.forwardRequests,
  }))
  const sectionStatus = (section: keyof DashboardData): MetricsSectionStatus => {
    const current = snapshot()
    if (current.range?.startDate !== filters().startDate || current.range?.endDate !== filters().endDate) return "loading"
    return current.statuses[section] ?? "loading"
  }
  const sourceRange = (section: keyof DashboardData) => snapshot().sourceRanges[section] ?? filters()
  const scopedStatus = (section: keyof typeof scoped): MetricsSectionStatus =>
    scoped[section].state()?.status ?? sectionStatus(section)

  async function reload(automatic: boolean) {
    await Promise.all([
      load(untrack(filters), automatic),
      ...Object.values(scoped).map((section) => section.refresh(automatic)),
    ])
  }
  const refresh = () => reload(false)
  const poll = () => reload(true)
  createEffect(filters, (range) => {
    void load(range)
    return () => { generation += 1; sweep.cancel() }
  })

  onSettled(() => {
    const timer = window.setInterval(() => {
      if (!inFlight && document.visibilityState === "visible") void poll()
    }, POLL_INTERVAL_MS)
    const onVisibility = () => {
      if (document.visibilityState === "visible" && Date.now() - lastAttemptFinishedAt > POLL_INTERVAL_MS) {
        void poll()
      }
    }
    document.addEventListener("visibilitychange", onVisibility)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", onVisibility)
    }
  })

  return {
    sweep: sweep.state,
    data: () => snapshot().data,
    errors: () => snapshot().errors,
    sectionStatus,
    sourceRange,
    scopedData,
    scopedStatus,
    lastUpdated: () => snapshot().lastUpdated,
    refreshing,
    refresh,
  }
}
