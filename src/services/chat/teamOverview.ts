import { apiClient } from "@services/api"
import { metricsService } from "@services/metrics"
import type { ActorTreeData } from "./actorTreeView"
import { projectTeam, teamMetricsLimit, type TeamOverviewData } from "./teamProjection"

export { contributionKinds, projectTeam, teamContributionLabels, type TeamOverviewData } from "./teamProjection"

export async function getTeamOverview(tree: ActorTreeData, signal: AbortSignal): Promise<TeamOverviewData> {
  // Two bounded reads regardless of team size. Never load transcripts or all rounds per session.
  const [board, usage] = await Promise.all([
    apiClient.getOnce<unknown>(`subagents/team/${encodeURIComponent(tree.rootActorId)}`, { signal, cache: "no-store" })
      .catch(() => null),
    metricsService.getSessions({ limit: teamMetricsLimit }, signal).catch(() => null),
  ])
  return projectTeam(tree, board, usage)
}
