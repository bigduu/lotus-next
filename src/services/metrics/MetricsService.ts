import { apiClient, isApiError } from "../api";
import type {
  DailyMetrics,
  ForwardEndpointMetrics,
  ForwardMetricsQuery,
  ForwardMetricsSummary,
  ForwardRequestMetrics,
  MemoryMetricsQuery,
  MemoryMetricsSummary,
  MemoryTimelinePoint,
  MetricsDailyQuery,
  MetricsDateRange,
  MetricsSummary,
  MetricsUsageBreakdownResponse,
  MetricsUsageQuery,
  ModelMetrics,
  PeriodMetrics,
  SessionDetail,
  SessionMetrics,
  MetricsSessionQuery,
  ThresholdSweep,
  UnifiedSummary,
  UnifiedTimelinePoint,
} from "./types";

type DailyOrPeriodMetrics = DailyMetrics[] | PeriodMetrics[];

const buildQueryString = (query: Record<string, string | number | undefined>): string => {
  const params = new URLSearchParams();

  Object.entries(query).forEach(([key, value]) => {
    if (value === undefined || value === "") {
      return;
    }
    params.set(key, String(value));
  });

  const output = params.toString();
  return output ? `?${output}` : "";
};

export class MetricsService {
  async getThresholdSweep({ startDate, endDate }: MetricsDateRange, signal: AbortSignal): Promise<ThresholdSweep> {
    const query = buildQueryString({ startDate, endDate });
    return apiClient.getOnce<ThresholdSweep>(`agent/metrics/compression-threshold-sweep${query}`, { signal });
  }

  async getSummary(range: MetricsDateRange = {}): Promise<MetricsSummary> {
    const query = buildQueryString({
      start_date: range.startDate,
      end_date: range.endDate,
    });
    return apiClient.get<MetricsSummary>(`metrics/summary${query}`);
  }

  async getByModel(range: MetricsDateRange = {}, signal?: AbortSignal): Promise<ModelMetrics[]> {
    const query = buildQueryString({
      start_date: range.startDate,
      end_date: range.endDate,
    });
    return apiClient.get<ModelMetrics[]>(`metrics/by-model${query}`, { signal });
  }

  async getSessions(query: MetricsSessionQuery = {}, signal?: AbortSignal): Promise<SessionMetrics[]> {
    const queryString = buildQueryString({
      start_date: query.startDate,
      end_date: query.endDate,
      model: query.model,
      limit: query.limit,
    });
    return apiClient.get<SessionMetrics[]>(`metrics/sessions${queryString}`, { signal });
  }

  async getSessionDetail(sessionId: string, signal?: AbortSignal): Promise<SessionDetail | null> {
    try {
      return await apiClient.get<SessionDetail>(
        `metrics/sessions/${encodeURIComponent(sessionId)}`,
        { signal },
      );
    } catch (error) {
      if (isApiError(error) && error.status === 404) {
        return null;
      }
      throw error;
    }
  }

  async getUsageBreakdown(query: MetricsUsageQuery = {}): Promise<MetricsUsageBreakdownResponse> {
    const queryString = buildQueryString({
      start_date: query.startDate,
      end_date: query.endDate,
      model: query.model,
    });
    return apiClient.get<MetricsUsageBreakdownResponse>(
      `metrics/usage-breakdown${queryString}`,
    );
  }

  async getDaily(query: MetricsDailyQuery = {}): Promise<DailyOrPeriodMetrics> {
    const queryString = buildQueryString({
      days: query.days,
      end_date: query.endDate,
      granularity: query.granularity,
    });
    return apiClient.get<DailyOrPeriodMetrics>(`metrics/daily${queryString}`);
  }

  // Forward metrics methods
  async getForwardSummary(query: ForwardMetricsQuery = {}): Promise<ForwardMetricsSummary> {
    const queryString = buildQueryString({
      start_date: query.startDate,
      end_date: query.endDate,
      endpoint: query.endpoint,
      model: query.model,
      limit: query.limit,
    });
    return apiClient.get<ForwardMetricsSummary>(`metrics/forward/summary${queryString}`);
  }

  async getForwardByEndpoint(query: ForwardMetricsQuery = {}): Promise<ForwardEndpointMetrics[]> {
    const queryString = buildQueryString({
      start_date: query.startDate,
      end_date: query.endDate,
      endpoint: query.endpoint,
      model: query.model,
      limit: query.limit,
    });
    return apiClient.get<ForwardEndpointMetrics[]>(
      `metrics/forward/by-endpoint${queryString}`,
    );
  }

  async getForwardRequests(query: ForwardMetricsQuery = {}, signal?: AbortSignal): Promise<ForwardRequestMetrics[]> {
    const queryString = buildQueryString({
      start_date: query.startDate,
      end_date: query.endDate,
      endpoint: query.endpoint,
      model: query.model,
      limit: query.limit,
    });
    return apiClient.get<ForwardRequestMetrics[]>(`metrics/forward/requests${queryString}`, { signal });
  }

  async getMemorySummary(query: MemoryMetricsQuery = {}): Promise<MemoryMetricsSummary> {
    const queryString = buildQueryString({
      scope: query.scope,
      project_key: query.projectKey,
    });
    return apiClient.get<MemoryMetricsSummary>(`metrics/memory/summary${queryString}`);
  }

  async getMemoryTimeline(query: MemoryMetricsQuery = {}): Promise<MemoryTimelinePoint[]> {
    const queryString = buildQueryString({
      scope: query.scope,
      project_key: query.projectKey,
      days: query.days,
      end_date: query.endDate,
      granularity: query.granularity,
    });
    return apiClient.get<MemoryTimelinePoint[]>(`metrics/memory/timeline${queryString}`);
  }

  // Unified API methods (v2)
  async getUnifiedSummary(range: MetricsDateRange = {}): Promise<UnifiedSummary> {
    const query = buildQueryString({
      start_date: range.startDate,
      end_date: range.endDate,
    });
    return apiClient.get<UnifiedSummary>(`metrics/v2/summary${query}`);
  }

  async getUnifiedTimeline(query: MetricsDailyQuery = {}): Promise<UnifiedTimelinePoint[]> {
    const queryString = buildQueryString({
      days: query.days,
      end_date: query.endDate,
      granularity: query.granularity,
    });
    return apiClient.get<UnifiedTimelinePoint[]>(`metrics/v2/timeline${queryString}`);
  }
}

export const metricsService = new MetricsService();
