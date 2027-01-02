import { isLocalTextChatId } from "./LocalChat"
import { shell } from "./locales/shell"
import { isRecord } from "./messageProjection"
import {
  BambooResponseError, SessionIdentityError, decodeSession, request, sessionURL, validRevision,
  type SessionLifetime, type SessionSnapshot,
} from "./BambooSession"
import { historyTarget, type BatchItem, type Listed } from "./SessionBatch"

export type SidebarEdit = { title: string } | { pinned: boolean }
type TitleState = { title_generated?: boolean; title_version?: number }
type Target = BatchItem & TitleState & { witnessed: boolean }
type Receipt = { etag: string; snapshot: SessionSnapshot; fields: Pick<Target, "title" | "pinned"> & TitleState }

// Only the evidence for this one conditional edit survives a lost response.
// Never keep a whole session, its model or its workspace in the check queue.
export interface SidebarCheck {
  target: Target
  peer?: Target | null
  edit: SidebarEdit
  etag: string
  epoch?: number
  before: Receipt["fields"]
}

export interface SidebarView {
  target: Target | null
  participates: boolean
  connected(): boolean
  authorized(): boolean
  detail(): SessionSnapshot | null
  current(): boolean
  publish(receipt: Receipt, readOnly?: boolean): void
}
export class SidebarChanged extends Error {
  constructor() {
    super(shell("sessionChanged"))
  }
}
const uncertain = () => Error(shell("unconfirmed"))

export function sidebarTarget(base: string, rows: (Listed & TitleState)[], sid: string, seen?: SessionLifetime) {
  const matches = rows.filter((row) => row.id === sid)
  if (matches.length !== 1 || isLocalTextChatId(sid)) return null
  const row = matches[0]
  const target = historyTarget(base, row, seen?.birth)
  if (
    !target ||
    (row.root_session_id != null && row.root_session_id !== sid) ||
    (seen && (target.created !== seen.created || target.birth !== seen.birth))
  ) return null
  return { ...target, witnessed: !!seen, title_generated: row.title_generated, title_version: row.title_version }
}

// Only an unwitnessed index row may learn a previously absent birth token.
// An observed detail with no token must not acquire one on the next read.
export function sameSidebarRow(target: Target, row: Target | null) {
  return !!row && target.base === row.base && target.session === row.session &&
    target.created === row.created && target.project === row.project &&
    (target.birth === row.birth || (!target.witnessed && !target.birth) || (!row.witnessed && !row.birth))
}

const revision = (etag: string) => BigInt(etag.slice(1, -1))

// Both panes can learn a newer version while a detail request is in flight.
export function verifySidebarVersion(receipt: Receipt, view: SidebarView, peer?: SidebarView) {
  for (const pane of [view, peer]) {
    if (!pane) continue
    if (!pane.current()) throw new SidebarChanged()
    const seen = pane.detail(), fresh = receipt.snapshot
    if (seen && validRevision(seen.etag)) {
      const latest = revision(seen.etag), incoming = revision(receipt.etag)
      if (latest > incoming || (latest === incoming && (
        seen.title !== fresh.title || seen.pinned !== fresh.pinned || seen.projectId !== fresh.projectId ||
        seen.rootMode?.epoch !== fresh.rootMode?.epoch
      ))) throw uncertain()
    }
    const version = pane.target?.title_version
    if (version !== undefined && (receipt.fields.title_version === undefined || receipt.fields.title_version < version))
      throw uncertain()
    if (pane.target?.title_generated !== undefined && receipt.fields.title_generated === undefined) throw uncertain()
  }
}

function definite(error: unknown): error is BambooResponseError {
  return error instanceof BambooResponseError && error.status >= 400 && error.status < 500
}

// Never infer a successful unpin from a missing property, or a completed
// manual rename solely from equal text. An automatic title can still be pending.
async function read(target: Target, current: () => boolean) {
  if (!current()) throw new SidebarChanged()
  const response = await request(sessionURL(target), { cache: "no-store", headers: { "Cache-Control": "no-cache" } })
  const { snapshot, raw } = await decodeSession(target, response)
  if (
    !current() || !isRecord(raw) || snapshot.localText || !validRevision(snapshot.etag) ||
    raw.kind !== "root" || raw.parent_session_id != null ||
    (raw.root_session_id != null && raw.root_session_id !== target.session) ||
    raw.project_id !== target.project || target.created !== snapshot.created ||
    ((target.witnessed || target.birth !== undefined) && target.birth !== snapshot.birth) ||
    (raw.root_mode_birth_token != null && raw.root_mode_birth_token !== snapshot.birth) ||
    (raw.root_mode_transition_epoch != null && !snapshot.birth) ||
    typeof raw.pinned !== "boolean" || typeof raw.title !== "string" ||
    (raw.title_generated !== undefined && typeof raw.title_generated !== "boolean") ||
    (raw.title_version !== undefined &&
      (typeof raw.title_version !== "number" || !Number.isSafeInteger(raw.title_version) || raw.title_version < 0))
  ) throw new SidebarChanged()
  return {
    snapshot, etag: snapshot.etag,
    fields: { pinned: raw.pinned, title: raw.title, title_generated: raw.title_generated, title_version: raw.title_version },
  }
}

export async function editSidebar(
  view: SidebarView,
  peer: SidebarView | undefined,
  edit: SidebarEdit,
  submitted: (check: SidebarCheck) => void,
): Promise<Receipt> {
  const current = () => view.current() && (!peer || peer.current())
  if (!current() || !view.target || (peer && !sameSidebarRow(view.target, peer.target))) {
    throw new SidebarChanged()
  }
  // A selected split chat may know a birth token absent from the list.
  const target = {
    ...view.target, birth: view.target.birth ?? peer?.target?.birth,
    witnessed: view.target.witnessed || !!peer?.target?.witnessed,
  }
  const before = await read(target, current)
  verifySidebarVersion(before, view, peer)
  if ("title" in edit) {
    if (before.fields.title === edit.title) {
      if (before.fields.title_generated === undefined) throw uncertain()
      if (before.fields.title_generated) return before
    }
    if (before.fields.title !== target.title ||
      (target.title_version !== undefined && target.title_version !== before.fields.title_version)) throw new SidebarChanged()
  } else if (before.fields.pinned === edit.pinned) return before

  // Exactly one conditional write. A lost reply consumes the retry budget.
  // A successful write followed by a transient failed read gets one extra GET.
  let reads = 1
  try {
    await request(sessionURL(target), {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "If-Match": before.etag },
      body: JSON.stringify(edit),
    })
    reads = 2
  } catch (error) {
    if (definite(error) && error.status !== 408) throw error
  }
  const check: SidebarCheck = {
    target: { ...target, birth: before.snapshot.birth, witnessed: true }, peer: peer?.target, edit,
    etag: before.etag, epoch: before.snapshot.rootMode?.epoch, before: before.fields,
  }
  submitted(check)
  return recheckSidebar(check, view, peer, reads)
}

function sameFields(row: Target, fields: Receipt["fields"]) {
  return row.title === fields.title && row.pinned === fields.pinned &&
    (row.title_version === undefined || row.title_version === fields.title_version) &&
    (row.title_generated === undefined || row.title_generated === fields.title_generated)
}

// The manual path starts here. It has no write or activation step. Bind the
// new read to the original detail, even when an index omits the birth token.
export async function recheckSidebar(
  check: SidebarCheck,
  view: SidebarView,
  peer?: SidebarView,
  reads = 1,
): Promise<Receipt> {
  const { target, edit, before } = check
  const current = () => view.current() && (!peer || peer.current())
  if (!sameSidebarRow(target, view.target) || (peer && !sameSidebarRow(target, peer.target)))
    throw new SidebarChanged()
  for (let attempt = 0; attempt < reads; ++attempt) {
    let fresh: Receipt
    try {
      fresh = await read(target, current)
    } catch (error) {
      if (error instanceof SessionIdentityError || error instanceof SidebarChanged || definite(error)) throw error
      if (!current()) throw new SidebarChanged()
      continue
    }
    if (!current() || fresh.snapshot.birth !== target.birth || fresh.snapshot.rootMode?.epoch !== check.epoch)
      throw new SidebarChanged()
    if (revision(fresh.etag) !== revision(check.etag) + 1n) throw uncertain()
    // A single metadata revision cannot also mutate the other sidebar field.
    // The index and durable revision may have been read at different instants.
    if ("title" in edit) {
      if (
        fresh.fields.pinned !== before.pinned ||
        fresh.fields.title !== edit.title ||
        fresh.fields.title_generated === false ||
        (before.title_generated !== undefined && fresh.fields.title_generated === undefined) ||
        (before.title_version !== undefined && fresh.fields.title_version !== before.title_version + 1)
      ) throw uncertain()
    } else if (
      fresh.fields.pinned !== edit.pinned ||
      fresh.fields.title !== before.title ||
      fresh.fields.title_version !== before.title_version ||
      fresh.fields.title_generated !== before.title_generated
    ) throw uncertain()
    // A later list may already reflect the change. Do not overwrite a
    // different concurrent edit, including one without an index revision.
    for (const pane of [view, peer]) {
      const row = pane?.target
      const listed = pane === view ? target : check.peer
      if (row && !(listed && sameFields(row, listed)) && !sameFields(row, before) && !sameFields(row, fresh.fields))
        throw uncertain()
    }
    return fresh
  }
  throw uncertain()
}
