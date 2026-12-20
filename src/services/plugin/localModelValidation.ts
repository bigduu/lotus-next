export interface MiniLMState {
  status: "missing" | "invalid" | "downloading" | "ready" | "failed"
  received_bytes: number
  total_bytes: number
  error?: "network" | "integrity" | "storage" | "internal"
}

export function parseState(value: unknown): MiniLMState {
  const { status, received_bytes, total_bytes, error } = (value ?? {}) as Partial<MiniLMState>
  if ((status !== "missing" && status !== "invalid" && status !== "downloading" && status !== "ready" && status !== "failed")
    || typeof received_bytes !== "number" || !Number.isSafeInteger(received_bytes) || received_bytes < 0
    || typeof total_bytes !== "number" || !Number.isSafeInteger(total_bytes) || total_bytes <= 0
    || received_bytes > total_bytes
    || (error != null && error !== "network" && error !== "integrity" && error !== "storage" && error !== "internal")
    || (status === "ready" && error != null)) {
    throw new Error("Invalid MiniLM status")
  }
  return { status, received_bytes, total_bytes, error: error ?? undefined }
}
