// These records describe a decision made by the Host. A navigation reference
// never grants a mutation or permission to answer for another session.
export interface ScopedAction {
  target_kind: "ticket" | "worker"
  target_id: string
  display: string
  action: string
  responsible: string
  reason: string | null
  allowed: boolean
  revision?: number
  reference?: string
  expires_at?: string
}

export function validActions(items: unknown): items is ScopedAction[] {
  return Array.isArray(items) && items.length <= 80 && items.every(item =>
    (item?.target_kind === "worker" || item?.target_kind === "ticket") &&
    [item.target_id, item.display, item.action, item.responsible].every(v => typeof v === "string" && v.trim()) &&
    (item.reason === null || typeof item.reason === "string") && typeof item.allowed === "boolean")
}

export function liveNavigation(item: ScopedAction) {
  return typeof item.reference === "string" && !!item.reference &&
    typeof item.expires_at === "string" && Date.parse(item.expires_at) > Date.now()
}
