import { createSignal, For, Show } from "solid-js"
import { dubhiveTarget } from "@services/project/dubhiveTarget"
import { configuredDubhiveTeam } from "../../runtime/browserRuntime"
import { getBackendStorageScope } from "@services/api"
import { bindDubhiveClient, dubhiveSnapshot, pairing, workspace, type Snapshot } from "@services/project/dubhive"
import { Button } from "../ui/button"
import { ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogDescription, ResponsiveDialogTitle } from "../ui/responsive-dialog"
import { ArrowUpRight, Kanban, SlidersHorizontal } from "@lucide/solid"
import { openExternalLink } from "@shared/utils/openExternalLink"
import { isTauriEnvironment } from "@/utils/environment"
import { createUiText } from "./uiText"

export function DubhiveLink(props: { onClose: () => void; workspace?: { active: boolean; open: () => void } }) {
  const text = createUiText()
  const [open, setOpen] = createSignal(false)
  return <div class="flex items-center gap-1">
    <button type="button" data-testid="dubhive-workspace-open" aria-current={props.workspace?.active ? "page" : undefined}
      class="flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-sm font-medium hover:bg-sidebar-accent aria-[current=page]:bg-sidebar-accent"
      onClick={() => props.workspace?.open()}>
      <Kanban aria-hidden="true" class="size-4" /><span class="truncate">{text("dubhive_board_title")}</span>
    </button>
    <Button type="button" size="icon" variant="ghost" class="shrink-0" data-testid="dubhive-settings"
      aria-label={text("dubhive_binding")} title={text("dubhive_binding")} aria-haspopup="dialog"
      onClick={() => setOpen(true)}>
      <SlidersHorizontal class="size-4" />
    </Button>
    <Show when={open()}><ProjectBinding onClose={() => setOpen(false)} /></Show>
  </div>
}

export function ProjectBinding(props: { onClose: () => void }) {
  const text = createUiText()
  const backend = getBackendStorageScope()
  const [data, setData] = createSignal<Snapshot>({clients: [], instances: [], local_projects: []})
  const [project, setProject] = createSignal("")
  const [profile, setProfile] = createSignal("embedded")
  const [target, setTarget] = createSignal("")
  const [adding, setAdding] = createSignal(false)
  const [confirm, setConfirm] = createSignal(false)
  const [state, setState] = createSignal<"loading" | "ready" | "saving" | "saved" | "failed" | "conflict" | "invalid">("loading")
  const busy = () => state() === "loading" || state() === "saving"
  const instance = () => data().instances.find(i => i.profile === profile())
  const linked = (id: string, source = data()) => source.clients.find(c => c.projects.some(p => p.id === id && p.key))
  const bound = () => linked(project())
  const canRemove = () => instance()?.device_id && !data().clients.some(c => c.profile === profile() && c.projects.some(p => p.key))
  const choices = () => data().clients.filter(c => c.profile === profile() &&
    c.projects.some(p => p.id === project()) && !c.projects.some(p => p.id !== project() && p.key))
  const client = () => choices().find(c => c.target_id === target())
  const runtime = () => profile() !== "embedded" && bound() ? dubhiveTarget(client()) : ""
  function select(id: string, preferred?: string, source = data()) {
    const current = linked(id, source)
    setProject(id)
    setProfile(current?.profile ?? preferred ?? "embedded")
    setTarget(current?.target_id ?? "")
    setState("ready")
    setConfirm(false)
  }
  async function load(preferred?: string, saved = false) {
    setState("loading")
    try {
      const snapshot = await dubhiveSnapshot()
      if (backend !== getBackendStorageScope()) throw Error()
      setData(snapshot)
      select(snapshot.local_projects.some(p => p.id === project()) && !(preferred && linked(project(), snapshot)) ? project() : "", preferred ?? profile(), snapshot)
      if (saved) setState("saved")
    } catch { setState("failed") }
  }
  async function save(operation: () => Promise<string | undefined>) {
    if (busy() || state() === "conflict") return
    setState("saving")
    try {
      if (backend !== getBackendStorageScope()) throw Error()
      const preferred = await operation()
      setAdding(false)
      await load(preferred, true)
    } catch { setState("conflict") }
  }
  function add(form: HTMLFormElement) {
    const fields = new FormData(form)
    const read = (item: string) => String(fields.get(item) ?? "")
    try {
      const request = pairing(read("name"), read("web"), read("command"))
      form.reset()
      void save(async () => (await workspace<{profile:string}>(request)).profile)
    } catch { setState("invalid") }
  }
  void load()
  const field = "mt-1.5 block h-10 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-70"
  return <ResponsiveDialog open onOpenChange={open => { if (!open && state() !== "saving") props.onClose() }}>
    <ResponsiveDialogContent class="gap-4 overflow-y-auto p-5 sm:max-w-md sm:pb-5" dismissable={state() !== "saving"}>
      <ResponsiveDialogTitle>{text("dubhive_binding")}</ResponsiveDialogTitle>
      <ResponsiveDialogDescription>{text(adding() ? "dubhive_pair_help" : "dubhive_map_help")}</ResponsiveDialogDescription>
      <Show when={state() !== "loading" && state() !== "failed"} fallback={<Show when={busy()}>{text("loading_4927a53b")}</Show>}>
        <fieldset class="grid min-w-0 gap-4 text-sm font-medium" disabled={busy() || state() === "conflict"}>
          <Show when={adding()} fallback={<>
            <label>{text("dubhive_project")}
              <select class={field} data-testid="dubhive-project" value={project()} onChange={e => select(e.currentTarget.value, profile())}>
                <option value="" selected={!project()}>{text("dubhive_none")}</option>
                <For each={data().local_projects}>{p => <option value={p.id} selected={project() === p.id}>{linked(p.id) ? "✓ " : ""}{p.name}</option>}</For>
              </select>
            </label>
            <label>{text("dubhive_instance")}
              <select class={field} disabled={!!bound()} data-testid="dubhive-instance" value={profile()} onChange={e => select(project(), e.currentTarget.value)}>
                <For each={data().instances}>{i => <option value={i.profile} selected={profile() === i.profile}>{i.web ? i.name + " · " + i.web : text("dubhive_local")}</option>}</For>
              </select>
            </label>
            <Show when={project()} fallback={<Show when={!data().local_projects.length}><p>{text("dubhive_no_match")}</p></Show>}>
              <label>Dubhive · {text("project_79f326be")}
                <select class={field} data-testid="dubhive-client" value={target()} disabled={!!bound()} onChange={e => { setTarget(e.currentTarget.value); setState("ready") }}>
                  <option value="" selected={!target()}>{text("dubhive_none")}</option>
                  <For each={choices()}>{c => <option value={c.target_id} selected={target() === c.target_id}>{c.target_id === "new" ? text("dubhive_new") : c.target_name || c.target_id}</option>}</For>
                </select>
              </label>
              <Show when={!choices().length}><p class="font-normal text-muted-foreground">{text("dubhive_empty")}</p></Show>
              <Show when={runtime()}>
                <a href={runtime()} target="_blank" rel="noopener noreferrer" data-testid="dubhive-runtime" class="inline-flex items-center gap-1 text-primary hover:underline"
                  onClick={event => { if (isTauriEnvironment()) { event.preventDefault(); void openExternalLink(runtime()) } }}>
                  {text("dubhive_runtime")}<ArrowUpRight class="size-4" />
                </a>
              </Show>
            </Show>
            <div class="flex items-center justify-between gap-2 border-t pt-3">
              <button class="text-primary hover:underline" data-testid="dubhive-add" onClick={() => { setAdding(true); setState("ready") }}>+ {text("dubhive_add")}</button>
              <Show when={canRemove()}>
                <button class="text-destructive hover:underline" data-testid="dubhive-remove" onClick={() => {
                  if (!confirm()) return setConfirm(true)
                  void save(async () => { await workspace({op:"remove", profile:profile(), device_id:instance()?.device_id}); return "embedded" })
                }}>{text(confirm() ? "dubhive_confirm" : "dubhive_remove")}</button>
              </Show>
            </div>
          </>}>
            <form class="grid min-w-0 gap-3" id="dubhive-pair" autocomplete="off" onSubmit={e => { e.preventDefault(); add(e.currentTarget) }}>
              <label>{text("dubhive_name")}<input class={field} required name="name" maxlength={64} /></label>
              <label>{text("dubhive_web")}<input class={field} type="url" required placeholder="https://team.example.com" value={configuredDubhiveTeam()} name="web" /></label>
              <label>{text("dubhive_command")}<input class={field} type="password" autocomplete="new-password" required placeholder="./dubhive connect …" name="command" /></label>
            </form>
          </Show>
        </fieldset>
      </Show>
      <Show when={state() === "failed" || state() === "conflict" || state() === "invalid"}>
        <p role="alert" class="text-sm text-destructive">{text(state() === "failed" ? "dubhive_unavailable" : state() === "invalid" ? "dubhive_invalid" : "dubhive_conflict")}</p>
      </Show>
      <div class="flex items-center justify-end gap-2">
        <Show when={state() === "saved"}><span role="status" class="mr-auto text-sm text-muted-foreground">{text("dubhive_saved")}</span></Show>
        <Button variant="outline" disabled={state() === "saving"} onClick={props.onClose}>{text("close_3fd47edc")}</Button>
        <Show when={!busy() && (state() === "failed" || state() === "conflict")}>
          <Button onClick={() => {setAdding(false); void load()}}>{text("retry_b8784c8d")}</Button>
        </Show>
        <Show when={state() !== "failed" && state() !== "conflict" && state() !== "loading"}>
          <Show when={adding()} fallback={
            <Button data-testid="dubhive-save" disabled={busy() || !client()} onClick={() => void save(async () => {
              await bindDubhiveClient(client()!, project())
              return undefined
            })}>{text(busy() ? "followups_saving" : bound() ? "dubhive_revoke" : "dubhive_grant")}</Button>
          }>
            <Button type="submit" form="dubhive-pair" disabled={busy()} data-testid="dubhive-pair">{text("dubhive_add")}</Button>
          </Show>
        </Show>
      </div>
    </ResponsiveDialogContent>
  </ResponsiveDialog>
}
