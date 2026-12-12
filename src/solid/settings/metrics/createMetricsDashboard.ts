import { createEffect, createSignal, onSettled, untrack } from "solid-js"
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

interface MetricsFilters extends MetricsDateRange {
  days: number
}

const POLL_INTERVAL_MS = 30_000

function fetchSections({ days, startDate, endDate }: MetricsFilters) {
  const range = { startDate, endDate }
  const trend = { days, endDate }
  return [
    metricsService.getUnifiedSummary(range),
    metricsService.getUnifiedTimeline(trend),
    metricsService.getByModel(range),
    metricsService.getUsageBreakdown(range),
    metricsService.getSessions({ ...range, limit: 20 }),
    metricsService.getForwardByEndpoint(range),
    metricsService.getForwardRequests({ ...range, limit: 50 }),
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
  data: DashboardData
  statuses: Partial<Record<keyof DashboardData, SettledSectionStatus>>
  errors: SectionError[]
  lastUpdated: number | null
}

export function createMetricsDashboard(filters: () => MetricsFilters) {
  const [snapshot, setSnapshot] = createSignal<DashboardSnapshot>({
    data: EMPTY_DATA, statuses: {}, errors: [], lastUpdated: null,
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
      const errors: SectionError[] = []
      results.forEach((result, index) => {
        const [section, label] = SECTIONS[index]
        if (result.status === "fulfilled") {
          statuses[section] = "available"
          return
        }

        const priorStatus = previous.statuses[section]
        statuses[section] = priorStatus === "available" || priorStatus === "stale" ? "stale" : "unavailable"
        const reason: unknown = result.reason
        errors.push({ label, message: reason instanceof Error ? reason.message : String(reason) })
      })
      return {
        data: mergeSections(results, previous.data),
        statuses,
        errors,
        lastUpdated: errors.length < results.length ? completedAt : previous.lastUpdated,
      }
    })
    setRefreshing(false)
  }

  const refresh = () => load(untrack(filters))
  const poll = () => load(untrack(filters), true)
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
    sectionStatus: (section: keyof DashboardData): MetricsSectionStatus => snapshot().statuses[section] ?? "loading",
    lastUpdated: () => snapshot().lastUpdated,
    refreshing,
    refresh,
  }
}
