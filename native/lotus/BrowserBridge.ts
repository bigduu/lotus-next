import { spawn } from "process"
import type { BrowserState } from "../../src/services/browser/types"
import { readBrowserProfileReport } from "../../src/services/browser/profileMode"
import type { AppLocale } from "../../src/shared/i18n/localeOptions"

type Extension = { id: string; name: string; version: string }
const failures = [
  "cancelled",
  "busy",
  "forbidden",
  "stale",
  "invalid",
  "site",
  "cookies",
  "extension",
  "storage",
  "unavailable",
  "failed",
] as const
type Failure = (typeof failures)[number]
export type ToolResult =
  | { ok: false; code: Failure }
  | { ok: true; text: string }
  | { ok: true; count: number }
  | { ok: true; extensions: Extension[]; restart: boolean }
export type BrowserCommand =
  | { action: "copy" | "list" | "install" | "import" }
  | { action: "remove"; extension_id: string }

export type BrowserBridge = (
  session: string,
  page: BrowserState,
  command: BrowserCommand,
  locale: AppLocale,
  signal: AbortSignal,
) => Promise<ToolResult>

const hexId = /^[0-9a-f]{64}$/
function clean(value: unknown, max: number): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= max &&
    !Array.from(value).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127) &&
    new TextEncoder().encode(value).length <= max
  )
}

// A browser tab, unlike a session id, also has to attest its current profile and site.
export function browserTarget(session: string, page: BrowserState | null, action: BrowserCommand["action"] = "list") {
  if (
    !page ||
    !clean(session, 256) ||
    page.pending_dialog ||
    !page.active_tab_id ||
    !/^[0-9a-f]{24}$/.test(page.active_tab_id) ||
    !Number.isSafeInteger(page.page_epoch) ||
    page.page_epoch <= 0 ||
    !clean(page.url, 8192) ||
    !/^https?:\/\/[^/]/i.test(page.url) ||
    /[\\\s]/.test(page.url) ||
    (page.tabs && !page.tabs.some((tab) => tab.active && tab.tab_id === page.active_tab_id && tab.url === page.url))
  )
    return null
  const profile = readBrowserProfileReport(page)
  if (profile.kind !== "reported" || (action !== "copy" && profile.mode !== "shared")) return null
  try {
    const url = new URL(page.url)
    if (
      url.username ||
      url.password ||
      !url.hostname ||
      (url.protocol !== "https:" &&
        !(
          url.protocol === "http:" &&
          (action === "copy" || ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
        ))
    )
      return null
    return { session_id: session, active_tab_id: page.active_tab_id, page_epoch: page.page_epoch, url: page.url }
  } catch {
    return null
  }
}

const unavailable: ToolResult = { ok: false, code: "unavailable" }
function decode(line: string, command: BrowserCommand): ToolResult {
  const reply = JSON.parse(line)
  if (reply?.ok === false) return { ok: false, code: failures.find((code) => code === reply.code) ?? "failed" }
  if (reply?.ok !== true) return unavailable
  if (command.action === "copy")
    return typeof reply.text === "string" && new TextEncoder().encode(reply.text).length <= 16384
      ? { ok: true, text: reply.text }
      : unavailable
  if (command.action === "import")
    return Number.isSafeInteger(reply.count) && reply.count > 0 && reply.count <= 180
      ? { ok: true, count: reply.count }
      : unavailable
  if (
    !Array.isArray(reply.extensions) ||
    reply.extensions.length > 1024 ||
    (reply.restart !== undefined && typeof reply.restart !== "boolean")
  )
    return unavailable
  const extensions: Extension[] = []
  for (const item of reply.extensions) {
    if (
      typeof item?.id !== "string" ||
      !hexId.test(item.id) ||
      !clean(item.name, 1024) ||
      !clean(item.version, 128) ||
      extensions.some((row) => row.id === item.id)
    )
      return unavailable
    extensions.push({ id: item.id, name: item.name, version: item.version })
  }
  return { ok: true, extensions, restart: reply.restart === true }
}

function exchange(input: string, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    if (signal.aborted) {
      reject()
      return
    }
    const child = spawn("asset:/@bodhi/browser-tools", [], { stdin: "pipe", timeoutMs: 180000 })
    let output = "",
      invalid = false
    const stop = () => {
      invalid = true
      child.kill()
    }
    signal.addEventListener("abort", stop, { once: true })
    child.on("stdout", (part) => {
      if (invalid) return
      output += part
      if (output.length > 1024 * 1024) stop()
    })
    child.on("exit", (result) => {
      signal.removeEventListener("abort", stop)
      if (invalid || result.code !== 0 || signal.aborted) reject()
      else resolve(output)
    })
    try {
      child.write(input)
      child.end()
    } catch {
      stop()
    }
  })
}

// Credentials exist only inside the live host's adapter. The signed helper
// owns the file picker, trust dialog and cookie bytes. Never log its output.
export function browserBridge(token: string, socket: string, run = exchange): BrowserBridge {
  return async (session, page, command, locale, signal) => {
    const target = browserTarget(session, page, command.action)
    if (!target || signal.aborted || (command.action === "remove" && !hexId.test(command.extension_id)))
      return { ok: false, code: "stale" }
    try {
      const request = {
        ...target,
        action: command.action,
        locale,
        token,
        socket,
        ...(command.action === "remove" ? { extension_id: command.extension_id } : {}),
      }
      const output = await run(JSON.stringify(request) + "\n", signal)
      if (signal.aborted) return { ok: false, code: "stale" }
      const line = output.replace(/\r?\n$/, "")
      if (/[\r\n]/.test(line) || line.includes(token) || line.includes(socket)) return unavailable
      return decode(line, command)
    } catch {
      return unavailable
    }
  }
}
