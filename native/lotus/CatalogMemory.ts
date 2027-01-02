import { MemoryService, JianduMemoryApiError } from "../../src/services/memory/jianduContract"
import { sendRequest } from "./BambooSession"
import { ensure } from "./ProviderAPI"

// Keep aggregate reads and project operations on the same validated wire contract.
export function memoryClient(base: string, current: () => boolean = () => true) {
  async function call(path: string, body?: unknown) {
    ensure(current() && !/^(sessions\/)(?:\.|\.\.)$/.test(path))
    const aggregate = path === "metrics/memory/summary"
    const result = await sendRequest(
      base + "/api/v1/" + path,
      body
        ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
        : { cache: "no-store" },
      aggregate ? 10000 : 30000,
    )
    ensure(current())
    if (!result.ok) throw result.status
    try {
      return await result.json()
    } catch {
      throw new JianduMemoryApiError("malformed_response")
    }
  }
  return new MemoryService({
    get: (path) => call(path),
    post: call,
    status: (e) => (typeof e === "number" ? e : undefined),
  })
}

export type OverviewIssue = "access_denied" | "malformed_response" | "context_unavailable" | "request_failed"

export function overviewIssue(error: unknown): OverviewIssue {
  if (error instanceof JianduMemoryApiError) {
    const code = error.code
    if (code === "request_failed" || code === "access_denied" || code === "malformed_response") return code
  }
  return "context_unavailable"
}
