import { projectText } from "./locales/project"
import { signal } from "nsh"
import { text } from "./preferences"
import { ensure, projectClient, safeId } from "./ProjectService"
import { request, sessionURL } from "./BambooSession"

type DreamHost = {
  base(): string
  selected(): string
  owner(): boolean
  connecting(): boolean
  info(): { created?: string; projectId?: string; localText?: boolean } | null
  notice: { set(message: string): void }
}

const pending = signal<readonly string[]>([])
const key = (c: DreamHost) => JSON.stringify([c.base(), c.info()?.projectId])
export const dreamRunning = (c: DreamHost) => pending().includes(key(c))

export function canDream(c: DreamHost) {
  const current = c.info()
  return !!(
    c.owner() &&
    !c.connecting() &&
    c.base() &&
    safeId(c.selected()) &&
    safeId(current?.projectId) &&
    current?.created &&
    Number.isFinite(Date.parse(current.created)) &&
    !current.localText
  )
}

export async function runProjectDream(c: DreamHost) {
  if (!canDream(c) || dreamRunning(c)) return
  const project = c.info()!.projectId!
  const created = c.info()!.created!
  const target = { base: c.base(), session: c.selected() }
  const job = key(c)
  const current = () =>
    canDream(c) && key(c) === job && c.selected() === target.session && c.info()?.created === created
  pending.set([...pending(), job])
  c.notice.set(text("project_dream_running"))
  try {
    const api = projectClient(target.base, current)
    await api.owner()
    await api.session(target.session, project, created)
    ensure(current())
    const response = await request(sessionURL(target) + "/project-dream/run", { method: "POST" }, 300000)
    const result = await response.json()
    ensure(
      result?.success === true &&
        result.session_id === target.session &&
        result.project_id === project &&
        typeof result.dream_generated === "boolean",
    )
    if (current()) c.notice.set(text(result.dream_generated ? "project_dream_updated" : "project_dream_unchanged"))
  } catch {
    if (current()) c.notice.set(text("project_dream_failed") + projectText("dreamError"))
  } finally {
    pending.set(pending().filter((item) => item !== job))
  }
}
