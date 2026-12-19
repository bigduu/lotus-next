import { apiClient } from "../api"
import { createMagpieHandoff } from "./magpieProtocol"

export * from "./magpieProtocol"
export const magpieHandoffService = createMagpieHandoff(apiClient)
