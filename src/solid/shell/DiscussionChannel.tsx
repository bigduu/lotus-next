import { ArrowDown, AtSign, CheckCheck, ChevronRight, Hash, PanelLeftOpen, Pencil, Plus, Send, UserRound, UserRoundMinus, UserRoundPlus, UsersRound } from "@lucide/solid"
import { DiscussionMenu, type DiscussionActions } from "./DiscussionActions"
import { For, Show, createEffect, createMemo, createSignal, createUniqueId, onSettled } from "solid-js"
import { discussionServerOrigin, discussionsService, type DiscussionBinding, type DiscussionMember, type DiscussionMessage, type DiscussionPost, type DiscussionSessionLink } from "@services/discussions"
import { cn } from "@/lib/utils"
import { getBackendStorageScope, isApiError } from "@services/api"
import { DiscussionGuestError, discussionInvitationUrl, type DiscussionGuest, type DiscussionPermissions } from "@services/discussionGuests"
import { DiscussionGuestInvite, DiscussionGuestSettings } from "./DiscussionGuestForms"
import { Button } from "../ui/button"
import { ConfirmActionDialog } from "../ui/confirm-action-dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu"
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover"
import { DiscussionMentionInput, DiscussionRecipientChips } from "./DiscussionMentionInput"
import { VirtualHistory } from "../history/VirtualHistory"
import { createStickyHistoryFollow } from "../chat/history/createStickyHistoryFollow"
import { createUiLocale, createUiText } from "./uiText"
import { DiscussionMessageBody, DiscussionMessageHeading } from "./DiscussionMessageBody"
import { useComposerDraftOrigin } from "../bootstrap/composerDraftOrigin"
import { createDiscussionDraft, type DiscussionDrafts } from "./discussionDraft"

type Entry = { key: string; message: DiscussionMessage; newDay: boolean }

function messagesAfter(messages: readonly DiscussionMessage[], sequence: number) {
  return messages.filter((message) => {
    if (message.sequence <= sequence) return false
    sequence = message.sequence
    return true
  })
}

function contiguousAfter(messages: readonly DiscussionMessage[], sequence: number) {
  return messages.every((message, index) => message.sequence === sequence + index + 1)
}

function Avatar(props: { name: string; human?: boolean; primary?: boolean }) {
  return <span aria-hidden="true" class={`flex size-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${props.human
    ? "bg-muted text-muted-foreground"
    : props.primary ? "bg-blue-500/12 text-blue-800 dark:text-blue-200" : "bg-teal-500/12 text-teal-800 dark:text-teal-200"}`}>
    <Show when={props.human} fallback={Array.from(props.name.trim())[0]?.toUpperCase() ?? "?"}>
      <UserRound class="size-4" />
    </Show>
  </span>
}

export function DiscussionChannel(props: {
  binding: DiscussionBinding
  readerId: string
  drafts: DiscussionDrafts
  guestAccess: boolean
  multipleMentions: boolean
  sidebarCollapsed: boolean
  reading?: {
    tracked: boolean
    unread: boolean
    hasEarlierGap: boolean
    visible: boolean
    onDisplayed: (visible: readonly number[], own: readonly number[]) => void
    onMarkRead: (fetchedTail: number | undefined) => void
  }
  onOpenSidebar: (button: HTMLButtonElement) => void
  onOpenMemberSession: (link: DiscussionSessionLink) => void
  onAddMember: () => void
  onEditMember: (member: DiscussionMember) => void
  actions?: DiscussionActions
  membersRequested?: boolean
  onMembersOpened?: () => void
  onBindingChange: (binding: DiscussionBinding) => void
  sendSignal: AbortSignal
  ownsSendScope: () => boolean
}) {
  const text = createUiText()
  const earlierGapId = createUniqueId()
  const locale = createUiLocale()
  const [members, setMembers] = createSignal<DiscussionMember[]>([])
  const [messages, setMessages] = createSignal<DiscussionMessage[]>([])
  const [ready, setReady] = createSignal(false)
  const [readError, setReadError] = createSignal("")
  const [earlierStatus, setEarlierStatus] = createSignal<"idle" | "loading" | "failed">("idle")
  const [actionError, setActionError] = createSignal("")
  const [accessLost, setAccessLost] = createSignal(false)
  const [rosterOpen, setRosterOpen] = createSignal(false)
  createEffect(() => props.membersRequested, requested => {
    if (!requested) return
    const frame = requestAnimationFrame(() => { setRosterOpen(true); props.onMembersOpened?.() })
    return () => cancelAnimationFrame(frame)
  })
  const [inviting, setInviting] = createSignal(false)
  const [editingGuest, setEditingGuest] = createSignal<DiscussionGuest>()
  const [removal, setRemoval] = createSignal<DiscussionMember>()
  const [removing, setRemoving] = createSignal(false)
  const [readViewport, setReadViewport] = createSignal<HTMLDivElement | null>(null)
  const [removalError, setRemovalError] = createSignal("")
  const firstSequence = () => messages()[0]?.sequence ?? 1
  const sticky = createStickyHistoryFollow(true)
  const groupId = props.binding.group_id
  const draftOrigin = useComposerDraftOrigin()
  const backend = getBackendStorageScope()
  const origin = draftOrigin()
  const composer = createDiscussionDraft(props.drafts, { backend, group: groupId, reader: props.readerId },
    () => origin !== null && draftOrigin() === origin && getBackendStorageScope() === backend, () => props.multipleMentions)
  const sending = () => composer.sendState()?.status === "sending"
  const sendDisabled = () => sending() || accessLost()
  const dateFormat = createMemo(() => new Intl.DateTimeFormat(locale(), { month: "long", day: "numeric", weekday: "short" }))
  const timeFormat = createMemo(() => new Intl.DateTimeFormat(locale(), { hour: "numeric", minute: "2-digit" }))
  const entries = createMemo<Entry[]>(() => {
    let previous = ""
    return messages().map((message) => {
      const day = new Date(message.created_at).toDateString()
      const newDay = day !== previous
      previous = day
      return { key: String(message.sequence), message, newDay }
    })
  })
  const primary = (id: string) => id === props.binding.member.id
  const ownMessages = createMemo(() => messages().filter(message => message.kind === "human" && primary(message.author.id))
    .map(message => message.sequence))
  const sessionLink = (id: string) => props.binding.local_members?.find(link => link.member_id === id)
  const controller = new AbortController()
  let cursor: number | undefined
  let latestWindowSize = 0
  let reading = false
  let readingEarlier = false
  let rosterRevision = 0
  let editor: HTMLTextAreaElement | undefined
  let captureBeforePrepend: (() => void) | undefined
  let readFrame: number | undefined

  const canRecordRead = () => props.reading?.tracked && props.reading.visible && !accessLost()
    && !inviting() && !editingGuest() && !removal() && document.visibilityState !== "hidden"
  const recordReading = () => {
    if (readFrame !== undefined || !canRecordRead()) return
    // Give the virtual rows and sticky follower time to finish applying the new window.
    readFrame = requestAnimationFrame(() => {
      readFrame = requestAnimationFrame(() => {
        readFrame = undefined
        const viewport = readViewport()
        if (!viewport || !canRecordRead() || viewport.clientHeight === 0) return
        if (sticky.following() && viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop > 2) return
        const bounds = viewport.getBoundingClientRect()
        const top = Math.max(0, bounds.top)
        const bottom = Math.min(window.innerHeight, bounds.bottom)
        const visible: number[] = []
        for (const message of viewport.querySelectorAll<HTMLElement>("[data-discussion-message]")) {
          const body = message.querySelector("[data-history-reading-content]") ?? message
          const rect = body.getBoundingClientRect()
          if (rect.height > 0 && Math.min(bottom, rect.bottom) - Math.max(top, rect.top) >= Math.min(20, rect.height)) {
            visible.push(Number(message.dataset.discussionMessage))
          }
        }
        props.reading?.onDisplayed(visible, ownMessages())
      })
    })
  }

  createEffect(() => [readViewport(), props.reading?.tracked] as const, ([viewport, tracked]) => {
    if (!viewport || !tracked) return
    const observer = new ResizeObserver(recordReading)
    observer.observe(viewport)
    if (viewport.firstElementChild) observer.observe(viewport.firstElementChild)
    return () => observer.disconnect()
  })
  createEffect(() => [messages(), readViewport(), canRecordRead()] as const, recordReading)

  const unavailable = (error: unknown) => props.actions && isApiError(error) && error.status === 404
  const readFailure = (error: unknown) => unavailable(error)
    ? text("discussion_manage_unavailable") : error instanceof Error ? error.message : text("discussion_read_failed")
  const checkAccessFailure = (error: unknown) => {
    if (!isApiError(error) || ![401, 403, 404].includes(error.status)) return false
    setAccessLost(true)
    if (!unavailable(error)) composer.discard(error.status === 401)
    return true
  }

  const refresh = async () => {
    if (reading || controller.signal.aborted) return
    reading = true
    const revision = rosterRevision
    try {
      do {
        const after = cursor
        const page = await discussionsService.read(groupId, after, controller.signal)
        if (controller.signal.aborted || revision !== rosterRevision) return
        const incoming = messagesAfter(page.messages, after ?? 0)
        const tail = incoming.at(-1)?.sequence ?? after ?? 0
        const previousSequence = after ?? page.last_sequence - incoming.length
        if (page.group_id !== groupId || !contiguousAfter(incoming, previousSequence)
          || tail > page.last_sequence || (after === undefined && tail !== page.last_sequence)) {
          throw new Error(text("discussion_read_failed"))
        }
        if (after === undefined) latestWindowSize = incoming.length
        cursor = tail
        setAccessLost(false)
        composer.reconcile(page.messages)
        setMembers(page.members)
        if (incoming.length) setMessages(previous => [...previous, ...incoming])
        setReady(true)
        setReadError("")
        if (!incoming.length || cursor >= page.last_sequence) break
      } while (!controller.signal.aborted)
      const observedBinding = props.binding
      const roster = members().filter(member => !member.guest_kind)
      if (observedBinding.can_manage_members &&
          (observedBinding.local_members.length !== roster.length || roster.some(member => !sessionLink(member.id)))) {
        const bindings = await discussionsService.list(controller.signal)
        const current = bindings.find(binding => binding.group_id === groupId)
        if (current && !controller.signal.aborted && revision === rosterRevision && observedBinding === props.binding) {
          props.onBindingChange(current)
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        checkAccessFailure(error)
        setReadError(readFailure(error))
      }
    } finally {
      reading = false
    }
  }

  const loadEarlier = async () => {
    const before = firstSequence()
    if (before <= 1 || readingEarlier || accessLost() || controller.signal.aborted) return
    // Bamboo assigns contiguous one-based sequences and returns a bounded page
    // after a cursor. Request the preceding range and discard any overlap at the beginning of the room.
    const after = Math.max(0, before - latestWindowSize - 1)
    readingEarlier = true
    sticky.pause()
    setEarlierStatus("loading")
    let status: "idle" | "failed" = "idle"
    try {
      const page = await discussionsService.read(groupId, after, controller.signal)
      if (controller.signal.aborted || accessLost()) return
      const older = messagesAfter(page.messages, after).filter(message => message.sequence < before)
      if (page.group_id !== groupId || older.length !== before - after - 1 || !contiguousAfter(older, after)) {
        status = "failed"
        return
      }
      composer.reconcile(older)
      // Restore the visible message body, which can move when its date heading is removed.
      if (!sticky.following()) captureBeforePrepend?.()
      setMessages(current => [...older, ...current])
    } catch (error) {
      if (controller.signal.aborted) return
      if (checkAccessFailure(error)) setReadError(readFailure(error))
      else status = "failed"
    } finally {
      readingEarlier = false
      if (!controller.signal.aborted) setEarlierStatus(status)
    }
  }

  onSettled(() => {
    void refresh()
    const interval = window.setInterval(() => { void refresh() }, 2000)
    document.addEventListener("visibilitychange", recordReading)
    return () => {
      controller.abort()
      window.clearInterval(interval)
      document.removeEventListener("visibilitychange", recordReading)
      if (readFrame !== undefined) cancelAnimationFrame(readFrame)
    }
  })

  createEffect(() => composer.sendState(), result => {
    if (!result) return
    if (result.status === "sending") setActionError("")
    if (result.status === "rejected") {
      if (isApiError(result.error) && [401, 403, 404].includes(result.error.status)) setAccessLost(true)
      setActionError(unavailable(result.error) ? text("discussion_manage_unavailable")
        : result.error instanceof Error ? result.error.message : text("discussion_write_failed"))
    }
    if (result.status === "confirmed") {
      if (!props.reading || sticky.following()) sticky.resume()
      void refresh()
    }
  })

  const sendPost = async (post: DiscussionPost, fresh: boolean) => {
    const signal = props.sendSignal
    const inScope = () => !signal.aborted && getBackendStorageScope() === backend && props.ownsSendScope()
    if (!inScope() || accessLost() || !composer.startSend(post.operation_id)) return
    const operationId = post.operation_id
    const unconfirmed = () => composer.finishSend({ operationId, status: "unconfirmed" })
    try {
      await discussionsService.post(groupId, post, signal)
      if (inScope()) composer.finishSend({ operationId, status: "confirmed" })
      else unconfirmed()
    } catch (error) {
      if (!inScope()) {
        unconfirmed()
        return
      }
      if (isApiError(error) && [401, 403, 404].includes(error.status)) {
        composer.finishSend({ operationId, status: "rejected", error },
          unavailable(error) ? undefined : error.status === 401 ? "host" : "room")
      } else if (fresh && isApiError(error) && [400, 422].includes(error.status)) {
        composer.finishSend({ operationId, status: "rejected", error })
      } else unconfirmed()
    }
  }

  const send = (event: SubmitEvent) => {
    event.preventDefault()
    if (composer.isSending() || accessLost()) return
    const attempt = composer.prepare()
    if (attempt) void sendPost(attempt.post, attempt.fresh)
  }

  const createInvite = async (permissions: DiscussionPermissions) => {
    try {
      const invitation = await discussionsService.inviteGuest(groupId, permissions)
      return { url: discussionInvitationUrl(invitation.origin ?? discussionServerOrigin(), groupId, invitation.code), expiresAt: Date.parse(invitation.expires_at) }
    } catch (error) {
      if (isApiError(error)) throw new DiscussionGuestError(error.status)
      throw error
    }
  }

  const openGuest = async (member: DiscussionMember) => {
    setActionError("")
    try {
      const guest = (await discussionsService.guests(groupId, controller.signal))
        .find(guest => guest.member.id === member.id)
      if (!guest) throw new Error("Guest is unavailable")
      setRosterOpen(false)
      setEditingGuest(guest)
    } catch {
      if (!controller.signal.aborted) setActionError(text("discussion_guest_error"))
    }
  }

  const remove = async (member: DiscussionMember) => {
    if (removing()) return
    setRemoving(true)
    setRemovalError("")
    try {
      const binding = await discussionsService.removeMember(groupId, member.id)
      rosterRevision += 1
      props.onBindingChange(binding)
      setMembers(previous => previous.filter(entry => entry.id !== member.id))
      setRemoval(undefined)
      await refresh()
    } catch (error) {
      setRemovalError(error instanceof Error ? error.message : text("discussion_write_failed"))
    } finally {
      setRemoving(false)
    }
  }

  return <main class="discussion-pane relative flex min-h-0 min-w-0 flex-1 flex-col bg-background" aria-label={props.binding.title} data-discussion-channel>
    <header role="banner" class="flex min-h-14 min-w-0 shrink-0 items-center gap-2 border-b px-3 py-2">
      <Button type="button" size="icon" variant="ghost" class={props.sidebarCollapsed ? "" : "md:hidden"}
        aria-label={text("menu_4ce4cafd")} onClick={(event) => props.onOpenSidebar(event.currentTarget)}><PanelLeftOpen class="size-4" /></Button>
      <Hash class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div class="min-w-0 flex-1">
        <h1 class="truncate text-base font-semibold" title={props.binding.title}>{props.binding.title}</h1>
        <Show when={props.reading?.hasEarlierGap && !accessLost()}>
          <p id={earlierGapId} class="truncate text-xs text-muted-foreground" title={text("discussion_earlier_unread_gap")}>
            {text("discussion_earlier_unread_gap")}
          </p>
        </Show>
      </div>
      <Show when={props.reading?.unread && !accessLost()}>
        <Button type="button" size="sm" variant="ghost"
          aria-label={text("discussion_mark_read")} title={text("discussion_mark_read")}
          aria-describedby={props.reading?.hasEarlierGap ? earlierGapId : undefined}
          onClick={() => props.reading?.onMarkRead(cursor)}>
          <CheckCheck class="size-4" /><span class="hidden sm:inline">{text("discussion_mark_read")}</span>
        </Button>
      </Show>
      <Show when={props.guestAccess && !accessLost()}>
        <Button type="button" size="sm" variant="outline" aria-label={text("discussion_guest_invite")}
          title={text("discussion_guest_invite")} onClick={() => setInviting(true)}>
          <UserRoundPlus class="size-4" /><span class="hidden sm:inline">{text("discussion_guest_invite")}</span>
        </Button>
      </Show>
      <Popover open={rosterOpen()} onOpenChange={setRosterOpen} placement="bottom-end">
        <PopoverTrigger as={Button} type="button" size="sm" variant="ghost" title={text("discussion_members")} aria-label={text("discussion_members")}>
          <UsersRound class="size-4" /> <span class="tabular-nums">{members().length || 1}</span>
        </PopoverTrigger>
        <PopoverContent class="max-h-80 w-80 max-w-[calc(100vw-1rem)] overflow-y-auto p-2" aria-label={text("discussion_members")}>
          <h2 class="px-2 py-1.5 text-sm font-semibold">{text("discussion_members")}</h2>
          <ul>
            <For each={members().length ? members() : [props.binding.member]} keyed={member => member.id}>{member => {
              const details = () => <>
                <Avatar name={member().name} primary={primary(member().id)} />
                <span class="min-w-0 flex-1">
                  <span class="block break-words text-sm font-medium">{member().name}</span>
                  <span class="block break-words text-xs text-muted-foreground">{member().role || text("discussion_guest_role_unset")}</span>
                </span>
              </>
              const editLabel = () => text("discussion_edit_member_role", { v0: member().name })
              const removeLabel = () => text("discussion_remove_member", { v0: member().name })
              return <li class="flex items-center">
                <Show when={sessionLink(member().id)} fallback={<div class="flex min-w-0 flex-1 items-center gap-2.5 p-2">{details()}</div>}>
                  {link => <button type="button" class="flex min-w-0 flex-1 items-center gap-2.5 rounded-md p-2 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                    aria-label={text("discussion_open_member_session", { v0: member().name })} disabled={sending()}
                    onClick={() => { setRosterOpen(false); props.onOpenMemberSession(link()) }}>
                    {details()}<ChevronRight class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  </button>}
                </Show>
                <Show when={props.guestAccess && member().guest_kind}>
                  <Button type="button" variant="ghost" size="icon" class="size-7 shrink-0 text-muted-foreground"
                    aria-label={text("discussion_guest_settings_for", { v0: member().name })}
                    onClick={() => { void openGuest(member()) }}>
                    <Pencil class="size-3.5" />
                  </Button>
                </Show>
                <Show when={props.binding.can_manage_members && sessionLink(member().id)}>
                  <Button type="button" variant="ghost" size="icon" class="size-7 shrink-0 text-muted-foreground"
                    aria-label={editLabel()} title={editLabel()} disabled={sending()}
                    onClick={() => { setRosterOpen(false); props.onEditMember(member()) }}>
                    <Pencil class="size-3.5" />
                  </Button>
                  <Show when={!primary(member().id)}>
                    <Button type="button" variant="ghost" size="icon" class="size-7 shrink-0 text-muted-foreground hover:text-destructive"
                      aria-label={removeLabel()} title={removeLabel()} disabled={sending()}
                      onClick={() => { setRosterOpen(false); setRemovalError(""); setRemoval(member()) }}>
                      <UserRoundMinus class="size-3.5" />
                    </Button>
                  </Show>
                </Show>
              </li>
            }}</For>
          </ul>
          <Show when={props.binding.can_add_members}>
            <div class="mt-1 border-t pt-1">
              <Button type="button" variant="ghost" size="sm" class="w-full justify-start" disabled={sending()}
                onClick={() => { setRosterOpen(false); props.onAddMember() }}>
                <Plus class="size-4" />{text("discussion_add_local_agent")}
              </Button>
            </div>
          </Show>
        </PopoverContent>
      </Popover>
      <Show when={props.actions && props.binding.revision !== undefined && !accessLost()}>
        <DiscussionMenu binding={props.binding} actions={props.actions} onMembers={() => setRosterOpen(true)} />
      </Show>
    </header>
    <Show when={inviting()}>
      <DiscussionGuestInvite title={props.binding.title} create={createInvite} onClose={() => setInviting(false)} />
    </Show>
    <Show when={editingGuest()} keyed>{guest =>
      <DiscussionGuestSettings guest={guest} onClose={() => setEditingGuest(undefined)}
        save={async (role, permissions) => {
          await discussionsService.updateGuest(groupId, guest.member.id, role, permissions)
          await refresh()
        }}
        revoke={async () => {
          await discussionsService.revokeGuest(groupId, guest.member.id)
          await refresh()
        }} />
    }</Show>
    <section class="relative flex min-h-0 min-w-0 flex-1" aria-label={text("discussion_messages")}>
      <VirtualHistory class="w-full" contentClass="discussion-column" entries={entries()} estimateSize={entry => entry.newDay ? 116 : 76} keepVisibleRowPosition
        registerCaptureBeforePrepend={capture => { captureBeforePrepend = capture ?? undefined }}
        followingLatest={sticky.following()} onScrollElement={element => { sticky.bind(element); setReadViewport(element) }}
        onScroll={() => { sticky.onScroll(); recordReading() }}
        before={<>
          <Show when={firstSequence() > 1 && !accessLost()}>
            <div class="flex flex-col items-center pb-3">
              <Button type="button" variant="ghost" size="sm" disabled={earlierStatus() === "loading"} onClick={() => { void loadEarlier() }}>
                <span aria-live="polite">{text(earlierStatus() === "loading" ? "loading_earlier_messages" : "load_earlier_messages")}</span>
              </Button>
              <Show when={earlierStatus() === "failed"}>
                <p role="alert" class="text-xs text-destructive">{text("load_earlier_messages_failed")}</p>
              </Show>
            </div>
          </Show>
          <Show when={!messages().length}>
            <div class="flex flex-col items-center gap-3 py-16 text-center text-sm text-muted-foreground">
              <Hash class="size-7" aria-hidden="true" />{text(ready() ? "discussion_no_messages" : "discussion_loading")}
            </div>
          </Show>
        </>}
        renderEntry={entry => {
          const message = () => entry().message
          const agent = () => message().kind === "agent"
          const mine = () => !agent() && primary(message().author.id)
          const author = () => mine() ? text("discussion_you") : message().author.name
          const avatar = () => <Avatar name={author()} human={!agent()} primary={primary(message().author.id)} />
          return <article class={cn("min-w-0 py-4", !entry().newDay && "border-t border-border/70")} data-discussion-message={message().sequence}>
            <Show when={entry().newDay}>
              <div class="mb-4 flex items-center gap-3 text-xs text-muted-foreground">
                <span class="h-px flex-1 bg-border" aria-hidden="true" />
                <time datetime={message().created_at}>{dateFormat().format(new Date(message().created_at))}</time>
                <span class="h-px flex-1 bg-border" aria-hidden="true" />
              </div>
            </Show>
            <div data-history-reading-content class={cn("flex min-w-0 gap-3", mine() && "justify-end")}>
              <Show when={!mine()}>
                <Show when={agent() && sessionLink(message().author.id)} fallback={avatar()}>
                  {link => <button type="button" class="self-start rounded-full outline-none hover:ring-2 hover:ring-ring/40 focus-visible:ring-2 focus-visible:ring-ring"
                    disabled={sending()} aria-label={text("discussion_open_member_session", { v0: author() })}
                    onClick={() => props.onOpenMemberSession(link())}>{avatar()}</button>}
                </Show>
              </Show>
              <div class={cn("min-w-0", mine() ? "max-w-[85%]" : "flex-1")}>
                <DiscussionMessageHeading author={author()} own={mine()} role={agent() ? message().author.role : undefined}
                  badge={agent() && message().author.guest_kind === "agent" ? text("discussion_guest_external_agent") : undefined}
                  createdAt={message().created_at} time={timeFormat().format(new Date(message().created_at))} />
                <DiscussionMessageBody message={message()} members={members()}
                  class={mine() ? "user-message-surface ml-auto w-fit rounded-2xl px-3.5 py-2" : undefined} />
              </div>
            </div>
          </article>
        }} />
      <Show when={!sticky.following()}>
        <div class="pointer-events-none absolute inset-x-0 bottom-1 flex justify-center">
          <Button type="button" size="icon" variant="outline" class="pointer-events-auto rounded-full" aria-label={text("scroll_to_bottom_2b05ff67")} onClick={sticky.resume}><ArrowDown class="size-4" /></Button>
        </div>
      </Show>
    </section>
    <div class="discussion-column shrink-0 pb-3 pt-1">
      <Show when={readError()}><p role="status" class="pb-2 text-sm text-destructive">{readError()}</p></Show>
      <Show when={actionError()}><p role="alert" class="pb-2 text-sm text-destructive">{actionError()}</p></Show>
      <Show when={sending()}><p role="status" class="pb-2 text-sm text-muted-foreground">{text("sending_364970d8")}</p></Show>
      <Show when={!sendDisabled() && composer.draft().pending.length}>
        <div class="pb-2 text-sm">
          <p role="alert" class="text-muted-foreground">{text("discussion_send_unconfirmed")}</p>
          <div class="max-h-44 overflow-y-auto">
            <For each={composer.draft().pending}>{entry => {
              const description = `discussion-pending-${entry.post.operation_id}`
              return <div class="flex min-w-0 items-center gap-2">
                <span id={description} class="min-w-0 flex-1 truncate" title={entry.post.text}>{entry.post.text}</span>
                <Button type="button" size="sm" variant="outline" aria-describedby={description}
                  onClick={() => { void sendPost(entry.post, false) }}>{text("discussion_retry_send")}</Button>
              </div>
            }}</For>
          </div>
        </div>
      </Show>
      <form class="min-w-0 rounded-2xl border border-input bg-card px-2 pb-2 focus-within:border-ring/50" onSubmit={send}>
        <DiscussionRecipientChips members={composer.selected()} disabled={accessLost()}
          label={name => text("discussion_clear_mention", { v0: name })} onRemove={composer.removeRecipient} />
        <DiscussionMentionInput inputRef={element => { editor = element }} class="max-h-44 min-h-13 text-base leading-7" rows={1}
          label={text("discussion_message")} suggestionLabel={text("discussion_guest_mention")}
          placeholder={text("discussion_write_to", { v0: props.binding.title })} value={composer.draft().text}
          members={members()} selected={composer.selected().map(member => member.id)} onInput={composer.edit}
          onMention={composer.addRecipient} disabled={accessLost()}
          onEnter={form => form?.requestSubmit()} />
        <div class="flex items-center justify-between gap-2 px-1">
          <DropdownMenu placement="top-start">
            <DropdownMenuTrigger as={Button} type="button" size="icon" variant="ghost" class="size-8 text-muted-foreground" aria-label={text("discussion_mention")}
              disabled={accessLost() || !members().length}><AtSign class="size-4" /></DropdownMenuTrigger>
            <DropdownMenuContent class="max-h-56 max-w-72 overflow-y-auto">
              <For each={members()} keyed={member => member.id}>{member => <DropdownMenuItem onSelect={() => {
                composer.addRecipient(member())
                requestAnimationFrame(() => editor?.focus())
              }}>@{member().name}</DropdownMenuItem>}</For>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button type="submit" size="sm" disabled={!composer.draft().text.trim() || sendDisabled()}><Send class="size-4" />{text("send_message_00881483")}</Button>
        </div>
      </form>
    </div>
    <Show when={removal()} keyed>{member =>
      <ConfirmActionDialog open title={text("discussion_remove_member_title", { v0: member.name })}
        description={text("discussion_remove_description", { v0: member.name, v1: props.binding.title })}
        confirmLabel={text("discussion_remove_confirm")} busy={removing()} error={removalError()}
        onClose={() => setRemoval(undefined)} onConfirm={() => { void remove(member) }} />
    }</Show>
  </main>
}
