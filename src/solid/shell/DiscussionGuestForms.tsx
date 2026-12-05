import { Clipboard, Link2 } from "@lucide/solid"
import { For, Show, createSignal } from "solid-js"
import { cn } from "@/lib/utils"
import { copyText } from "@shared/utils/clipboard"
import { DiscussionGuestError, type DiscussionGuest, type DiscussionPermissions } from "@services/discussionGuests"
import { Button } from "../ui/button"
import { ConfirmActionDialog } from "../ui/confirm-action-dialog"
import { Input } from "../ui/input"
import {
  ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogDescription, ResponsiveDialogTitle,
} from "../ui/responsive-dialog"
import { createUiText } from "./uiText"

const canParticipate = (value: DiscussionPermissions) => value.read || value.post
const ownerGrants = { read: true, post: true, invite: true }
const ownerDefaults = { read: true, post: true, invite: false }

function PermissionFields(props: {
  value: DiscussionPermissions
  update: (value: DiscussionPermissions) => void
  available: DiscussionPermissions
  delegated?: boolean
}) {
  const text = createUiText()
  const rows = () => [
    { key: "read", title: text("discussion_guest_read"), hint: text("discussion_guest_read_hint") },
    { key: "post", title: text("discussion_guest_post"), hint: "" },
    ...(props.delegated ? [] : [{ key: "invite" as const, title: text("discussion_guest_share"), hint: text("discussion_guest_share_hint") }]),
  ] as const
  return <fieldset class="grid gap-3 rounded-lg border p-3.5">
    <legend class="px-1.5 text-sm font-medium">{text("discussion_guest_permissions")}</legend>
    <For each={rows()}>{row =>
      <label class={cn("flex items-start gap-2.5", !props.available[row.key] && "text-muted-foreground")}>
        <input type="checkbox" class="mt-0.5 size-4 shrink-0 accent-foreground"
          disabled={!props.available[row.key]} checked={props.available[row.key] && props.value[row.key]}
          onChange={event => props.update({ ...props.value, [row.key]: event.currentTarget.checked })} />
        <span>
          <span class="block text-sm font-medium">{row.title}</span>
          <Show when={row.hint}><span class="block text-xs leading-relaxed text-muted-foreground">{row.hint}</span></Show>
        </span>
      </label>
    }</For>
  </fieldset>
}

export function DiscussionGuestInvite(props: {
  title: string
  delegation?: DiscussionPermissions
  create: (permissions: DiscussionPermissions) => Promise<string>
  onClose: () => void
}) {
  const text = createUiText()
  const [permissions, setPermissions] = createSignal<DiscussionPermissions>(props.delegation
    ? { read: props.delegation.read, post: !props.delegation.read && props.delegation.post, invite: false }
    : ownerDefaults)
  const [invite, setInvite] = createSignal("")
  const [copied, setCopied] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<"transport" | "request" | "copy" | null>(null)
  const available = () => props.delegation ?? ownerGrants
  const effective = (): DiscussionPermissions => ({
    read: permissions().read && available().read,
    post: permissions().post && available().post,
    invite: !props.delegation && permissions().invite,
  })

  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    const requested = effective()
    if (busy() || !canParticipate(requested)) return
    setBusy(true)
    setError(null)
    try {
      setInvite(await props.create(requested))
    } catch (failure) {
      setError(!props.delegation && failure instanceof DiscussionGuestError && failure.status === 403 ? "transport" : "request")
    } finally {
      setBusy(false)
    }
  }

  const copy = async (agent: boolean) => {
    try {
      await copyText(agent ? text("discussion_guest_agent_instructions", { v0: invite() }) : invite())
      setCopied(true)
      setError(null)
    } catch {
      setError("copy")
    }
  }

  return <ResponsiveDialog open onOpenChange={open => { if (!open && !busy()) props.onClose() }}>
    <ResponsiveDialogContent class="gap-4 overflow-y-auto p-5 pb-5 sm:pb-5" closeLabel={text("discussion_guest_close")} dismissable={!busy()}>
      <ResponsiveDialogTitle>{text(props.delegation ? "discussion_guest_share" : "discussion_guest_invite")}</ResponsiveDialogTitle>
      <ResponsiveDialogDescription>
        {text("discussion_guest_invite_hint", { v0: props.title })}
      </ResponsiveDialogDescription>
      <Show when={error()}>{issue => <p role="alert" class="text-sm text-destructive">
        {text(issue() === "transport" ? "discussion_guest_transport" : issue() === "copy" ? "discussion_guest_copy_failed" : "discussion_guest_error")}
      </p>}</Show>
      <Show when={invite()} fallback={
        <form class="grid gap-4" onSubmit={submit}>
          <PermissionFields value={effective()} update={setPermissions}
            available={available()} delegated={Boolean(props.delegation)} />
          <Button type="submit" class="justify-self-end" disabled={busy() || !canParticipate(effective())}>
            <Link2 class="size-4" />{text("discussion_guest_create_link")}
          </Button>
        </form>
      }>{link => <div class="grid gap-3">
        <label class="grid gap-1.5 text-sm font-medium">
          {text("discussion_guest_link")}
          <Input class="font-mono text-xs" readonly value={link()}
            ref={node => queueMicrotask(() => { if (node.isConnected) node.focus() })}
            onFocus={event => event.currentTarget.select()} />
        </label>
        <div class="flex flex-wrap gap-2">
          <Button type="button" onClick={() => { void copy(false) }}>
            <Clipboard class="size-4" />{text("discussion_guest_copy")}
          </Button>
          <Button type="button" variant="outline" onClick={() => { void copy(true) }}>{text("discussion_guest_copy_agent")}</Button>
          <Show when={copied()}><span role="status" class="self-center text-sm text-muted-foreground">{text("discussion_guest_copied")}</span></Show>
        </div>
      </div>}</Show>
    </ResponsiveDialogContent>
  </ResponsiveDialog>
}

export function DiscussionGuestSettings(props: {
  guest: DiscussionGuest
  save: (role: string, permissions: DiscussionPermissions) => Promise<unknown>
  revoke: () => Promise<unknown>
  onClose: () => void
}) {
  const text = createUiText()
  const [role, setRole] = createSignal(props.guest.member.role)
  const [permissions, setPermissions] = createSignal(props.guest.permissions)
  const [confirming, setConfirming] = createSignal(false)
  const [error, setError] = createSignal(false)
  const [busy, setBusy] = createSignal(false)

  const submit = async (revoke: boolean) => {
    if (busy()) return
    setBusy(true)
    setError(false)
    try {
      if (revoke) await props.revoke()
      else await props.save(role().trim(), permissions())
      props.onClose()
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }

  return <Show when={!confirming()} fallback={
    <ConfirmActionDialog open title={text("discussion_guest_revoke_title", { v0: props.guest.member.name })}
      description={text("discussion_guest_revoke_hint")} confirmLabel={text("discussion_guest_revoke")}
      cancelLabel={text("discussion_guest_cancel")} closeLabel={text("discussion_guest_close")}
      processingLabel={text("discussion_guest_processing")}
      busy={busy()} error={error() ? text("discussion_guest_error") : null}
      onClose={() => { setConfirming(false); setError(false) }}
      onConfirm={() => { void submit(true) }} />
  }>
    <ResponsiveDialog open onOpenChange={open => { if (!open && !busy()) props.onClose() }}>
      <ResponsiveDialogContent class="gap-4 overflow-y-auto p-5 pb-5 sm:pb-5" closeLabel={text("discussion_guest_close")} dismissable={!busy()}>
        <ResponsiveDialogTitle>{text("discussion_guest_settings")}</ResponsiveDialogTitle>
        <ResponsiveDialogDescription>{props.guest.member.name}</ResponsiveDialogDescription>
        <Show when={error()}><p role="alert" class="text-sm text-destructive">{text("discussion_guest_error")}</p></Show>
        <form class="grid gap-4" onSubmit={event => { event.preventDefault(); void submit(false) }}>
          <label class="grid gap-1.5 text-sm font-medium">
            {text("discussion_guest_role")}
            <Input maxlength={160} value={role()} placeholder={text("discussion_guest_role_unset")}
              onInput={event => setRole(event.currentTarget.value)} />
          </label>
          <PermissionFields value={permissions()} update={setPermissions} available={ownerGrants} />
          <div class="flex flex-wrap justify-between gap-2">
            <Button type="button" variant="outline" disabled={busy()} onClick={() => { setError(false); setConfirming(true) }}>
              {text("discussion_guest_revoke")}
            </Button>
            <Button type="submit" disabled={busy() || !canParticipate(permissions())}>{text("discussion_guest_save")}</Button>
          </div>
        </form>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  </Show>
}
