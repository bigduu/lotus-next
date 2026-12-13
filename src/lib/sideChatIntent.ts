import type { SideChatQuote } from "@services/chat/sideChat"

export type SideChatIntent = { prompt?: string; quote?: SideChatQuote; onApplied?: () => void }
export type PendingSideChatIntent = SideChatIntent & { token: number }
/** An explicit open of the pane, which is the only request that may focus the composer. */
export type SideChatFocusRequest = { token: number }
