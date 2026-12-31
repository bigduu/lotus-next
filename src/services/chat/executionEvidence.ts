/** Public, run-scoped observations. Keep only the known statuses. */
export const isRetryRunId = (value: unknown): value is string =>
  typeof value === "string" && /^[!-~]{1,128}$/.test(value)

const dispatch = (value: unknown) => value === "held" || value === "failed" ||
  value === "attempted" || value === "not_attempted" || value === "unknown" ? value : null

type Leg = NonNullable<ReturnType<typeof dispatch>>
export type ImageRequestStatus = { chat: Leg; vision: Leg }

export function readImageRequestStatus(
  session: string,
  event: { session_id?: unknown; run_id?: unknown; chat?: unknown; vision?: unknown },
) {
  const chat = dispatch(event.chat), vision = dispatch(event.vision)
  if (event.session_id !== session || !isRetryRunId(event.run_id) || !chat || chat === "failed" || !vision) return
  return { run: event.run_id, status: { chat, vision } as const }
}
