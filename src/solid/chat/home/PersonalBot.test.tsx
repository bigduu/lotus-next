import { render } from "@solidjs/web"
import { createSignal, flush } from "solid-js"
import { afterEach, expect, it, vi } from "vitest"
import { DEFAULT_SUPERVISOR_SESSION_ID, sessionDisplayTitle } from "@/lib/supervisor"
import { isSupportedAppLocale, SUPPORTED_APP_LOCALES } from "@shared/i18n/localeOptions"
import { changeLocale } from "@shared/i18n/runtime"
import { uiLanguage, uiText } from "@shared/i18n/text"
import type { ChatItem } from "@shared/types/chatMessages"
import { PersonalBotHome, type PersonalBotActions } from "./PersonalBot"

vi.mock("@lucide/solid", () => {
  const icon = () => <svg aria-hidden="true" />
  return { Bell: icon, CalendarDays: icon, ChevronDown: icon, ChevronRight: icon,
    FolderClosed: icon, MessagesSquare: icon, NotebookTabs: icon, Sunrise: icon }
})

let dispose: (() => void) | undefined
const defaultLanguage = uiLanguage()
afterEach(async () => {
  dispose?.()
  document.body.replaceChildren()
  if (isSupportedAppLocale(defaultLanguage)) await changeLocale(defaultLanguage)
})

it("resolves only the built-in root's reserved names, preserving ordinary titles and aliases", () => {
  const chat = { id: DEFAULT_SUPERVISOR_SESSION_ID, title: "Supervisor", kind: "root" } as ChatItem
  const name = (overrides: Partial<ChatItem>) => sessionDisplayTitle({ ...chat, ...overrides }, "个人助手")
  expect(name({})).toBe("个人助手")
  expect(name({ title: "    " })).toBe("个人助手")
  expect(name({ title: "Personal Bot" })).toBe("个人助手")
  expect(name({ titleVersion: 0, title: "Supervisor" })).toBe("个人助手")
  expect(name({ titleVersion: 1, title: "Supervisor" })).toBe("Supervisor")
  expect(name({ titleVersion: 2, title: "Personal Bot" })).toBe("Personal Bot")
  expect(name({ title: "My Supervisor" })).toBe("My Supervisor")
  expect(name({ id: "ordinary" })).toBe("Supervisor")
  expect(name({ parentSessionId: "other" })).toBe("Supervisor")
  expect(name({ kind: "child" })).toBe("Supervisor")
  expect(chat.title).toBe("Supervisor")
})

it("updates each of the four starter labels and editable drafts when the language changes", async () => {
  const draft = vi.fn(() => true)
  const names = new Set<string>()
  const messages = new Set<string>()
  dispose = render(() => <PersonalBotHome actions={{ blocked: null, onDraft: draft }} />, document.body)
  for (const locale of SUPPORTED_APP_LOCALES) {
    await changeLocale(locale)
    flush()
    const buttons = [...document.querySelectorAll("button")]
    expect(buttons).toHaveLength(4)
    expect(document.querySelector("section")?.ariaLabel).toBe(uiText("personal_bot_title"))
    names.add(uiText("personal_bot_title"))
    for (const button of buttons) {
      expect(button.textContent).toContain(button.ariaLabel)
      expect(button.title).not.toMatch(/^ui\.|^$/)
      button.click()
      expect(draft).toHaveBeenLastCalledWith(button.title)
      messages.add(button.title)
    }
  }
  expect(names.size).toBe(SUPPORTED_APP_LOCALES.length)
  expect(messages.size).toBe(SUPPORTED_APP_LOCALES.length * 4)
})

it("disables draft insertion during work or an edit and opens Ledger only on request", () => {
  const open = vi.fn()
  const draft = vi.fn(() => true)
  const [blocked, setBlocked] = createSignal<PersonalBotActions["blocked"]>("busy")
  dispose = render(() => <PersonalBotHome actions={{ blocked: blocked(), onDraft: draft, onLedger: open }} />, document.body)
  for (const state of ["busy", "draft"] as const) {
    setBlocked(state)
    flush()
    const buttons = document.querySelectorAll<HTMLButtonElement>("button:disabled")
    expect(buttons).toHaveLength(4)
    buttons.forEach(button => button.click())
    expect(draft).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
  }
  document.querySelector<HTMLButtonElement>("button:enabled")!.click()
  expect(open).toHaveBeenCalledOnce()
})

it("offers localized follow-ups independently from draft shortcuts or chat state", async () => {
  const open = vi.fn()
  const names = new Set<string>()
  const status = { active: 1, proposed: 0, unread: 2, paused: false }
  dispose = render(() => <PersonalBotHome actions={{ blocked: "busy", followups: { open, status } }} />, document.body)
  for (const locale of SUPPORTED_APP_LOCALES) {
    await changeLocale(locale)
    flush()
    const buttons = document.querySelectorAll("button")
    expect(buttons).toHaveLength(1)
    const button = buttons[0]
    expect(button.textContent).toContain(uiText("followups_title"))
    expect(button.textContent).toContain(uiText("followups_unread", { count: 2 }))
    expect(button.disabled).toBe(false)
    names.add(uiText("followups_title"))
    button.click()
    expect(open).toHaveBeenLastCalledWith(button)
  }
  expect(names.size).toBe(SUPPORTED_APP_LOCALES.length)
})
