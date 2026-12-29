import { blankDraft, mentionLabels, received, reviseDraft, type RoomDraft } from "./DiscussionDraft"
import { DeliveryNotice, DeliveryReview } from "./DiscussionDelivery"
import { DiscussionInput } from "./DiscussionInput"
import { LinkedMarkdown } from "./LinkActions"
import { Button, Card, IconButton, Modal, SelectField, TextField, ToggleRow } from "../lotus-kit"
import { Clipboard, Scroll, Text, View, cleanup, computed, signal, type ScrollRef } from "nsh"
import { fits, postFor, targets, type Member, type RoomMessage } from "./DiscussionService"
import { guestService, GuestRefusal, invitation, validName, type Membership } from "./GuestService"
import { handoffText } from "./locales/handoff"
import { text, localize as l } from "./preferences"

const muted = "text-sm text-muted-foreground"
export function GuestDiscussion(props: { close: () => void }) {
  const link = signal(""),
    name = signal(""),
    destination = computed(() => invitation(link())?.origin ?? "")
  const room = signal<Membership | null>(null),
    members = signal<Member[]>([]),
    messages = signal<RoomMessage[]>([])
  const busy = signal(false),
    loaded = signal(false),
    error = signal(""),
    notice = signal("")
  const dialog = signal<"leave" | "join" | "invite" | "review" | null>(null),
    roster = signal(false)
  const allowRead = signal(false),
    allowPost = signal(false)
  // Guest messages and operation IDs stay in this view only.
  const local = signal<RoomDraft>(blankDraft())
  const editor = () => local().edit ?? local()
  const draft = () => editor().text, ids = () => editor().ids, pending = () => local().pending
  function revise(text: string, recipients: string[]) {
    if (live && canPost() && !busy() && !dialog()) local.set(reviseDraft(local(), text, recipients))
  }
  const canRead = () => !!room()?.permissions.read,
    canPost = () => !!room()?.permissions.post
  const canJoin = () => !busy() && !!destination() && validName(name())
  const labeledMembers = computed(() => mentionLabels(members()))
  const toName = (id: string) => labeledMembers().find((m) => m.id === id)?.name
  const canSend = () =>
    !busy() && !dialog() && !local().edit &&
    canPost() &&
    !!draft().trim() &&
    fits(draft().trim(), 4096) &&
    (!ids().length ||
      (canRead() && ids().every((id) => !!toName(id)) && (ids().length === 1 || room()?.multi_mentions === true)))
  const first = () => messages()[0]?.sequence ?? 1
  let live = true,
    api = guestService(),
    polling: Promise<void> | undefined,
    scroll: ScrollRef | undefined,
    following = true,
    frame: number | undefined,
    last = 0
  function tail() {
    if (!following || frame !== undefined) return
    frame = requestAnimationFrame(() => {
      frame = undefined
      if (live && following && !roster() && canRead()) scroll?.scrollToEnd({ animated: false })
    })
  }
  function clearDraft() {
    local.set(blankDraft())
    if (dialog() === "review") dialog.set(null)
  }
  function resolveDelivery() {
    local.set(local().edit ?? blankDraft())
    if (dialog() === "review") dialog.set(null)
  }
  function clearHistory() {
    members.set([])
    messages.set([])
    roster.set(false)
    loaded.set(false)
    last = 0
    following = true
    // The same post-only guest still owns both drafts. Hide the recipients
    // and prohibit addressed submissions until read access is restored.
  }
  function update(next: Membership) {
    room.set(next)
    if (!next.permissions.read) clearHistory()
    if (!next.permissions.post) clearDraft()
    if (
      dialog() === "invite" &&
      (!next.permissions.invite || (!canRead() && allowRead()) || (!canPost() && allowPost()))
    )
      dialog.set(null)
  }
  function failure(e: unknown, joining = false) {
    if (!live) return
    const status = e instanceof GuestRefusal ? e.status : 0
    if (joining || status === 401) {
      api.dispose()
      api = guestService()
      room.set(null)
      clearHistory()
      clearDraft()
      dialog.set(null)
    }
    if (status === 403 && !joining) {
      clearHistory()
      const current = room()
      // A 403 on history or a mention can mean only read access was
      // revoked. Freeze the editor until membership is verified again.
      if (current) room.set({ ...current, permissions: { read: false, post: false, invite: false } })
      if (dialog() === "review" || dialog() === "invite") dialog.set(null)
    }
    error.set(
      joining && status === 404
        ? text("discussion_guest_invalid_invite")
        : status === 401
          ? text("discussion_guest_access_lost")
          : status === 403
            ? text("discussion_guest_denied")
            : text("discussion_guest_error"),
    )
  }
  async function pasteInvitation() {
    if (busy() || dialog() || room()) return
    // A single-line secure field can truncate a multiline invitation on macOS.
    // Read only on an explicit paste and never display the one-time code.
    busy.set(true)
    link.set("")
    error.set("")
    try {
      const value = await Clipboard.readText()
      if (!live) return
      if (invitation(value)) link.set(value)
      else error.set("请单独复制一条完整的 HTTPS 或本机回环邀请链接。")
    } catch {
      if (live) error.set("无法读取剪贴板，请检查粘贴权限后重试。")
    } finally {
      if (live) busy.set(false)
    }
  }
  async function history(older = false) {
    const start = first()
    const cursor = older ? Math.max(0, start - 33) : loaded() ? (messages().at(-1)?.sequence ?? 0) : undefined
    const page = await api.read(cursor)
    if (!live) return
    if (older) {
      const before = page.messages.filter((m) => m.sequence < start)
      if (before.length !== start - 1 - cursor!) throw Error()
      following = false
      messages.set([...before, ...messages()])
    } else {
      members.set(page.members)
      if (page.messages.length) messages.set([...messages(), ...page.messages])
      loaded.set(true)
    }
    if (received(local(), room()?.member.id, page.messages)) resolveDelivery()
  }
  async function refresh() {
    try {
      const current = await api.membership()
      if (!live) return
      // A successful recheck supersedes the stale denial. A pending post
      // still has its own review notice until delivery can be confirmed.
      if (!canRead() && !canPost()) error.set("")
      update(current)
      if (canRead()) await history()
      if (live && !pending()) error.set("")
    } catch (e) {
      failure(e)
    }
  }
  async function run(action: () => Promise<void>) {
    if (busy() || !live) return
    busy.set(true)
    error.set("")
    notice.set("")
    try {
      if (polling) await polling
      if (live && room()) await action()
    } catch (e) {
      failure(e)
    } finally {
      if (live) busy.set(false)
    }
  }
  async function join() {
    if (!canJoin() || dialog() !== "join") return
    dialog.set(null)
    busy.set(true)
    error.set("")
    notice.set("")
    try {
      const result = await api.join(link(), name())
      if (!live) return
      link.set("")
      name.set("")
      update(result)
      await refresh()
    } catch (e) {
      failure(e, true)
    } finally {
      if (live) busy.set(false)
    }
  }
  function send() {
    if (!canSend()) return
    const requested = local()
    void run(async () => {
      // A poll already in flight can settle the original before this retry.
      if (local() !== requested || !canPost() || ids().some((id) => !toName(id)) ||
        (ids().length > 1 && !room()?.multi_mentions)) return
      const message = postFor(draft(), ids(), pending())
      local.set({ ...requested, pending: message })
      await api.post(message)
      if (!live || pending()?.operation_id !== message.operation_id) return
      resolveDelivery()
      following = true
      if (!canRead()) notice.set("已发送")
      await refresh()
    })
  }
  function share() {
    if (dialog() !== "invite" || busy()) return
    const permissions = { read: allowRead(), post: allowPost(), invite: false }
    dialog.set(null)
    void run(async () => {
      const invite = await api.invite(permissions)
      if (!live) return
      const outcome = await Clipboard.writeText(invite.url)
      if (!live) return
      if (outcome === "failed") error.set("复制失败，请重新创建邀请。")
      else
        notice.set(
          (outcome === "written" ? "一次性邀请已复制" : "已请求复制邀请") +
            " · " +
            new Date(invite.expires).toLocaleString() +
            " 到期",
        )
    })
  }
  const timer = setInterval(() => {
    if (!live || !room() || busy() || polling) return
    polling = refresh().finally(() => {
      polling = undefined
    })
  }, 2000)
  cleanup(() => {
    live = false
    api.dispose()
    clearInterval(timer)
    if (frame !== undefined) cancelAnimationFrame(frame)
  })
  return (
    <View class="flex-1 bg-background" testID="guest-page">
      <View class="min-h-14 flex-row flex-wrap items-center gap-2 border-b border-border px-4 py-2">
        <IconButton
          id="guest-back"
          icon="arrowLeft"
          label="返回会话"
          disabled={busy()}
          onPress={() => (room() ? dialog.set("leave") : props.close())}
        />
        <Text class="min-w-0 flex-1 truncate text-base font-semibold text-foreground">
          {room() ? "# " + room()?.title : "以访客身份加入"}
        </Text>
        <If when={!!room()}>
          <If when={canRead() && !canPost()}>
            <Text class={muted}>{text("discussion_guest_read_only")}</Text>
          </If>
          <If when={canRead()}>
            <Button
              compact
              id="guest-roster"
              label={
                roster()
                  ? text("discussion_guest_messages")
                  : text("discussion_guest_members") + " (" + members().length + ")"
              }
              onPress={() => {
                roster.set(!roster())
                following = true
                tail()
              }}
            />
          </If>
          <If when={!!room()?.permissions.invite}>
            <Button
              compact
              id="guest-share"
              label={text("discussion_guest_share")}
              disabled={busy()}
              onPress={() => {
                allowRead.set(canRead())
                allowPost.set(canPost())
                dialog.set("invite")
              }}
            />
          </If>
          <IconButton
            id="guest-refresh"
            icon="refresh"
            label={text("refresh_aee88743")}
            disabled={busy()}
            onPress={() => void run(refresh)}
          />
        </If>
      </View>
      <If when={!!error()}>
        <Text class="px-5 py-2 text-sm text-destructive" testID="guest-error">
          {error()}
        </Text>
      </If>
      <If when={!!notice()}>
        <Text class="px-5 py-2 text-sm text-muted-foreground">{notice()}</Text>
      </If>
      <If
        when={!!room()}
        else={
          <Scroll class="min-h-0 flex-1 bg-muted/38">
            <View class="mx-auto w-full max-w-[510px] p-5">
              <Card gap={4} padding={6}>
                <Text class="text-xl font-semibold text-foreground">{"#  " + text("discussion_guest_join")}</Text>
                <Text class={muted}>{text("discussion_guest_join_hint")}</Text>
                <Text class="text-sm font-medium text-foreground">{text("discussion_guest_link")}</Text>
                <Button
                  id="guest-link"
                  disabled={busy()}
                  label={destination() ? "重新粘贴邀请链接" : "粘贴邀请链接"}
                  onPress={pasteInvitation}
                />
                <If when={!!destination()}>
                  <Text class={muted}>{destination()}</Text>
                </If>
                <Text class="text-sm font-medium text-foreground">{text("discussion_guest_display_name")}</Text>
                <TextField
                  testID="guest-name"
                  disabled={busy()}
                  accessibilityLabel={text("discussion_guest_display_name")}
                  placeholder="最多 32 个字符，96 字节"
                  value={name()}
                  onChange={(e) => name.set(e.value)}
                />
                <If when={!!name() && !validName(name())}>
                  <Text class="text-sm text-destructive">请检查显示名及长度。</Text>
                </If>
                <Button
                  id="guest-join"
                  label={busy() ? text("discussion_guest_processing") : text("discussion_guest_join")}
                  variant="primary"
                  disabled={!canJoin()}
                  onPress={() => dialog.set("join")}
                />
              </Card>
            </View>
          </Scroll>
        }
      >
        <If
          when={canRead()}
          else={
            <View class="flex-1 items-center justify-center">
              <If when={canPost()}>
                <Text class={muted}>{text("discussion_guest_post_only")}</Text>
              </If>
            </View>
          }
        >
          <If
            when={roster()}
            else={
              <Scroll
                testID="guest-feed"
                class="min-h-0 flex-1"
                ref={(v) => {
                  scroll = v
                }}
                onScroll={(e) => {
                  if (e.contentSize.height - e.offset.y - e.size.height < 56) following = true
                  else if (e.offset.y < last) following = false
                  last = e.offset.y
                }}
              >
                <View class="mx-auto w-full max-w-[864px] gap-4 p-5" onLayout={tail}>
                  <If when={first() > 1}>
                    <Button
                      compact
                      id="guest-older"
                      disabled={busy()}
                      label={text("load_earlier_messages")}
                      onPress={() => void run(() => history(true))}
                    />
                  </If>
                  <If when={!messages().length}>
                    <Text class={muted}>
                      {loaded() ? text("discussion_guest_empty") : text("discussion_guest_loading")}
                    </Text>
                  </If>
                  <Each of={messages()} key={(m) => m.sequence}>
                    {(m) => (
                      <View class={m().author.id === room()?.member.id ? "items-end gap-1" : "items-start gap-1"}>
                        <Text class="text-xs text-muted-foreground">
                          {(m().author.id === room()?.member.id ? text("discussion_guest_you") : m().author.name) +
                            (m().kind === "agent" ? " · " + text("discussion_guest_agent") : "") +
                            "    " +
                            new Date(m().created_at).toLocaleString()}
                        </Text>
                        <If when={!!targets(m().post).length}>
                          <Text class="text-sm font-medium text-primary">
                            {targets(m().post)
                              .map(
                                (id) =>
                                  "@" +
                                  (m().mention_members?.find((v) => v.id === id)?.name ||
                                    m().mention_name ||
                                    toName(id) ||
                                    l(
                                      "已离开成员",
                                      "Former member",
                                      "已離開的成員",
                                      "退出したメンバー",
                                      "Ancien membre",
                                      "पूर्व सदस्य",
                                    )),
                              )
                              .join(" ")}
                          </Text>
                        </If>
                        <View class={m().author.id === room()?.member.id ? "rounded-2xl bg-muted px-3 py-2" : "w-full"}>
                          <LinkedMarkdown id={"guest-message-" + m().sequence} content={m().post.text} />
                        </View>
                      </View>
                    )}
                  </Each>
                </View>
              </Scroll>
            }
          >
            <Scroll class="min-h-0 flex-1 bg-muted/38">
              <View class="mx-auto w-full max-w-[780px] gap-3 p-4">
                <Each of={members()} key={(m) => m.id}>
                  {(m) => (
                    <Card gap={1}>
                      <Text class="text-sm font-medium text-foreground">
                        {m().name + (m().guest_kind === "agent" ? " · " + text("discussion_guest_agent") : "")}
                      </Text>
                      <Text class={muted}>{m().role || text("discussion_guest_role_unset")}</Text>
                    </Card>
                  )}
                </Each>
              </View>
            </Scroll>
          </If>
        </If>
        <If when={canPost() && !roster()}>
          <View class="mx-auto w-full max-w-[864px] p-4">
            <View class="gap-2 rounded-2xl border border-input bg-card p-3 shadow-sm">
              <If when={!!pending()}>
                <DeliveryNotice id="guest-review" disabled={busy() || !!dialog()} review={() => {
                  if (pending() && !busy() && !dialog()) dialog.set("review")
                }} />
              </If>
              <If when={!canRead() && !!ids().length}>
                <Button compact variant="outline" id="guest-clear-mentions" label={handoffText("clearHiddenMentions")}
                  disabled={busy() || !!dialog()} onPress={() => revise(draft(), [])} />
              </If>
              <If when={canRead() && !!ids().length}>
                <View class="flex-row flex-wrap gap-1">
                  <Each of={ids()} key={(id) => id}>
                    {(id) => (
                      <Button
                        compact
                        id={"guest-remove-" + id()}
                        disabled={busy()}
                        label={
                          "@" +
                          (toName(id()) ||
                            l(
                              "已离开成员",
                              "Former member",
                              "已離開的成員",
                              "退出したメンバー",
                              "Ancien membre",
                              "पूर्व सदस्य",
                            )) +
                          " ×"
                        }
                        onPress={() => revise(draft(), ids().filter((i) => i !== id()))}
                      />
                    )}
                  </Each>
                </View>
              </If>
              <DiscussionInput
                id="guest-body"
                label={text("discussion_guest_message")}
                placeholder={text("discussion_guest_message")}
                readonly={busy() || !!dialog()}
                value={draft()}
                selected={ids()}
                multiple={!!room()?.multi_mentions}
                members={canRead() ? labeledMembers().filter((m) => m.id !== room()?.member.id) : []}
                onChange={revise}
                send={send}
              />
              <View class="flex-row items-center gap-2">
                <If when={canRead()}>
                  <SelectField
                    compact
                    searchable
                    id="guest-mention"
                    width={144}
                    label={text("discussion_guest_mention")}
                    placeholder={l("@ 成员", "@ Member", "@ 成員", "@ メンバー", "@ Membre", "@ सदस्य")}
                    value=""
                    disabled={busy() || ids().length >= 24}
                    options={labeledMembers()
                      .filter((m) => m.id !== room()?.member.id)
                      .map((m) => ({ value: m.id, label: "@" + m.name, disabled: ids().includes(m.id) }))}
                    onChange={(id) => revise(draft(), room()?.multi_mentions ? [...ids(), id] : [id])}
                  />
                </If>
                <Text class="min-w-0 flex-1 text-xs text-muted-foreground">
                  {fits(draft().trim(), 4096)
                    ? ""
                    : l(
                        "超过 4,096 字节",
                        "Over 4,096 bytes",
                        "超過 4,096 位元組",
                        "4,096 バイトを超えています",
                        "Plus de 4 096 octets",
                        "4,096 बाइट से ज़्यादा",
                      )}
                </Text>
                <Button
                  compact
                  variant="primary"
                  id="guest-send"
                  label={pending() && !local().edit ? text("retry_b8784c8d") : text("discussion_guest_post")}
                  disabled={!canSend()}
                  onPress={send}
                />
              </View>
            </View>
          </View>
        </If>
      </If>
      <If when={dialog() === "review" && !!pending() && canPost()}>
        <DeliveryReview
          draft={local()}
          hideRecipients={!canRead()}
          name={toName}
          disabled={busy()}
          cancel={() => dialog.set(null)}
          confirm={() => {
            if (!live || busy() || !canPost() || dialog() !== "review" || !pending()) return
            resolveDelivery()
            error.set("")
          }}
        />
      </If>
      <If when={dialog() === "join"}>
        <Modal
          title="确认加入讨论组？"
          subject={destination()}
          description="请确认你信任此服务。加入将向此地址发送显示名和一次性邀请码。访问凭据仅保留到离开页面。"
          cancel={() => dialog.set(null)}
          action="确认加入"
          disabled={!canJoin()}
          confirm={() => void join()}
        />
      </If>
      <If when={dialog() === "leave"}>
        <Modal
          danger
          title="离开访客讨论？"
          description="此页面的访问凭据和草稿都会清除。再次加入需要新的邀请链接。"
          cancel={() => dialog.set(null)}
          action="离开"
          confirm={props.close}
        />
      </If>
      <If when={dialog() === "invite"}>
        <Modal
          title={text("discussion_guest_share")}
          description="生成一次性邀请并复制到剪贴板。请只交给指定来宾，对方不能继续邀请其他人。"
          cancel={() => dialog.set(null)}
          action="创建并复制"
          disabled={busy() || !(allowRead() || allowPost())}
          confirm={share}
        >
          <ToggleRow
            id="guest-read"
            label={text("discussion_guest_read")}
            value={allowRead()}
            change={allowRead.set}
            disabled={!canRead()}
          />
          <ToggleRow
            id="guest-post"
            label={text("discussion_guest_post")}
            value={allowPost()}
            change={allowPost.set}
            disabled={!canPost()}
          />
        </Modal>
      </If>
    </View>
  )
}
