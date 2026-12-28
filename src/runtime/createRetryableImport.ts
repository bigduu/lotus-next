import { importWithLocalPreloadRecovery } from "./preloadErrorPolicy"

// Browsers remember rejected module URLs for the entire document. Share the
// current download and let the next explicit request choose a fresh URL.
// Keep the static import separate so Vite retains its CSS preload list.
export function createRetryableImport<T>(initial: () => Promise<T>, retry: (attempt: number) => Promise<T>) {
  let active: Promise<T> | undefined
  let attempt = 0
  return () => {
    if (!active) {
      active = importWithLocalPreloadRecovery(attempt === 0 ? initial : () => retry(attempt)).catch(error => {
        attempt++
        active = undefined
        throw error
      })
    }
    return active
  }
}
