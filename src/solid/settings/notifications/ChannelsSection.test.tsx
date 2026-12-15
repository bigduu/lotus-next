import { render } from "@solidjs/web"
import { flush } from "solid-js"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import type { NotificationConfigEnvelope } from "@services/notification/notificationChannelsApi"
import i18n from "@shared/i18n/runtime"
import { ChannelsSection } from "./ChannelsSection"

const { readChannels, saveChannels } = vi.hoisted(() => ({
  readChannels: vi.fn<(options: RequestInit) => Promise<NotificationConfigEnvelope>>(),
  saveChannels: vi.fn<() => Promise<NotificationConfigEnvelope>>(),
}))
vi.mock("@services/notification/notificationChannelsApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@services/notification/notificationChannelsApi")>()),
  getNotificationChannelsConfig: readChannels,
  putNotificationChannelsConfig: saveChannels,
}))

function authority(revision: number, topic: string): NotificationConfigEnvelope {
  const credential = { credentialRef: null, state: "missing", configured: false } as const
  return {
    revision, status: "healthy", source: "file", sourcePath: "/fixture/notifications.json",
    loadedAt: "2026-09-04T01:02:03Z", lastError: null, credentialRevision: 0,
    credentialStatus: "missing", credentialSource: "default", credentialLastError: null,
    data: {
      desktop: { enabled: null },
      ntfy: { enabled: false, baseUrl: "https://ntfy.sh", topic, credential },
      bark: { enabled: false, baseUrl: "https://api.day.app", credential },
    },
  }
}

let host: HTMLDivElement
let dispose: (() => void) | undefined
const topic = () => host.querySelector<HTMLInputElement>('input[placeholder="my-bamboo-topic"]')

beforeEach(async () => {
  await i18n.changeLanguage("en-US")
  host = document.body.appendChild(document.createElement("div"))
})

afterEach(() => {
  dispose?.()
  dispose = undefined
  host.remove()
  readChannels.mockReset()
  saveChannels.mockReset()
})

it("aborts the obsolete channel read when settings unmount", async () => {
  let resolveObsolete!: (result: NotificationConfigEnvelope) => void
  const obsolete = new Promise<NotificationConfigEnvelope>((resolve) => { resolveObsolete = resolve })
  readChannels.mockReturnValueOnce(obsolete).mockResolvedValueOnce(authority(8, "current"))
  dispose = render(() => <ChannelsSection />, host)
  await vi.waitFor(() => expect(readChannels).toHaveBeenCalledTimes(1))
  const [{ signal }] = readChannels.mock.calls[0]
  dispose()
  expect(signal?.aborted).toBe(true)

  dispose = render(() => <ChannelsSection />, host)
  await vi.waitFor(() => expect(topic()?.value).toBe("current"))
  resolveObsolete(authority(7, "obsolete"))
  await obsolete
  flush()
  expect(topic()?.value).toBe("current")
})

it("ignores an uncertain save completion after leaving the channel editor", async () => {
  let rejectSave!: (error: Error) => void
  const lateSave = new Promise<NotificationConfigEnvelope>((_, reject) => { rejectSave = reject })
  readChannels.mockResolvedValueOnce(authority(7, "saved"))
  saveChannels.mockReturnValueOnce(lateSave)
  dispose = render(() => <ChannelsSection />, host)
  await vi.waitFor(() => expect(topic()?.value).toBe("saved"))
  const save = [...host.querySelectorAll("button")].find((button) => button.textContent === "Save channel settings")
  expect(save).toBeDefined()
  save?.click()
  expect(saveChannels).toHaveBeenCalledTimes(1)
  dispose()
  dispose = undefined

  rejectSave(new Error("Fixture response was lost"))
  await lateSave.catch(() => {})
  flush()
  expect(readChannels).toHaveBeenCalledTimes(1)
  expect(host.textContent).toBe("")
})

it("follows clean file edits and keeps a conflicting channel draft for review", async () => {
  let changed!: (invalid: boolean) => void
  const stop = vi.fn()
  readChannels.mockResolvedValueOnce(authority(1, "initial"))
    .mockResolvedValueOnce(authority(2, "disk"))
    .mockResolvedValueOnce(authority(3, "later"))
  dispose = render(() => <ChannelsSection observeChanges={(listener) => { changed = listener; return stop }} />, host)
  await vi.waitFor(() => expect(topic()?.value).toBe("initial"))
  changed(false)
  await vi.waitFor(() => expect(topic()?.value).toBe("disk"))
  const field = topic()!
  field.value = "draft"
  field.dispatchEvent(new Event("input", { bubbles: true }))
  flush()
  changed(false)
  await vi.waitFor(() => expect(readChannels).toHaveBeenCalledTimes(3))
  await vi.waitFor(() => expect(host.textContent).toContain(i18n.t("ui.settings_field_conflict")))
  expect(topic()?.value).toBe("draft")
  expect(saveChannels).not.toHaveBeenCalled()
  dispose()
  dispose = undefined
  expect(stop).toHaveBeenCalledOnce()
})
