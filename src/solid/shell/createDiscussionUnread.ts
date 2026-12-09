import { createEffect, createSignal } from "solid-js"
import { isApiError } from "@services/api"
import { discussionsService, type DiscussionActivity, type DiscussionBinding } from "@services/discussions"

const READ_KEY = "lotus-next.discussion-read.v1:"
const REFRESH_INTERVAL = 4000

type Room = {
  activity: DiscussionActivity
  key: string
  readThrough: number
  displayed: Set<number>
}

type Status = { readerId: string; unread: boolean }

function parsePosition(value: string | null): number | undefined {
  if (value === null || !/^\d+$/.test(value)) return undefined
  const sequence = Number(value)
  return Number.isSafeInteger(sequence) ? sequence : undefined
}

function storedPosition(key: string): number | undefined {
  try { return parsePosition(localStorage.getItem(key)) } catch { return undefined }
}

function savePosition(room: Room, through: number) {
  const stored = storedPosition(room.key)
  room.readThrough = Math.max(room.readThrough, stored ?? 0, through)
  for (const sequence of room.displayed) {
    if (sequence <= room.readThrough) room.displayed.delete(sequence)
  }
  if (stored !== room.readThrough) {
    try { localStorage.setItem(room.key, String(room.readThrough)) } catch { /* Keep the position for this visit. */ }
  }
}

function validActivity(item: DiscussionActivity): boolean {
  return !!item && typeof item.group_id === "string" && item.group_id.length > 0
    && typeof item.member_id === "string" && item.member_id.length > 0
    && Number.isSafeInteger(item.last_sequence) && Number.isSafeInteger(item.last_incoming_sequence)
    && item.last_incoming_sequence >= 0 && item.last_incoming_sequence <= item.last_sequence
}

/** Track private, contiguous reading positions alongside the Host's batched activity signal. */
export function createDiscussionUnread(scope: () => string | null, online: () => boolean) {
  let activeScope: string | null = null
  let rooms = new Map<string, Room>()
  let refreshActivity: (() => void) | undefined
  const [statuses, setStatuses] = createSignal<ReadonlyMap<string, Status>>(new Map(), {
    equals: (a, b) => a.size === b.size && [...b].every(([id, status]) =>
      a.get(id)?.readerId === status.readerId && a.get(id)?.unread === status.unread),
  })

  const publish = () => {
    setStatuses(new Map([...rooms].map(([id, room]) => [id, {
      readerId: room.activity.member_id,
      unread: room.activity.last_incoming_sequence > room.readThrough,
    }])))
  }

  createEffect(scope, (current) => {
    activeScope = current
    rooms = new Map()
    publish()
    if (!current) return

    const controller = new AbortController()
    let fetching = false
    const update = async () => {
      if (fetching || !online() || document.visibilityState === "hidden") return
      fetching = true
      try {
        const items = await discussionsService.activity(controller.signal)
        if (controller.signal.aborted || scope() !== current || !Array.isArray(items)) return
        const next = new Map<string, Room>()
        for (const activity of items) {
          if (!validActivity(activity)) continue
          const key = READ_KEY + JSON.stringify([current, activity.group_id, activity.member_id])
          const previous = rooms.get(activity.group_id)
          const room = previous?.key === key ? previous : undefined
          if (room) {
            room.activity = activity
            next.set(activity.group_id, room)
          } else {
            // On first observation, start tracking new posts after the room's existing history.
            const created = { activity, key, readThrough: storedPosition(key) ?? activity.last_sequence, displayed: new Set<number>() }
            savePosition(created, created.readThrough)
            next.set(activity.group_id, created)
          }
        }
        rooms = next
        publish()
      } catch (error) {
        if (!controller.signal.aborted && scope() === current && isApiError(error)
          && [401, 403, 404].includes(error.status)) {
          rooms.clear()
          publish()
        }
      } finally {
        fetching = false
      }
    }
    const sync = () => { void update() }
    const storageChanged = (event: StorageEvent) => {
      if (!event.key?.startsWith(READ_KEY)) return
      const room = [...rooms.values()].find(candidate => candidate.key === event.key)
      const through = parsePosition(event.newValue)
      if (!room || through === undefined) return
      savePosition(room, through)
      publish()
    }
    refreshActivity = sync
    sync()
    const interval = window.setInterval(sync, REFRESH_INTERVAL)
    document.addEventListener("visibilitychange", sync)
    window.addEventListener("online", sync)
    window.addEventListener("storage", storageChanged)
    return () => {
      controller.abort()
      refreshActivity = undefined
      window.clearInterval(interval)
      document.removeEventListener("visibilitychange", sync)
      window.removeEventListener("online", sync)
      window.removeEventListener("storage", storageChanged)
    }
  })
  createEffect(online, (available) => { if (available) refreshActivity?.() })

  const status = (binding: DiscussionBinding) => {
    if (!scope() || scope() !== activeScope) return undefined
    const value = statuses().get(binding.group_id)
    return value?.readerId === binding.member.id ? value : undefined
  }
  const currentRoom = (binding: DiscussionBinding) => {
    if (!scope() || scope() !== activeScope) return undefined
    const room = rooms.get(binding.group_id)
    return room?.activity.member_id === binding.member.id ? room : undefined
  }

  const recordDisplayed = (binding: DiscussionBinding, displayed: readonly number[], own: readonly number[]) => {
    const room = currentRoom(binding)
    if (!room || document.visibilityState === "hidden") return
    for (const sequence of [...displayed, ...own]) {
      if (sequence > room.readThrough) room.displayed.add(sequence)
    }
    let through = room.readThrough
    // A latest window or scroll jump can leave an unseen gap before these rows.
    while (room.displayed.has(through + 1)) through++
    if (through === room.readThrough) return
    savePosition(room, through)
    publish()
  }

  const markRead = (binding: DiscussionBinding) => {
    const room = currentRoom(binding)
    if (!room) return
    savePosition(room, room.activity.last_sequence)
    publish()
  }

  return { status, recordDisplayed, markRead }
}
