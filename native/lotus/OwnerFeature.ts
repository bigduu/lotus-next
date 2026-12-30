import { BambooResponseError } from "./BambooSession"
import { checkOwner } from "./settingsCatalog"

// Capability flags are advisory. Recheck the owner before a private action.
// Distinguish explicit loss of access from an unreachable server.
export async function ownerFeature(base: string, feature: string) {
  let offered = false
  try {
    return await checkOwner(base, (caps) => { offered = caps.includes(feature) }) && offered
  } catch (error) {
    if (error instanceof BambooResponseError && [401, 403].includes(error.status)) return false
    throw error
  }
}
