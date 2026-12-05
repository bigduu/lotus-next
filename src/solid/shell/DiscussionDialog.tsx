import { For, Show, createSignal } from "solid-js"
import { discussionsService, type DiscussionBinding, type DiscussionMember, type DiscussionSettings } from "@services/discussions"
import { Button } from "../ui/button"
import { Input } from "../ui/input"
import { ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogDescription, ResponsiveDialogTitle } from "../ui/responsive-dialog"
import { createUiText } from "./uiText"

const field = "min-h-9 w-full min-w-0 rounded-md border border-input bg-background px-2 py-1.5 text-sm"
const label = "grid min-w-0 gap-1.5 text-sm font-medium"

export function DiscussionDialog(props: {
  binding?: DiscussionBinding
  member?: DiscussionMember
  sessions: readonly { id: string; title: string }[]
  currentSession?: string
  onClose: () => void
  onSave: (binding: DiscussionBinding) => void
}) {
  const text = createUiText()
  const sessions = () => props.sessions.filter(entry => !props.binding?.local_members.some(member => member.session_id === entry.id))
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal("")
  const [selected, setSelected] = createSignal<string | undefined>()
  const session = () => selected() ?? sessions().find(entry => entry.id === props.currentSession)?.id ?? sessions()[0]?.id ?? ""
  const [name, setName] = createSignal("")
  const [role, setRole] = createSignal(props.member?.role ?? "")
  const [title, setTitle] = createSignal("")
  const [wake, setWake] = createSignal(false)
  let pendingCreate: { key: string; id: string } | undefined

  const action = () => text(props.member ? "discussion_edit_role" : props.binding ? "discussion_add_local_agent" : "discussion_create")
  const ready = () => Boolean(role().trim() && (props.member || (name().trim() && session())))
  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    if (busy() || !ready()) return
    setBusy(true)
    setError("")
    try {
      if (props.member && props.binding) {
        props.onSave(await discussionsService.updateMemberRole(props.binding.group_id, props.member.id, role().trim()))
        return
      }
      const settings: DiscussionSettings = { session_id: session(), name: name().trim(), role: role().trim(), wake_on_mention: wake() }
      if (props.binding) {
        props.onSave(await discussionsService.addMember(props.binding.group_id, settings))
      } else {
        const name = title().trim()
        const key = JSON.stringify([name, settings])
        if (pendingCreate?.key !== key) pendingCreate = { key, id: crypto.randomUUID() }
        props.onSave(await discussionsService.create(pendingCreate.id, name, settings))
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : text("discussion_write_failed"))
    } finally {
      setBusy(false)
    }
  }

  return <ResponsiveDialog open onOpenChange={open => { if (!open && !busy()) props.onClose() }}>
    <ResponsiveDialogContent class="max-h-[92dvh] gap-4 overflow-y-auto p-5 sm:max-w-lg" dismissable={!busy()}>
      <ResponsiveDialogTitle>{action()}</ResponsiveDialogTitle>
      <ResponsiveDialogDescription>{props.member
        ? text("discussion_edit_role_description", { v0: props.member.name })
        : props.binding ? text("discussion_add_description", { v0: props.binding.title }) : text("discussion_description")}</ResponsiveDialogDescription>
      <Show when={error()}><p role="alert" class="text-sm text-destructive">{error()}</p></Show>
      <form class="grid gap-3.5" onSubmit={submit}>
        <Show when={!props.binding}>
          <label class={label}>{text("discussion_name")}
            <Input required maxlength={160} value={title()} onInput={event => setTitle(event.currentTarget.value)} />
          </label>
        </Show>
        <Show when={!props.member}>
          <label class={label}>{text("discussion_session")}
            <select class={field} required value={session()} onChange={event => setSelected(event.currentTarget.value)}>
              <Show when={sessions().length === 0}><option value="">{text(props.binding ? "discussion_no_available_session" : "discussion_no_session")}</option></Show>
              <For each={sessions()}>{entry => <option value={entry.id}>{entry.title}</option>}</For>
            </select>
          </label>
          <label class={label}>{text("discussion_display_name")}
            <Input required maxlength={96} value={name()} onInput={event => setName(event.currentTarget.value)} />
          </label>
        </Show>
        <label class={label}>{text("discussion_role")}
          <textarea class={field} required rows={2} maxlength={512} value={role()} onInput={event => setRole(event.currentTarget.value)} />
        </label>
        <Show when={!props.member}>
          <label class="flex items-start gap-2 text-sm">
            <input class="mt-0.5" type="checkbox" checked={wake()} onChange={event => setWake(event.currentTarget.checked)} />{text("discussion_wake")}
          </label>
        </Show>
        <div class="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" disabled={busy()} onClick={props.onClose}>{text("cancel_2cd0f3be")}</Button>
          <Button type="submit" disabled={busy() || !ready()}>{props.member ? text("save_a3030bf8") : action()}</Button>
        </div>
      </form>
    </ResponsiveDialogContent>
  </ResponsiveDialog>
}
