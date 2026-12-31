import { apiClient } from "./api"
import { checkedProjectGoals, projectGoalsPath, type GoalAction, type ProjectReports } from "./project/goalProtocol"

export * from "./project/goalProtocol"

const once = (signal: AbortSignal): RequestInit => ({ signal, cache: "no-store", redirect: "error" })

export const projectGoalsApi = {
  async load(projectId: string | null, signal: AbortSignal) {
    return checkedProjectGoals(await apiClient.getOnce<ProjectReports>(projectGoalsPath(projectId), once(signal)), projectId)
  },
  async apply(projectId: string | null, action: GoalAction, revision: string, signal: AbortSignal) {
    if (projectId === null && action.action !== "ack") throw new Error("Missing project")
    return checkedProjectGoals(await apiClient.postOnce<ProjectReports>(projectGoalsPath(projectId) + "/actions",
      { ...action, expected_revision: revision }, once(signal)), projectId)
  },
}
