import { Button, Card, Checkbox, DiffViewer, focusRing, Icon, PaneHeading, TextField, typography } from "../lotus-kit"
import { computed, signal, Text, View } from "nsh"
import { displayFileChangePath } from "../../src/lib/chat/fileChangePresentation"
import type { Conversation } from "./conversation"
import { rootEdits, type Edit } from "./ReviewSources"
import { Coverage, mainLabel, Pager, reviewSources } from "./ReviewControls"
import { actorName, editSize, fileSize, groupFiles, pageOf, reviewed, safeName, sameEdit, searchFiles, type FileGroup } from "./ReviewFiles"
import { localize, text } from "./preferences"
export { changedFile } from "./ReviewSources"

const count = (key: "count_changes" | "count_files", n: number) => text(key).replace("{{count}}", String(n))
const source = (edit: Edit) => actorName(edit, mainLabel())
function scope(c: Conversation) {
  const info = c.info() ?? c.interruptedSession?.()
  if (!info || c.connecting() || info.localText || c.sessionAccess?.() === false) return ""
  return JSON.stringify([c.base(), c.selected(), info.birth, info.created, info.projectId, info.workspace, c.owner()])
}

export function ChangeReview(p: { chat: Conversation }) {
  const key = computed(() => scope(p.chat))
  return (
    <View class="gap-3">
      <If when={!key() || !p.chat.info()}>
        <Text testID="review-unavailable" class={typography.muted}>
          {localize("暂时无法核实当前会话", "Cannot verify this session right now", "暫時無法核實目前的會話",
            "現在のセッションを確認できません", "Session invérifiable pour le moment", "अभी इस सत्र की पुष्टि नहीं हो सकी")}
        </Text>
      </If>
      <Each of={key() ? [key()] : []} key={(id) => id}>
        {(id) => <Review chat={p.chat} identity={id()} />}
      </Each>
    </View>
  )
}

function Review(p: { chat: Conversation; identity: string }) {
  const c = p.chat, identity = p.identity
  const sources = reviewSources(c, () => identity === scope(c), forgetChild)
  const roots = computed(() => rootEdits(c.rows(), c.info()?.workspace || ""))
  const groups = computed(() => groupFiles([
    ...roots(),
    ...(sources.permitted() ? sources.histories().flatMap((h) => h.edits) : []),
  ]))
  const seen = signal(new Map<string, Edit[]>())
  const checked = (group: FileGroup) => reviewed(group, seen().get(group.id))
  const query = signal(""), unseen = signal(false), browsing = signal(false)
  const anchor = signal(""), selected = signal(""), edit = signal("")
  const results = computed(() => searchFiles(unseen() ? groups().filter((g) => !checked(g)) : groups(), query()))
  const start = () => pageOf(results().findIndex((row) => row.group.id === anchor()), fileSize)
  const files = computed(() => results().slice(start(), start() + fileSize).map((row, index) => ({ ...row, index })))
  const visible = () => groups().length <= fileSize || browsing()
  const active = computed(() => results().find((row) => row.group.id === selected())?.group)
  const item = computed(() => {
    const edits = active()?.edits
    return edits?.find((entry) => entry.id === edit()) ?? edits?.at(-1)
  })
  const offset = () => pageOf(active()?.edits.findIndex((entry) => entry.id === item()?.id) ?? 0, editSize)
  const edits = computed(() => active()?.edits.slice(offset(), offset() + editSize).map((entry, index) => ({ entry, index })) ?? [])
  const notes = signal(new Map<string, { edit: Edit; body: string }>())
  function forgetChild(actor?: string) {
    const revoked = (entry: Edit) => !!entry.actor && (!actor || entry.actor === actor)
    notes.update(items => new Map([...items].filter(([, value]) => !revoked(value.edit))))
    seen.update(items => new Map([...items].filter(([, edits]) => !edits.some(revoked))))
  }
  const note = () => {
    const current = item()
    const saved = current && notes().get(current.id)
    return current && saved && sameEdit(current, saved.edit) ? saved.body : undefined
  }
  const label = (group: FileGroup) => safeName(displayFileChangePath(group.path, "relative", c.info()?.workspace))
  const actors = (group: FileGroup) => Array.from(new Set(group.edits.map(source))).join(" / ")
  function choose(group: FileGroup, match?: string) {
    const close = group.id === selected() && !match && !browsing()
    selected.set(close ? "" : group.id)
    anchor.set(group.id)
    edit.set(match ?? "")
    browsing.set(false)
  }
  function toggle() {
    const group = active()
    if (!group || group.partial) return
    const next = new Map(seen())
    if (checked(group)) next.delete(group.id)
    else next.set(group.id, group.edits)
    seen.set(next)
  }
  function setNote(body?: string) {
    const current = item()
    if (!current) return
    const next = new Map(notes())
    if (body === undefined) next.delete(current.id)
    else next.set(current.id, { edit: current, body })
    notes.set(next)
  }
  function discuss() {
    const current = item(), body = note()?.trim()
    if (!sources.canRead() || c.busy() || !body || !current) return
    const label = [source(current), current.workspace, current.filePath].filter(Boolean).map(safeName).join("  ·  ")
    c.draft.update((v) => v + (v ? "\n" : "") + label + "\n" + body + "\n")
    setNote()
  }
  // Keep local edits above the visibility boundary. Only a confirmed
  // session can display a diff, read another page or copy a note.
  return (
    <If when={sources.canRead()}>
      <PaneHeading
        label={text("file_changes_4d016b2f") + "   ·   " + text("review_seen") + " " + groups().filter(checked).length + " / " + groups().length}
        refresh={sources.permitted() && sources.children() ? () => void sources.request("reload") : undefined}
        pending={sources.pending()} error={sources.error()}
      />
      <Coverage sources={sources} />
      <If when={!groups().length && !sources.pending() && !sources.error() && !sources.incomplete()}>
        <Text class={typography.muted}>{text("this_session_has_no_file_changes_to_review_yet_062e5342")}</Text>
      </If>
      <If when={groups().length > fileSize}>
        <View class="flex-row flex-wrap items-center justify-between gap-2">
          <Text class={typography.muted}>{count("count_files", groups().length)}</Text>
          <Button compact id="review-browse" label={text(browsing() ? "review_hide_files" : "review_switch_file")}
            onPress={() => browsing.update((value) => !value)} />
        </View>
      </If>
      <If when={visible() && !!groups().length}>
        <TextField testID="review-search" accessibilityLabel={text("review_search_changes")}
          placeholder={text("review_search_changes")} value={query()} class="w-full"
          onChange={(event) => { query.set(event.value); anchor.set("") }} />
        <Checkbox id="review-unseen" label={text("review_unseen")} checked={unseen()}
          onChange={(value) => { unseen.set(value); anchor.set("") }} />
        <If when={!files().length}>
          <Text class={typography.muted}>{text("review_no_matches")}</Text>
        </If>
        <Each of={files()} key={(file) => file.group.id}>
          {(file) => (
            <View role="button" accessible focusable focusVisibleStyle={focusRing()}
              accessibilityLabel={safeName(file().group.path) + " · " + actors(file().group)}
              accessibilityState={{ expanded: active()?.id === file().group.id }}
              testID={"review-file-" + file().index}
              class={active()?.id === file().group.id ? "gap-1 rounded-lg bg-accent p-2" : "gap-1 rounded-lg p-2 hover:bg-accent"}
              onPress={() => choose(file().group, file().match)}>
              <View class="flex-row items-center gap-2">
                <Icon name={checked(file().group) ? "check" : "edit"} size={15} />
                <Text class="min-w-0 flex-1 truncate font-mono text-sm text-foreground">{label(file().group)}</Text>
                <Icon name={active()?.id === file().group.id ? "down" : "next"} size={14} />
              </View>
              <Text class="truncate text-xs text-muted-foreground">{actors(file().group)}</Text>
              <View class="flex-row flex-wrap items-center gap-2">
                <Text class={typography.muted}>{count("count_changes", file().group.edits.length)}</Text>
                <If when={file().group.partial}><Text class={typography.muted}>{text("truncated_4fb9aa6e")}</Text></If>
                <Text class="text-xs text-green-600">{"+" + file().group.plus}</Text>
                <Text class="text-xs text-red-500">{"−" + file().group.minus}</Text>
              </View>
            </View>
          )}
        </Each>
        <Pager id="files" count={results().length} start={start()} size={fileSize}
          jump={(index) => anchor.set(results()[index]?.group.id ?? "")} />
      </If>
      <Each of={active() ? [active()!] : []} key={(g) => g.id}>
        {(group) => (
          <Card variant="panel">
            <Text class="font-mono text-sm text-foreground">{safeName(group().path)}</Text>
            <If when={group().edits.length > 1}>
              <Pager id="edits" count={group().edits.length} start={offset()} size={editSize}
                jump={(index) => edit.set(index + editSize >= group().edits.length ? "" : group().edits[index].id)} />
              <Each of={edits()} key={(row) => row.entry.id}>
                {(row) => (
                  <View role="button" accessible focusable focusVisibleStyle={focusRing()}
                    testID={"review-edit-" + row().index}
                    accessibilityLabel={source(row().entry) + " · " + (offset() + row().index + 1)}
                    accessibilityState={{ selected: row().entry.id === item()?.id }}
                    class={row().entry.id === item()?.id ? "rounded-lg bg-accent px-2 py-2" : "rounded-lg px-2 py-2 hover:bg-accent"}
                    onPress={() => edit.set(row().entry.id)}>
                    <Text class="truncate text-sm text-foreground">{(offset() + row().index + 1) + " · " + source(row().entry)}</Text>
                  </View>
                )}
              </Each>
            </If>
            <Each of={item() ? [item()!] : []} key={(entry) => entry.id}>
              {(entry) => (
                <View class="gap-2">
                  <Text class={typography.muted}>
                    {[source(entry()), safeName(entry().operation), entry().created].filter(Boolean).join("  ·  ")}
                  </Text>
                  <DiffViewer id="review-diff" lines={entry().lines} />
                  <View class="flex-row flex-wrap items-center justify-between gap-2">
                    <Button compact id="review-discuss"
                      label={text(note() !== undefined ? "cancel_2cd0f3be" : "review_discuss")}
                      onPress={() => setNote(note() === undefined ? "" : undefined)} />
                    <If when={!group().partial} else={<Text class={typography.muted}>{text("truncated_4fb9aa6e")}</Text>}>
                      <Button compact id="mark-reviewed"
                        label={text(checked(group()) ? "review_seen" : "review_mark")} onPress={toggle} />
                    </If>
                  </View>
                  <If when={note() !== undefined}>
                    <TextField testID="review-note" variant="textarea"
                      placeholder={localize("审查备注…", "Review note…", "檢閱備註…", "レビューのメモ…", "Note de révision…", "समीक्षा टिप्पणी…")}
                      class="h-16 p-2" value={note() ?? ""} onChange={(e) => setNote(e.value)} />
                    <View class="flex-row justify-end">
                      <Button id="review-comment" compact
                        label={localize("添加到草稿", "Add to draft", "加入草稿", "下書きに追加", "Ajouter au brouillon", "ड्राफ़्ट में जोड़ें")}
                        disabled={!sources.canRead() || !note()?.trim() || c.busy()} onPress={discuss} />
                    </View>
                  </If>
                </View>
              )}
            </Each>
          </Card>
        )}
      </Each>
    </If>
  )
}
