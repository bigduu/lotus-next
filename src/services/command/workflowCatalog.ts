import { uiText } from "@shared/i18n/text"
import { apiClient } from "../api"

import { workflowCatalogClient } from "../workflow/catalogProtocol"

export type { WorkflowSource, WorkflowCatalogEntry, WorkflowCatalog, TypedWorkflowDraft } from "../workflow/catalogProtocol"

const catalog = workflowCatalogClient(apiClient, uiText)
export const { parseWorkflowCatalog, parseWorkflowArguments, getWorkflowCatalog } = catalog
export const validateWorkflowSchema: typeof catalog.validateWorkflowSchema = catalog.validateWorkflowSchema
