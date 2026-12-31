import { readSession, type SessionSnapshot } from "./BambooSession"
import { isLocalTextChatId, loopback } from "./LocalChat"
import { checkOwner } from "./settingsCatalog"

// A temporary first message belongs to its original text-only session, never
// to the user's ordinary New Session editor or its saved recovery record.
export type PhotoOrigin = {
  session: string
  local: boolean
  birth?: string
  created?: string
}

// A moved draft starts an ordinary chat. Even a malformed Quick id cannot
// establish a new ordinary destination for the photo receipt.
export function photoDestination(source: string, session: string) {
  return !!session && session === session.trim() && session !== source && !session.startsWith("local-chat-")
}

export function photoSource(base: string, session: string, seen: SessionSnapshot | null, refused: boolean): PhotoOrigin | undefined {
  if (!session || !seen || !seen.canSend || !loopback(base)) return
  if (seen.localText) {
    if (!isLocalTextChatId(session) || !seen.created) return
  } else if (!refused || !seen.birth) return
  return { session, local: !!seen.localText, birth: seen.birth, created: seen.created }
}

// The same local port and session ID can be reused. Verify the source before
// giving it any edited text or uploading the draft from a resumed review.
export async function verifyPhotoSource(base: string, from: PhotoOrigin, current: () => boolean) {
  try {
    if (!current() || !loopback(base) || !await checkOwner(base) || !current()) return false
    const next = await readSession({ base, session: from.session })
    return current() && next.birth === from.birth && next.created === from.created &&
      !!next.localText === from.local && next.canSend
  } catch {
    return false
  }
}
