import { render as mount } from "@solidjs/web"
import { flush } from "solid-js"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { changeLocale } from "@shared/i18n/runtime"
import { peekPendingTemplatePrompt, setPendingTemplatePrompt } from "@/lib/pendingTemplatePrompt"
import { TASK_TEMPLATES } from "@/lib/taskTemplates"
import type { ChatItem } from "@shared/types/chatMessages"
import { HomeDashboard, type HomeActions } from "./HomeDashboard"

vi.mock("@lucide/solid", () => {
  const icon = () => <svg aria-hidden="true" />
  return {
    ArrowLeft: icon, History: icon, LayoutGrid: icon, Lightbulb: icon, ChevronRight: icon, BarChart3: icon, BookOpen: icon, Bug: icon, Clock: icon, Code: icon, FileSearch: icon, FileText: icon,
    GitCompare: icon, HelpCircle: icon, Loader2: icon, MessageSquare: icon, Network: icon, Pin: icon,
    Plus: icon, Search: icon, SquarePen: icon, Wrench: icon, X: icon,
  }
})

let dispose: (() => void) | undefined
let actions: HomeActions | undefined
let host: HTMLDivElement
const pick = vi.fn()
const open = vi.fn()
const describe = vi.fn()
beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"))
})
afterEach(async () => {
  dispose?.()
  dispose = undefined
  host.remove()
  vi.useRealTimers()
  localStorage.removeItem("lotus.home.hide-suggestions.v1")
  vi.clearAllMocks()
  setPendingTemplatePrompt(null)
  await changeLocale("zh-CN", { persist: false })
})
function render(chats: ChatItem[] = []) {
  dispose?.()
  dispose = mount(() => <HomeDashboard registerActions={(value) => { actions = value }} chats={chats} onOpenSession={open} onPickTemplate={pick} onDescribeTask={describe} />, host)
  flush()
}
function dispatch(action: () => void) { action(); flush() }

function openTemplates() {
  if (!host.querySelector("input")) dispatch(() => actions!.open("templates", host))
}
function search(query = "no-template-4918") {
  openTemplates()
  const input = host.querySelector("input")!
  dispatch(() => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, query)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
  return input
}
function button(label: string) {
  const found = [...host.querySelectorAll("button")].find((node) => node.textContent === label)
  if (!found) throw new Error(`Missing action: ${label}`)
  return found
}
it("clears an empty-result search, restores templates, and returns focus to search", () => {
  render()
  openTemplates()
  const templateCount = host.querySelectorAll("button").length
  const input = search()
  expect(host.querySelector('[role="status"]')).not.toBeNull()
  dispatch(() => button("清空搜索").click())
  expect(input.value).toBe("")
  expect(host.querySelector('[role="status"]')).toBeNull()
  expect(host.querySelectorAll("button")).toHaveLength(templateCount)
  expect(document.activeElement).toBe(input)
  expect(pick).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
  expect(describe).not.toHaveBeenCalled()
})
it("clears with Escape but leaves IME Escape untouched and does not create a task", () => {
  render(); const input = search()
  dispatch(() => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true })))
  expect(input.value).toBe("no-template-4918")
  dispatch(() => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", keyCode: 229, bubbles: true })))
  expect(input.value).toBe("no-template-4918")
  dispatch(() => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })))
  expect(input.value).toBe("")
  expect(document.activeElement).toBe(input)
  expect(pick).not.toHaveBeenCalled(); expect(open).not.toHaveBeenCalled()
})
it("offers a native non-submit keyboard button that only requests existing composer focus", () => {
  render(); const input = search()
  const action = button("直接描述任务")
  expect(action.type).toBe("button")
  expect(action.tabIndex).toBe(0)
  dispatch(() => { action.focus(); action.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 })) })
  expect(describe).toHaveBeenCalledTimes(1)
  expect(input.value).toBe("no-template-4918")
  expect(pick).not.toHaveBeenCalled(); expect(open).not.toHaveBeenCalled()
  // Returning to search keeps the query available for correction or Escape.
  dispatch(() => input.focus())
  expect(input.value).toBe("no-template-4918")
})
it("keeps session shortcuts usable and resets a stale search when home is remounted", () => {
  render([{ id: "session-1", title: "Existing task" } as ChatItem]); search()
  dispatch(() => host.querySelector<HTMLButtonElement>('button[aria-label="继续会话"]')!.click())
  dispatch(() => button("Existing task").click())
  expect(open).toHaveBeenCalledWith("session-1")
  render()
  openTemplates()
  expect(host.querySelector("input")!.value).toBe("")
  expect(host.querySelector('[role="status"]')).toBeNull()
  expect(pick).not.toHaveBeenCalled(); expect(describe).not.toHaveBeenCalled()
})
it("localizes accessible search and recovery actions in English", async () => {
  await changeLocale("en-US", { persist: false }); render(); const input = search()
  expect(input.getAttribute("aria-label")).toBe("Search templates…")
  expect(button("Clear search")).toBeDefined()
  expect(button("Describe your task")).toBeDefined()
})

it("uses the current language for each pick without replacing a previous draft on a locale change", async () => {
  await changeLocale("en-US", { persist: false })
  render()
  const selectReview = (title: string) => {
    openTemplates()
    const card = [...host.querySelectorAll("button")].find((node) => node.textContent?.startsWith(title))
    expect(card).toBeDefined()
    dispatch(() => card!.click())
  }
  selectReview("Code Review")
  expect(pick).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^Review the relevant code changes/))
  const first = peekPendingTemplatePrompt()
  await changeLocale("ja-JP", { persist: false })
  flush()
  expect(pick).toHaveBeenCalledTimes(1)
  expect(peekPendingTemplatePrompt()).toBe(first)
  selectReview("コードレビュー")
  expect(pick).toHaveBeenLastCalledWith(expect.stringMatching(/^このワークスペース/))
  expect(peekPendingTemplatePrompt()?.prompt).toBe(first?.prompt)
})

it("uses the shared press and keyboard-focus feedback without changing template selection", () => {
  render()
  openTemplates()
  const card = host.querySelector<HTMLButtonElement>(".home-template")!
  expect(card.classList.contains("button-interaction")).toBe(true)
  expect(card.classList.contains("focus-visible:ring-2")).toBe(true)
  expect(card.querySelector('[aria-hidden="true"]')).not.toBeNull()
  dispatch(() => card.click())
  expect(pick).toHaveBeenCalledExactlyOnceWith(TASK_TEMPLATES[0]!.prefill)
  expect(peekPendingTemplatePrompt()?.prompt ?? null).toBe(TASK_TEMPLATES[0]!.taskPrompt ?? null)
})

it("announces the empty search once without remounting its entrance on further typing", () => {
  render()
  search("no-matching-template-xyz")
  const empty = host.querySelector('[role="status"]')!
  expect(empty.textContent).toContain("没有匹配的模板")
  expect(empty.classList.contains("surface-motion")).toBe(true)
  expect(empty.classList.contains("surface-fade")).toBe(true)
  search("still-no-matching-template-xyz")
  expect(host.querySelector('[role="status"]')).toBe(empty)
  search("")
  expect(host.querySelector('[role="status"]')).toBeNull()
})

it("keeps one suggestion, pauses for focus and retains dismissal across visits", () => {
  vi.useFakeTimers()
  render([{ id: "1", title: "Not duplicated" } as ChatItem])
  const tip = () => host.querySelector<HTMLButtonElement>(".home-suggestion-pick")
  expect(tip()).toBeNull()
  expect(actions!.showSuggestions()).toBe(true)
  dispatch(() => actions!.open("suggestions", host))
  expect(host.querySelectorAll("[data-home-suggestion]")).toHaveLength(1)
  expect(host.querySelector(".home-template, input, .home-history")).toBeNull()
  expect(host.textContent).not.toContain("Not duplicated")
  const first = tip()!.textContent
  dispatch(() => tip()!.focus())
  dispatch(() => vi.advanceTimersByTime(13000))
  expect(tip()!.textContent).toBe(first)
  dispatch(() => tip()!.blur())
  dispatch(() => vi.advanceTimersByTime(13000))
  expect(tip()!.textContent).not.toBe(first)
  dispatch(() => host.querySelector<HTMLButtonElement>('[aria-label="隐藏任务建议"]')!.click())
  render()
  expect(tip()).toBeNull()
  expect(actions!.showSuggestions()).toBe(true)
  dispatch(() => actions!.open("suggestions", host))
  expect(tip()).not.toBeNull()
  expect(pick).not.toHaveBeenCalled()
  expect(peekPendingTemplatePrompt()).toBeNull()
})
