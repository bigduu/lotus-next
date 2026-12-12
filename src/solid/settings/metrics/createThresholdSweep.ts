import { createSignal } from "solid-js"
import { isRequestError } from "@services/api"
import { metricsService, type MetricsDateRange, type ThresholdSweep } from "@services/metrics"

export type SweepState =
  | { status: "loading" | "unsupported" | "failed" }
  | { status: "ready"; report: ThresholdSweep; refreshing: boolean }

export function createThresholdSweep() {
  const [state, setState] = createSignal<SweepState>({ status: "loading" })
  let request: AbortController | undefined
  let range: MetricsDateRange | undefined

  const cancel = () => {
    request?.abort()
    request = undefined
  }

  async function load(next: MetricsDateRange, automatic = false) {
    const previous = state()
    if (automatic && (request || previous.status === "unsupported")) return
    cancel()
    const controller = new AbortController()
    request = controller
    const sameRange = range?.startDate === next.startDate && range?.endDate === next.endDate
    range = next
    setState(previous.status === "ready" && sameRange
      ? { ...previous, refreshing: true }
      : { status: "loading" })
    try {
      const report = await metricsService.getThresholdSweep(next, controller.signal)
      if (controller.signal.aborted) return
      // Older hosts may serve the app shell for an unrecognized route.
      if (!Array.isArray(report?.groups) || !report.assumptions || !report.excluded) {
        setState({ status: "unsupported" })
        return
      }
      setState({ status: "ready", report, refreshing: false })
    } catch (error) {
      if (controller.signal.aborted) return
      const unsupported = isRequestError(error) && (error.kind === "network" || error.kind === "timeout"
        || (error.kind === "http" && (error.status === 404 || error.status === 405)))
      setState({ status: unsupported ? "unsupported" : "failed" })
    } finally {
      if (request === controller) request = undefined
    }
  }
  return { state, load, cancel }
}
