import { createSignal, For, onCleanup, Show } from "solid-js"
import { getBackendStorageScope } from "@services/api"
import { ticketClient } from "@services/tickets/client"
import { createUiText } from "../shell/uiText"
import { ExternalLinkDialog } from "../shell/ExternalLinkDialog"
import { Button } from "../ui/button"

// The artifact contains the Worker's actual handoff, not Host attestation.
// Never render worker HTML, images or automatically navigate to a forge.
export function SubmissionReport(props: { hash: string }) {
  const text = createUiText()
  const [body, setBody] = createSignal<string>()
  const [busy, setBusy] = createSignal(false)
  const [failed, setFailed] = createSignal(false)
  const [link, setLink] = createSignal<string>()
  const backend = getBackendStorageScope()
  let active = true
  onCleanup(() => { active = false })
  const load = async () => {
    if (busy() || !active || getBackendStorageScope() !== backend) return
    const hash = props.hash
    const current = () => active && hash === props.hash && getBackendStorageScope() === backend
    setBusy(true)
    setFailed(false)
    try {
      const blob = await ticketClient.artifact(hash)
      if (!blob.size || blob.size > 1024 * 1024) throw new Error()
      const bytes = await blob.arrayBuffer()
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
      if (Array.from(digest, n => n.toString(16).padStart(2, "0")).join("") !== hash) throw new Error()
      const report = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
      if (report.includes("\0") || !report.trim()) throw new Error()
      if (current()) setBody(report)
    } catch {
      if (current()) setFailed(true)
    } finally {
      if (current()) setBusy(false)
    }
  }
  const reviewLinks = () => {
    const links = new Set<string>()
    for (const [address] of (body() ?? "").matchAll(/https:\/\/[^\s<>"'\x60()[\]]+/gu)) {
      try {
        const url = new URL(address)
        if (!url.username && !url.password && /\/(?:pulls?|merge_requests)\/\d+\/?$/.test(url.pathname)) links.add(url.href)
      } catch { /* Unrecognized references stay plain text. */ }
      if (links.size === 6) break
    }
    return [...links]
  }
  return <div class="mt-2 grid min-w-0 gap-2">
    <Show when={body()} fallback={
      <Button type="button" class="justify-self-start" variant="outline" size="sm" disabled={busy()} onClick={() => void load()}>
        {text("project_coding_read")}
      </Button>
    }>{report => <>
      <strong class="text-xs">{text("project_coding_report")}</strong>
      <p dir="auto" class="max-h-80 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{report()}</p>
      <For each={reviewLinks()}>{url =>
        <button type="button" class="break-all text-start text-xs underline" dir="ltr" onClick={() => setLink(url)}>{url}</button>
      }</For>
    </>}</Show>
    <Show when={link()}>{url => <ExternalLinkDialog url={url()} onClose={() => setLink(undefined)} />}</Show>
    <Show when={failed()}><p role="alert">{text("ticket_the_artifact_could_not_be_read_refresh_and_tr_d3969eb3")}</p></Show>
  </div>
}
