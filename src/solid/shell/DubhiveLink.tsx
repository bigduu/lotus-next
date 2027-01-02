import { createSignal, For, Show } from "solid-js"
import { dubhiveTarget } from "@services/project/dubhiveTarget"
import { getBackendStorageScope } from "@services/api"
import { bindDubhiveClient, dubhiveClients, type DubhiveClient } from "@services/project/dubhive"
import { Button } from "../ui/button"
import { ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogDescription, ResponsiveDialogTitle } from "../ui/responsive-dialog"
import { dubhiveUrl } from "../../runtime/browserRuntime"
import { ArrowUpRight, Kanban, SlidersHorizontal } from "@lucide/solid"
import { openExternalLink } from "@shared/utils/openExternalLink"
import { isTauriEnvironment } from "@/utils/environment"
import { createUiText } from "./uiText"

export function DubhiveLink(props: { onClose: () => void; workspace?: { active: boolean; open: () => void } }) {
  const text = createUiText()
  const href = dubhiveUrl()
  const [open, setOpen] = createSignal(false)
  return <div class="flex items-center gap-1">
    <button type="button" data-testid="dubhive-workspace-open" aria-current={props.workspace?.active ? "page" : undefined}
      class="flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-sm font-medium hover:bg-sidebar-accent aria-[current=page]:bg-sidebar-accent"
      onClick={() => props.workspace?.open()}>
      <Kanban aria-hidden="true" class="size-4" /><span class="truncate">{text("owner_ticket_title")}</span>
    </button>
    <a href={href} aria-label={text("dubhive_external")} target="_blank" rel="noopener noreferrer" data-testid="dubhive-board"
      class="rounded-lg p-2 hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-ring"
      onClick={event => {
        if (isTauriEnvironment()) {
          event.preventDefault()
          void openExternalLink(href)
        }
        props.onClose()
      }}>
      <span class="sr-only">{text("dubhive_external")}</span>
      <ArrowUpRight aria-hidden="true" class="ml-auto size-3.5 text-muted-foreground" />
    </a>
    <Button type="button" size="icon" variant="ghost" class="shrink-0" data-testid="dubhive-settings"
      aria-label={text("dubhive_binding")} title={text("dubhive_binding")} aria-haspopup="dialog"
      onClick={() => setOpen(true)}>
      <SlidersHorizontal class="size-4" />
    </Button>
    <Show when={open()}><ProjectBinding onClose={() => setOpen(false)} /></Show>
  </div>
}

function ProjectBinding(props: { onClose: () => void }) {
  const text = createUiText()
  const backend = getBackendStorageScope()
  const [clients, setClients] = createSignal<DubhiveClient[]>([])
  const [index, setIndex] = createSignal(0)
  const [project, setProject] = createSignal("")
  const [status, setStatus] = createSignal<"loading" | "ready" | "failed" | "saving" | "conflict" | "saved">("loading")
  const client = () => clients()[index()]
  const runtime = () => dubhiveTarget(client())
  const choice = () => client()?.projects.find(p => p.id === project())
  const disabled = () => status() === "saving" || status() === "conflict"
  function select(list: DubhiveClient[], next: number) {
    setIndex(next)
    setProject(list[next]?.projects.find(p => p.key)?.id ?? "")
    setStatus("ready")
  }
  async function load() {
    const previous = client()
    setStatus("loading")
    try {
      const list = await dubhiveClients()
      setClients(list)
      select(list, Math.max(0, list.findIndex(c => c.profile === previous?.profile && c.device_id === previous.device_id && c.target_id === previous.target_id)))
    } catch { setStatus("failed") }
  }
  async function save() {
    const target = client()
    const id = project()
    if (!target || disabled() || !choice()) return
    setStatus("saving")
    try {
      if (getBackendStorageScope() !== backend) throw new Error("Host changed")
      await bindDubhiveClient(target, id)
      const list = await dubhiveClients()
      const next = list.findIndex(c => c.profile === target.profile && c.device_id === target.device_id && c.target_id === target.target_id)
      if (next < 0 || getBackendStorageScope() !== backend) throw new Error("Target changed")
      setClients(list)
      setIndex(next)
      setProject(list[next].projects.some(p => p.id === id) ? id : "")
      setStatus("saved")
    } catch { setStatus("conflict") }
  }
  void load()
  const field = "mt-1.5 block h-10 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring"
  return <ResponsiveDialog open onOpenChange={open => { if (!open && status() !== "saving") props.onClose() }}>
    <ResponsiveDialogContent class="gap-4 overflow-y-auto p-5 sm:max-w-sm sm:pb-5" dismissable={status() !== "saving"}>
      <div class="pr-5">
        <ResponsiveDialogTitle>{text("dubhive_binding")}</ResponsiveDialogTitle>
        <ResponsiveDialogDescription class="mt-2 leading-relaxed">{text("dubhive_hint")}</ResponsiveDialogDescription>
      </div>
      <Show when={status() === "loading"}><p role="status">{text("loading_4927a53b")}</p></Show>
      <Show when={status() === "ready" && !client()}><p class="text-sm">{text("dubhive_empty")}</p></Show>
      <Show when={status() !== "loading" && status() !== "failed" && client()}>{current =>
        <div class="grid min-w-0 gap-4">
          <label class="min-w-0 text-sm font-medium">Dubhive · {text("project_79f326be")}
            <select class={field} data-testid="dubhive-client" disabled={disabled() || clients().length === 1}
              value={String(index())} onChange={e => select(clients(), Number(e.currentTarget.value))}>
              <For each={clients()} keyed={c => JSON.stringify([c.profile, c.target_id])}>{(c, i) =>
                <option value={String(i())} selected={index() === i()}>{c().target_name || c().target_id} · {c().name}{c().profile ? " · " + c().profile : ""}</option>
              }</For>
            </select>
          </label>
          <label class="min-w-0 text-sm font-medium">{text("dubhive_project")}
            <select class={field} data-testid="dubhive-project" disabled={disabled()} value={project()}
              onChange={e => { setProject(e.currentTarget.value); setStatus("ready") }}>
              <option value="" selected={!project()}>{text("dubhive_none")}</option>
              <For each={current().projects}>{p => <option value={p.id} selected={project() === p.id}>{p.key ? "✓ " : ""}{p.name}</option>}</For>
            </select>
          </label>
          <Show when={runtime() && choice()?.key && status() !== "conflict"}>
            <a href={runtime()} target="_blank" rel="noopener noreferrer" data-testid="dubhive-runtime"
              class="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline"
              onClick={event => {
                if (isTauriEnvironment()) {
                  event.preventDefault()
                  void openExternalLink(runtime())
                }
              }}>
              {text("dubhive_runtime")}<ArrowUpRight class="size-4" aria-hidden="true" />
            </a>
          </Show>
          <Show when={!current().projects.length}><p class="text-sm text-muted-foreground">{text("dubhive_no_match")}</p></Show>
        </div>
      }</Show>
      <Show when={status() === "failed" || status() === "conflict"}>
        <p role="alert" class="text-sm text-destructive">{text(status() === "failed" ? "dubhive_unavailable" : "dubhive_conflict")}</p>
      </Show>
      <div class="flex items-center justify-end gap-2">
        <Show when={status() === "saved"}><span role="status" class="mr-auto text-sm text-muted-foreground">{text("dubhive_saved")}</span></Show>
        <Button variant="outline" disabled={status() === "saving"} onClick={props.onClose}>{text("close_3fd47edc")}</Button>
        <Show when={status() !== "loading" && (!client() || status() === "failed" || status() === "conflict")}>
          <Button onClick={() => void load()}>{text("retry_b8784c8d")}</Button>
        </Show>
        <Show when={client() && status() !== "loading" && status() !== "failed" && status() !== "conflict"}>
          <Button data-testid="dubhive-save" disabled={disabled() || !choice()}
            onClick={() => void save()}>{text(status() === "saving" ? "followups_saving" : choice()?.key ? "dubhive_revoke" : "dubhive_grant")}</Button>
        </Show>
      </div>
    </ResponsiveDialogContent>
  </ResponsiveDialog>
}
