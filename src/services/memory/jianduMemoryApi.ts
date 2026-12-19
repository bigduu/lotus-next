import { apiClient, isApiError } from "../api"
import { MemoryService } from "./jianduContract"
export * from "./jianduContract"

export class JianduMemoryApi extends MemoryService {
  constructor() {
    super({
      get: (path) => apiClient.get<unknown>(path),
      post: (path, body) => apiClient.post<unknown>(path, body),
      status: (error) => isApiError(error) ? error.status : undefined,
    })
  }
}

export const jianduMemoryApi = new JianduMemoryApi()
