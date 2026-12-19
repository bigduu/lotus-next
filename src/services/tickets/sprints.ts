import { apiClient } from "@services/api"
import { uiText } from "@shared/i18n/text"
import { createSprintClient } from "./sprintProtocol"

export type * from "./sprintProtocol"
export { sprintFilterKey } from "./sprintProtocol"
export const { sprintClient, assertSprintSnapshot } = createSprintClient(apiClient, () => new Error(uiText("project_work_inconsistent")))
