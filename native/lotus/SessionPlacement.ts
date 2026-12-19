import type { SessionItem } from "./BambooChat"
import { request, sessionURL, validRevision } from "./BambooSession"
import { isRecord } from "./messageProjection"
import { checkOwner } from "./settingsCatalog"

export type Origin = { base: string; session: string; project: string | null; created: string }
export type PlacementKind = "category" | "section"
export type Placement = {
  origin: Origin
  kind: PlacementKind
  current: string | null
  options: { value: string; label: string }[]
  etag: string
  project?: Project
}
type Section = { id: string; name: string }
type Sidebar = { sections: Section[]; session_sections: Record<string, string | null>; hidden_legacy: boolean }
type Project = { name: string; revision: number; sidebar: Sidebar; legacy?: string }
const valid = (id: unknown): id is string =>
  typeof id === "string" && !!id.trim() && id !== "." && id !== ".." && id.length <= 256
function check(ok: unknown): asserts ok {
  if (!ok) throw Error("无法核对变更，请刷新后重试")
}
export function originOf(base: string, session: SessionItem): Origin | null {
  const item = session as SessionItem & { kind?: string; project_id?: string | null; created_at?: string }
  if (
    !base ||
    item.kind !== "root" ||
    !valid(item.id) ||
    item.id === "bamboo-default-supervisor" ||
    !item.created_at ||
    !Number.isFinite(Date.parse(item.created_at)) ||
    !(item.project_id === null || valid(item.project_id))
  )
    return null
  return { base, session: item.id, created: item.created_at, project: item.project_id }
}
export function normalizeLabel(label: string) {
  if (/[\p{Cc}\p{Cs}]/u.test(label)) return null
  const name = label.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "")
  return name && [...name].length <= 80 ? name : null
}
const noCache = { "Cache-Control": "no-cache" }
export const projectPath = (base: string, id: string) => {
  check(valid(id))
  return base + "/api/v1/projects/" + encodeURIComponent(id)
}
export async function categories(base: string, project: string) {
  const data = await (await request(projectPath(base, project) + "/session-categories", { headers: noCache })).json()
  check(Array.isArray(data?.categories))
  const names: string[] = data.categories.map((entry: unknown) => {
    check(
      isRecord(entry) &&
        typeof entry.name === "string" &&
        entry.name === normalizeLabel(entry.name) &&
        typeof entry.session_count === "number" &&
        Number.isSafeInteger(entry.session_count) &&
        entry.session_count >= 0,
    )
    return entry.name
  })
  check(new Set(names).size === names.length)
  return names
}
async function snapshot(origin: Origin, response: Response) {
  const { session } = await response.json(),
    etag = response.headers.get("ETag")
  check(
    session?.id === origin.session &&
      session.kind === "root" &&
      session.project_id === origin.project &&
      session.created_at === origin.created &&
      Number.isFinite(Date.parse(session.updated_at)) &&
      validRevision(etag),
  )
  check(
    session.category === null ||
      (typeof session.category === "string" && normalizeLabel(session.category) === session.category),
  )
  return { current: session.category as string | null, etag }
}
export function projectSnapshot(id: string, value: unknown): Project {
  check(
    isRecord(value) &&
      value.id === id &&
      value.status === "active" &&
      valid(value.name) &&
      typeof value.revision === "number" &&
      Number.isSafeInteger(value.revision) &&
      value.revision >= 0,
  )
  const sidebar = value.sidebar === null ? { sections: [], session_sections: {}, hidden_legacy: false } : value.sidebar
  check(
    isRecord(sidebar) &&
      Object.keys(sidebar).every((k) => ["sections", "session_sections", "hidden_legacy"].includes(k)) &&
      Array.isArray(sidebar.sections) &&
      isRecord(sidebar.session_sections) &&
      typeof sidebar.hidden_legacy === "boolean",
  )
  const seen = new Set(["legacy"])
  for (const row of sidebar.sections) {
    check(
      isRecord(row) && valid(row.id) && !seen.has(row.id) && valid(row.name) && normalizeLabel(row.name) === row.name,
    )
    seen.add(row.id)
  }
  for (const [session, selected] of Object.entries(sidebar.session_sections)) {
    check(valid(session) && (selected === null || (valid(selected) && seen.has(selected))))
  }
  const legacy = valid(value.section) && !sidebar.hidden_legacy ? value.section : undefined
  return { name: value.name, revision: value.revision, sidebar: sidebar as Sidebar, legacy }
}
const mapped = (p: Project, sid: string) =>
  Object.hasOwn(p.sidebar.session_sections, sid) ? p.sidebar.session_sections[sid] : null
export async function readPlacement(origin: Origin, kind: PlacementKind, active: () => boolean): Promise<Placement> {
  const { base, project, session } = origin
  check(active() && session !== "bamboo-default-supervisor")
  const record = await snapshot(origin, await request(sessionURL(origin), { headers: noCache }))
  check(active())
  if (kind === "category") {
    const labels = project ? await categories(base, project) : []
    if (record.current && !labels.includes(record.current)) labels.unshift(record.current)
    check(active())
    return { origin, kind, ...record, options: labels.map((label) => ({ value: label, label })) }
  }
  check(project && (await checkOwner(base)) && active())
  const p = projectSnapshot(project, await (await request(projectPath(base, project), { headers: noCache })).json())
  const sections = p.legacy ? [{ id: "legacy", name: p.legacy }, ...p.sidebar.sections] : p.sidebar.sections
  const current = mapped(p, session)
  check(active() && (!current || sections.some((s) => s.id === current)))
  return {
    origin,
    kind,
    current,
    etag: record.etag,
    options: sections.map((s) => ({ value: s.id, label: s.name })),
    project: p,
  }
}
function headers(etag: string) {
  return { ...noCache, "If-Match": etag, "Content-Type": "application/json" }
}
export async function writePlacement(
  old: Placement,
  value: string | null,
  create: string | null,
  active: () => boolean,
) {
  const { origin, kind } = old
  const { base, session, project } = origin
  check(
    active() &&
      (value === null || old.options.some((o) => o.value === value)) &&
      (!create || normalizeLabel(create) === create),
  )
  if (kind === "category") {
    const category = create ?? value
    check(category !== old.current)
    const result = await snapshot(
      origin,
      await request(sessionURL(origin), {
        method: "PATCH",
        headers: headers(old.etag),
        body: JSON.stringify({ category }),
      }),
    )
    check(
      active() &&
        BigInt(result.etag.slice(1, -1)) === BigInt(old.etag.slice(1, -1)) + 1n &&
        result.current === category,
    )
    const verify = await snapshot(origin, await request(sessionURL(origin), { headers: noCache }))
    check(active() && verify.current === category && verify.etag === result.etag)
    return
  }
  check(project && old.project && (await checkOwner(base)) && active())
  const before = await snapshot(origin, await request(sessionURL(origin), { headers: noCache }))
  check(active() && before.etag === old.etag)
  const selected = create ? "section:" + crypto.randomUUID() : value
  check(
    selected !== old.current &&
      (!create || !old.options.some((o) => o.label.toLocaleLowerCase() === create.toLocaleLowerCase())),
  )
  const previous = old.project.sidebar
  const sidebar: Sidebar = {
    ...previous,
    sections: create && selected ? [...previous.sections, { id: selected, name: create }] : previous.sections,
    session_sections: { ...previous.session_sections, [session]: selected },
  }
  const path = projectPath(base, project)
  const saved = projectSnapshot(
    project,
    await (
      await request(path, {
        method: "PATCH",
        headers: headers('"' + old.project.revision + '"'),
        body: JSON.stringify({ sidebar }),
      })
    ).json(),
  )
  check(active() && saved.revision === old.project.revision + 1 && mapped(saved, session) === selected)
  const verify = projectSnapshot(project, await (await request(path, { headers: noCache })).json())
  check(
    active() &&
      verify.revision === saved.revision &&
      mapped(verify, session) === selected &&
      (!create || verify.sidebar.sections.some((s) => s.name === create && s.id === selected)),
  )
}
