import type { createComposerCommands } from "../commands/createComposerCommands"
import type { createSessionLoopStatus } from "./createSessionLoopStatus"

export type SessionFeaturePage = "guide" | "goal" | "loop"

export function intervalUnit(seconds: number) {
  return seconds % 3600 === 0 ? 3600 : seconds % 60 === 0 ? 60 : 1
}

export function formatLoopInterval(seconds: number, locale: string) {
  const divisor = intervalUnit(seconds)
  return new Intl.NumberFormat(locale, { style: "unit", unitDisplay: "long",
    unit: divisor === 3600 ? "hour" : divisor === 60 ? "minute" : "second" }).format(seconds / divisor)
}

// The composer owns the session guards and the single loop status subscription.
export interface SessionFeatureTools {
  readonly sessionId: string | null
  loop: ReturnType<typeof createSessionLoopStatus>
  commands: Pick<ReturnType<typeof createComposerCommands>, "controlLoop" | "loopControlUnavailable" | "scheduleLoop" | "featureBlocked" | "saveGoal">
}
