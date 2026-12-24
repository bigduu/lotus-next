import { evaluate } from "./sandbox"
import type { Job } from "./types"

self.onmessage = async (event: MessageEvent<Job>) => {
  try {
    self.postMessage(await evaluate(event.data))
  } catch {
    self.postMessage(null)
  }
}
