import { expect, it } from "vitest"
import { draftLifetime, expireAttempt, validDesktopDraft } from "./desktopDrafts"

const image = { id: "one", size: 1, name: "one.png", type: "image/png", base64: "YQ==" }
const now = Date.now()
const row = { scope: "owner", key: "", revision: "a", content: "", attachments: [image], updatedAt: now }

it("accepts old drafts or a review flag, never a mixed first-image receipt or an unclear flag", () => {
  expect(validDesktopDraft(row, now)).toBe(true)
  const pending = { ...row, unconfirmed: true as const }
  expect(validDesktopDraft(pending, now)).toBe(true)
  expect(validDesktopDraft({ ...pending, unconfirmed: "unknown" as unknown as true }, now)).toBe(false)
  const attempt = { id: crypto.randomUUID(), body: "{}", revision: "a", startedAt: now }
  expect(validDesktopDraft({ ...row, attempt }, now)).toBe(true)
  expect(validDesktopDraft({ ...pending, attempt }, now)).toBe(false)
})

it("bounds draft size, rejects missing image data and expires even a pending original request", () => {
  expect(validDesktopDraft(row, now)).toBe(true)
  expect(validDesktopDraft(row, now - 1)).toBe(false)
  expect(validDesktopDraft(row, now + draftLifetime)).toBe(false)
  expect(validDesktopDraft({ ...row, attachments: [{ ...image, base64: "" }] }, now)).toBe(false)
  expect(validDesktopDraft({ ...row, attachments: Array(129).fill(image) }, now)).toBe(false)
  const attempt = { id: crypto.randomUUID(), body: "{}", revision: "b", startedAt: now - draftLifetime }
  expect(validDesktopDraft({ ...row, attempt }, now)).toBe(false)
  expect(expireAttempt({ ...row, attempt }, now)).toEqual(row)
  expect(expireAttempt({ ...row, revision: "b", attempt }, now)).toBeUndefined()
})
