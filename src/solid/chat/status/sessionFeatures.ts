import type { createComposerCommands } from "../commands/createComposerCommands"
import type { createSessionLoopStatus } from "./createSessionLoopStatus"

export type SessionFeaturePage = "guide" | "goal" | "loop"

// The composer owns the session guards and the single loop status subscription.
export interface SessionFeatureTools {
  readonly sessionId: string | null
  loop: ReturnType<typeof createSessionLoopStatus>
  commands: Pick<ReturnType<typeof createComposerCommands>, "controlLoop" | "scheduleLoop" | "featureBlocked" | "saveGoal">
}
