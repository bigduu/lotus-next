import type { TaskItem } from "@services/chat/AgentService"
import type { JSX } from "@solidjs/web"
import { createContext, type Accessor } from "solid-js"

/** Supplied by the owner of a root transcript, never resolved from answer text. */
export const TaskSource = createContext<{
  items: Accessor<readonly TaskItem[] | undefined>
  review?: () => JSX.Element
} | null>(null)
