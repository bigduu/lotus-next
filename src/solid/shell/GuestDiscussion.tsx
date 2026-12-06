import { Hash, Send, UserRoundPlus } from "@lucide/solid"
import { For, Show, createSignal, onSettled } from "solid-js"
import { changeLocale } from "@shared/i18n/runtime"
import { APP_LOCALE_NATIVE_NAMES, SUPPORTED_APP_LOCALES, isSupportedAppLocale } from "@shared/i18n/types"
import {
  DiscussionGuestError, discussionGuestService, discussionInvitationUrl,
  type DiscussionMembership, type DiscussionPermissions, type GuestDiscussionAddress,
} from "@services/discussionGuests"
import { discussionMentionNames, prepareDiscussionPost, type DiscussionMember, type DiscussionMessage, type DiscussionPost } from "@services/discussions"
import { cn } from "@/lib/utils"
import { Button } from "../ui/button"
import { Input } from "../ui/input"
import { DiscussionGuestInvite } from "./DiscussionGuestForms"
import { createDiscussionRecipients, DiscussionMentionInput, DiscussionRecipientChips } from "./DiscussionMentionInput"
import { createUiLocale, createUiText } from "./uiText"

function readToken(key: string) {
  try { return window.localStorage.getItem(key) }
  catch { return null }
}

function saveToken(key: string, value: string | null) {
  try {
    if (value) window.localStorage.setItem(key, value)
    else window.localStorage.removeItem(key)
  } catch {
    // The current tab can still participate if browser storage is disabled.
  }
}

export function GuestDiscussion(props: { address: GuestDiscussionAddress | null }) {
  const address = props.address
  const group = address?.group ?? ""
  const storageKey = "lotus_discussion_guest_v1:" + group
  const controller = new AbortController()
  const text = createUiText()
  const locale = createUiLocale()
  const [member, setMember] = createSignal<DiscussionMembership>()
  const [token, setToken] = createSignal(address?.code ? null : readToken(storageKey))
  const [code, setCode] = createSignal(address?.code ?? null)
  const [name, setName] = createSignal("")
  const [draft, setDraft] = createSignal("")
  const multipleMentions = () => member()?.multi_mentions === true
  const mentions = createDiscussionRecipients(multipleMentions)
  const [messages, setMessages] = createSignal<DiscussionMessage[]>([])
  const [members, setMembers] = createSignal<DiscussionMember[]>([])
  const [sharing, setSharing] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<"invalid" | "lost" | "denied" | "request" | null>(null)
  const [loaded, setLoaded] = createSignal(false)
  let cursor = 0
  let reading = false
  let historyBox: HTMLElement | undefined
  let pending: DiscussionPost | undefined
  let draftRevision = 0
  let pendingRevision = -1

  const editDraft = (value: string) => {
    if (value !== draft()) draftRevision += 1
    setDraft(value)
  }
  const editRecipients = (edit: () => void) => {
    draftRevision += 1
    edit()
  }

  const cleanInvite = () => {
    if (!code()) return
    setCode(null)
    const url = new URL(window.location.href)
    url.searchParams.set("room", group)
    url.hash = ""
    window.history.replaceState(null, "", url)
  }

  const clearHistory = () => {
    setMessages([])
    setMembers([])
    mentions.clear()
    setLoaded(false)
    cursor = 0
  }

  const reconcileAccess = (failure: unknown, joining = false) => {
    if (controller.signal.aborted) return
    const status = failure instanceof DiscussionGuestError ? failure.status : 0
    if (!joining && status === 401) {
      if (readToken(storageKey) === token()) saveToken(storageKey, null)
      setToken(null)
      setMember(undefined)
      pending = undefined
      clearHistory()
      setSharing(false)
      setError("lost")
    } else if (joining && status === 404) {
      setError("invalid")
    } else if (status === 403) {
      setError("denied")
    } else {
      setError("request")
    }
  }

  const refresh = async () => {
    const credential = token()
    if (!credential || reading || controller.signal.aborted) return
    reading = true
    try {
      const current = await discussionGuestService.membership(group, credential, controller.signal)
      if (controller.signal.aborted || token() !== credential) return
      setMember(current)
      if (!current.permissions.invite) setSharing(false)
      if (!current.permissions.read) {
        clearHistory()
      } else {
        const follow = historyBox
          && historyBox.scrollHeight - historyBox.scrollTop - historyBox.clientHeight < 80
        do {
          const page = await discussionGuestService.read(group, credential, cursor, controller.signal)
          if (controller.signal.aborted || token() !== credential) return
          setMembers(page.members)
          setLoaded(true)
          const last = page.messages.at(-1)
          if (!last || last.sequence <= cursor) break
          cursor = last.sequence
          setMessages(previous => [...previous, ...page.messages])
          if (cursor >= page.last_sequence) break
        } while (!controller.signal.aborted)
        if (follow) requestAnimationFrame(() => {
          if (historyBox) historyBox.scrollTop = historyBox.scrollHeight
        })
      }
      setError(null)
    } catch (failure) {
      if (token() !== credential || controller.signal.aborted) return
      if (failure instanceof DiscussionGuestError && failure.status === 403) clearHistory()
      reconcileAccess(failure)
    } finally {
      reading = false
    }
  }

  onSettled(() => {
    void refresh()
    const interval = window.setInterval(() => { void refresh() }, 2000)
    return () => { controller.abort(); window.clearInterval(interval) }
  })

  const join = async (event: SubmitEvent) => {
    event.preventDefault()
    const invite = code()
    if (!invite || !name().trim() || busy()) return
    setBusy(true)
    setError(null)
    try {
      const result = await discussionGuestService.join(group, invite, name().trim(), controller.signal)
      setToken(result.token)
      saveToken(storageKey, result.token)
      setMember(result)
      cleanInvite()
      await refresh()
    } catch (failure) {
      reconcileAccess(failure, true)
    } finally {
      setBusy(false)
    }
  }

  const send = async (event: SubmitEvent) => {
    event.preventDefault()
    const credential = token()
    const message = draft().trim()
    if (!credential || !message || busy()) return
    const canRead = member()?.permissions.read
    const revision = draftRevision
    const retry = revision === pendingRevision ? pending : undefined
    if (!canRead && retry && (retry.mention || retry.mentions?.length)) {
      setError("denied")
      return
    }
    pending = retry ?? prepareDiscussionPost(message, canRead ? mentions.ids() : [], pending)
    pendingRevision = revision
    setBusy(true)
    setError(null)
    try {
      await discussionGuestService.post(group, credential, pending, controller.signal)
      pending = undefined
      if (draftRevision === revision) {
        setDraft("")
        mentions.clear()
      }
      await refresh()
    } catch (failure) {
      reconcileAccess(failure)
    } finally {
      setBusy(false)
    }
  }

  const inviteGuest = async (permissions: DiscussionPermissions) => {
    const credential = token()
    if (!credential) throw new DiscussionGuestError(401)
    const invitation = await discussionGuestService.invite(group, credential, permissions, controller.signal)
    return discussionInvitationUrl(window.location.origin, group, invitation.code)
  }

  const LanguageSelect = () => <select
    class="max-w-32 rounded-md border bg-background px-2 py-1.5 text-sm"
    aria-label={text("discussion_guest_language")} value={locale()} onChange={event => {
      const selected = event.currentTarget.value
      if (isSupportedAppLocale(selected)) void changeLocale(selected, { persist: true })
    }}>
    <For each={SUPPORTED_APP_LOCALES}>{language => <option value={language}>{APP_LOCALE_NATIVE_NAMES[language]}</option>}</For>
  </select>

  const errorText = () => {
    switch (error()) {
      case "invalid": return text("discussion_guest_invalid_invite")
      case "lost": return text("discussion_guest_access_lost")
      case "denied": return text("discussion_guest_denied")
      default: return text("discussion_guest_error")
    }
  }

  return <Show when={member()} fallback={
    <main class="grid min-h-dvh place-items-center bg-muted/40 p-5">
      <section class="w-full max-w-md space-y-4 rounded-2xl border bg-background p-6 shadow-sm" aria-labelledby="discussion-guest-title">
        <div class="flex items-center justify-between gap-3">
          <Hash class="size-6 text-muted-foreground" aria-hidden="true" />
          <LanguageSelect />
        </div>
        <h1 id="discussion-guest-title" class="text-xl font-semibold">{text("discussion_guest_join")}</h1>
        <Show when={code()} fallback={<Show when={!error()}>
          <p class="text-sm text-muted-foreground">{text(token() ? "discussion_guest_loading" : "discussion_guest_missing_invite")}</p>
        </Show>}>
          <p class="text-sm text-muted-foreground">{text("discussion_guest_join_hint")}</p>
          <form class="grid gap-3" onSubmit={join}>
            <label class="grid gap-1.5 text-sm font-medium">
              {text("discussion_guest_display_name")}
              <Input required maxlength={32} autocomplete="nickname" value={name()} onInput={event => setName(event.currentTarget.value)} />
            </label>
            <Button type="submit" disabled={busy() || !name().trim()}>{text("discussion_guest_join")}</Button>
          </form>
        </Show>
        <Show when={error()}><p role="alert" class="text-sm text-destructive">{errorText()}</p></Show>
      </section>
    </main>
  }>{current => <main class="flex h-dvh min-h-0 flex-col bg-background">
    <header class="flex flex-wrap items-center gap-2 border-b px-4 py-3 sm:px-6">
      <Hash class="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <h1 class="min-w-0 flex-1 truncate text-base font-semibold">{current().title}</h1>
      <Show when={!current().permissions.post}><span class="rounded-md bg-muted px-2 py-1 text-xs">{text("discussion_guest_read_only")}</span></Show>
      <Show when={current().permissions.invite}>
        <Button size="sm" variant="outline" onClick={() => setSharing(true)}>
          <UserRoundPlus class="size-4" />{text("discussion_guest_share")}
        </Button>
      </Show>
      <LanguageSelect />
    </header>
    <div class="flex min-h-0 flex-1 flex-col-reverse sm:flex-row">
      <section class="flex min-h-0 min-w-0 flex-1 flex-col" aria-label={text("discussion_guest_messages")}>
        <Show when={current().permissions.read} fallback={
          <p class="mx-auto w-full max-w-4xl flex-1 px-5 py-6 text-sm text-muted-foreground">{text("discussion_guest_post_only")}</p>
        }>
          <div ref={node => { historyBox = node }} class="min-h-0 flex-1 overflow-y-auto">
            <div class="mx-auto flex max-w-4xl flex-col gap-4 px-5 py-6">
              <Show when={!messages().length}>
                <p class="text-sm text-muted-foreground">{text(loaded() ? "discussion_guest_empty" : "discussion_guest_loading")}</p>
              </Show>
              <For each={messages()}>{message => {
                const mine = () => message.author.id === current().member.id
                return <article data-discussion-guest-message={message.sequence}
                  class={cn("max-w-[85%]", mine() ? "self-end text-right" : "self-start")}>
                  <div class={cn("flex flex-wrap items-center gap-2 text-xs text-muted-foreground", mine() && "justify-end")}>
                    <span class="text-sm font-semibold text-foreground">{mine() ? text("discussion_guest_you") : message.author.name}</span>
                    <Show when={message.kind === "agent"}><span class="rounded bg-teal-500/12 px-1.5 text-teal-800 dark:text-teal-200">{text("discussion_guest_agent")}</span></Show>
                    <time datetime={message.created_at}>{new Date(message.created_at).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" })}</time>
                  </div>
                  <div class={cn("mt-1 whitespace-pre-wrap break-words rounded-xl px-3 py-2 text-left text-sm", mine() ? "bg-primary/10" : "bg-muted")}>
                    <For each={discussionMentionNames(message, members())}>{target =>
                      <span class="mr-1 rounded bg-teal-500/12 px-1 text-teal-800 dark:text-teal-200">@{target}</span>}
                    </For>
                    {message.post.text}
                  </div>
                </article>
              }}</For>
            </div>
          </div>
        </Show>
        <Show when={error()}><p role="alert" class="px-5 py-2 text-sm text-destructive">{errorText()}</p></Show>
        <Show when={current().permissions.post}>
          <form class="mx-auto grid w-full max-w-4xl gap-2 px-5 pb-4" onSubmit={send}>
            <Show when={current().permissions.read}>
              <DiscussionRecipientChips members={mentions.selected()}
                label={name => text("discussion_clear_mention", { v0: name })} onRemove={id => editRecipients(() => mentions.remove(id))} />
            </Show>
            <DiscussionMentionInput label={text("discussion_guest_message")} placeholder={text("discussion_guest_message")}
              suggestionLabel={text("discussion_guest_mention")} rows={2} value={draft()}
              members={current().permissions.read ? members().filter(entry => entry.id !== current().member.id) : []}
              selected={mentions.ids()} onInput={editDraft} onMention={member => editRecipients(() => mentions.add(member))} />
            <div class="flex items-center justify-end gap-2">
              <Show when={current().permissions.read}>
                <select class="min-w-0 rounded-md border bg-background px-2 py-1.5 text-sm"
                  aria-label={text("discussion_guest_mention")} value={multipleMentions() ? "" : mentions.ids()[0] ?? ""}
                  onChange={event => {
                    const choice = members().find(member => member.id === event.currentTarget.value)
                    if (choice && !mentions.ids().includes(choice.id)) editRecipients(() => mentions.add(choice))
                    else if (!choice && !multipleMentions() && mentions.ids().length) editRecipients(mentions.clear)
                    if (multipleMentions()) event.currentTarget.value = ""
                  }}>
                  <option value="">@ {text("discussion_guest_mention")}</option>
                  <For each={members().filter(entry => entry.id !== current().member.id)} keyed={entry => entry.id}>{entry =>
                    <option value={entry().id}>{entry().name}</option>
                  }</For>
                </select>
              </Show>
              <Button size="sm" type="submit" disabled={busy() || !draft().trim()}><Send class="size-4" />{text("discussion_guest_post")}</Button>
            </div>
          </form>
        </Show>
      </section>
      <Show when={current().permissions.read}>
        <aside class="max-h-[24dvh] shrink-0 overflow-y-auto border-b bg-muted/30 p-3 sm:max-h-none sm:w-64 sm:border-b-0 sm:border-l sm:p-5">
          <h2 class="mb-2 text-sm font-semibold">{text("discussion_guest_members")}</h2>
          <ul class="grid grid-cols-2 gap-2 text-sm sm:grid-cols-1" aria-label={text("discussion_guest_members")}>
            <For each={members()}>{entry => <li class="min-w-0 break-words">
              <span class="font-medium">{entry.name}</span>
              <Show when={entry.guest_kind === "agent"}><span class="ml-1 rounded bg-teal-500/12 px-1 text-xs">{text("discussion_guest_agent")}</span></Show>
              <p class="text-xs text-muted-foreground">{entry.role || text("discussion_guest_role_unset")}</p>
            </li>}</For>
          </ul>
        </aside>
      </Show>
    </div>
    <Show when={sharing()}>
      <DiscussionGuestInvite title={current().title} delegation={current().permissions}
        create={inviteGuest} onClose={() => setSharing(false)} />
    </Show>
  </main>}</Show>
}
