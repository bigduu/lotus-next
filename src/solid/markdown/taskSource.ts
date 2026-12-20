import type { TaskItem } from "@services/chat/AgentService"
import { createContext, type Accessor } from "solid-js"

/** Supplied by the owner of a root transcript, never resolved from answer text. */
export const TaskSource = createContext<Accessor<readonly TaskItem[] | undefined> | null>(null)
