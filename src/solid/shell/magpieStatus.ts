import { createContext } from "solid-js"
import type { MagpieHandoff } from "@services/config/magpieProtocol"

// Settings shares its owner's read-only poll, even while the home notice is
// hidden. Keep the selection scoped to this Bamboo connection and window.
export const MagpieStatus = createContext<(() => MagpieHandoff | undefined) | null>(null)
