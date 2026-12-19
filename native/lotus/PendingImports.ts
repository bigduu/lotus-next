import { signal } from "nsh"

// A pending receipt belongs to the Bamboo origin, even when a pane is closed,
// a new split is connected, or the user leaves settings before verification.
const operations = signal(new Map<string, string>())
export const pendingImports = {
  has: (base: string) => operations().has(base),
  get: (base: string) => operations().get(base),
  set(base: string, operation: string) {
    operations.set(new Map(operations()).set(base, operation))
  },
  delete(base: string) {
    const next = new Map(operations())
    next.delete(base)
    operations.set(next)
  },
}
