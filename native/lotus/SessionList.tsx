import { cleanup, computed, effect, Scroll, signal, Text, untracked, View } from "nsh"
import { Icon, IconButton } from "./Icons"
import { Menu, Modal } from "./ui"
import { text as tr } from "./preferences"
import type { Conversation } from "./conversation"
import { SessionRow } from "./SessionMenu"
import { member, mutateOne, readGroups, type BatchItem, type Group, type Listed, type BatchKind } from "./SessionBatch"
type Tab = "recent" | "pin" | "project"
type Entry =
  | { type: "row"; item: Listed }
  | { type: "heading"; id: string; title: string; count: number; nested: boolean }
type Selection = { base: string; targets: BatchItem[] }

function grouped(items: Listed[], groups: Group[], closed: Set<string>, query: string) {
  const entries: Entry[] = []
  function heading(id: string, title: string, count: number, nested = false) {
    entries.push({ type: "heading", id, title, count, nested })
    return !!query || !closed.has(id)
  }
  function rows(values: Listed[]) {
    for (const item of values) entries.push({ type: "row", item })
  }
  const projects = new Map(groups.map((g) => [g.id, g]))
  const buckets = new Map<string, Listed[]>()
  for (const item of items) {
    const key = item.project_id && projects.has(item.project_id) ? item.project_id : ""
    const bucket = buckets.get(key) ?? []
    bucket.push(item)
    buckets.set(key, bucket)
  }
  for (const [id, values] of buckets) {
    const project = projects.get(id)
    if (!heading(JSON.stringify(["p", id]), project?.name || "其他会话", values.length)) continue
    if (!project?.sections.length) {
      rows(values)
      continue
    }
    const allowed = new Set(project.sections.map((s) => s.id))
    for (const section of [...project.sections, { id: "", name: "未分组" }]) {
      const group = values.filter((item) => {
        const chosen = project.assignments[item.id]
        return (chosen && allowed.has(chosen) ? chosen : "") === section.id
      })
      if (group.length && heading(JSON.stringify(["s", id, section.id]), section.name, group.length, true)) rows(group)
    }
  }
  return entries
}
const actionNames = { pin: "置顶", unpin: "取消置顶", delete: "删除" }
const equal = (first: BatchItem | null, second: BatchItem | null) =>
  !!first && !!second && JSON.stringify(first) === JSON.stringify(second)
export function SessionList(props: { chat: Conversation; close: () => void; query: string }) {
  const c = props.chat as Conversation & { owner?: () => boolean; refreshCurrent?: () => void }
  const mode = signal<Tab>("recent"),
    groups = signal<Group[]>([]),
    folds = signal(new Set<string>()),
    open = signal(false),
    expanded = signal(true)
  const selection = signal<Selection | null>(null),
    review = signal<BatchKind | null>(null),
    progress = signal(""),
    result = signal(""),
    loading = signal(false),
    failed = signal(false)
  const owner = () => c.owner?.() === true && !!c.base()
  const query = () => props.query.trim().toLowerCase()
  const projectAvailable = computed(() => owner() && c.list().some((s: Listed) => !!s.project_id))
  const tabs = computed<Tab[]>(() =>
    projectAvailable()
      ? c.list().some((item) => item.pinned) || mode() === "pin"
        ? ["recent", "pin", "project"]
        : ["recent", "project"]
      : ["recent", "pin"],
  )
  const tab = () => (mode() === "project" && !projectAvailable() ? "recent" : mode())
  const tabName = (v: Tab) => (v === "project" ? "项目" : v === "pin" ? tr("pin_173f88d2") : tr("recent_997a5e6e"))
  const items = computed(() => {
    const search = query()
    const lookup = new Map(groups().map((g) => [g.id, g.name]))
    return c
      .list()
      .filter(
        (s: Listed) =>
          (tab() !== "pin" || s.pinned) &&
          [s.title || "未命名会话", s.category, s.project_id && lookup.get(s.project_id)]
            .join(" ")
            .toLowerCase()
            .includes(search),
      ) as Listed[]
  })
  const section = () => {
    if (
      tab() === "recent" &&
      items().length &&
      items().every(
        (s) => new Date(s.last_activity_at || s.updated_at || "").toDateString() === new Date().toDateString(),
      )
    )
      return "今天"
    return tabName(tab()) + "会话"
  }
  const entries = computed<Entry[]>(() =>
    tab() === "project" ? grouped(items(), groups(), folds(), query()) : items().map((item) => ({ type: "row", item })),
  )
  const busy = () => c.busy() || c.connecting() || !!c.peerLocked?.()
  let alive = true,
    request = 0
  cleanup(() => {
    alive = false
    request++
  })
  async function refresh() {
    const base = c.base(),
      version = ++request
    const active = () => alive && version === request && base === c.base() && owner()
    if (!active()) return
    failed.set(false)
    loading.set(true)
    try {
      const data = await readGroups(base, active)
      if (active()) groups.set(data)
    } catch {
      if (active()) failed.set(true)
    } finally {
      if (active()) loading.set(false)
    }
  }
  effect(() => {
    c.base()
    selection.set(null)
    review.set(null)
    result.set("")
    open.set(false)
    folds.set(new Set())
    groups.set([])
    loading.set(false)
    failed.set(false)
    request++
  })
  effect(() => {
    if (!owner()) {
      groups.set([])
      loading.set(false)
      request++
    }
  })
  effect(() => {
    if (tab() !== "project") return
    c.list()
    untracked(() => void refresh())
  })
  function fold(id: string) {
    const closed = new Set(folds())
    if (closed.has(id)) closed.delete(id)
    else closed.add(id)
    folds.set(closed)
  }
  const protectedItem = (item: Listed) =>
    !member(c.base(), item) || c.list().filter((s) => s.id === item.id).length !== 1
  const picked = (item: Listed) => selection()?.targets.some((t) => equal(member(c.base(), item), t)) ?? false
  function toggle(item: Listed) {
    const current = selection(),
      entry = member(c.base(), item)
    if (!entry || !current || current.base !== c.base() || busy() || review() || protectedItem(item)) return
    const targets = current.targets.filter((t) => t.session !== item.id)
    selection.set({ ...current, targets: picked(item) ? targets : [...targets, entry] })
  }
  const count = () => selection()?.targets.length ?? 0
  function cancel() {
    if (progress()) return
    selection.set(null)
    open.set(false)
    review.set(null)
  }
  const reviewText = () => {
    const visible = selection()?.targets ?? []
    const names = visible.map((t) => (t.title || "未命名会话") + " · " + t.session).join("\n")
    return (
      (review() === "delete"
        ? "将永久删除选中的会话及其记录。运行中、等待用户或已变更的会话将跳过。此操作无法撤销。"
        : "将依次核对并更新所选会话的置顶状态。") +
      "\n\n" +
      names
    )
  }
  async function confirm() {
    const current = selection(),
      action = review()
    if (!action || !current?.targets.length || current.base !== c.base() || busy()) return
    c.busy.set(true)
    let saved = 0,
      changed = 0
    const errors: { item: BatchItem; reason: string }[] = []
    const active = () => alive && c.base() === current.base && selection() === current
    try {
      for (const item of current.targets) {
        if (!active()) break
        progress.set(saved + errors.length + 1 + " / " + current.targets.length)
        const same = () => {
          const list = c.list().filter((s) => s.id === item.session)
          return active() && list.length === 1 && equal(member(c.base(), list[0]), item)
        }
        const status = await mutateOne(item, action, same)
        if (!active()) break
        if (status === "saved") {
          saved++
          if (action === "delete") c.forgetSession(item.session)
        } else {
          if (status === "changed") changed++
          errors.push({ item, reason: status === "changed" ? "已跳过" : "未确认" })
        }
      }
      if (active()) {
        const message =
          "已确认 " +
          saved +
          " 项" +
          (errors.length ? "，跳过 " + changed + " 项，未确认 " + (errors.length - changed) + " 项" : "")
        result.set(message)
        review.set(null)
        selection.set(null)
        if (errors.length)
          c.notice.set(
            message +
              "。请重新核对 " +
              errors
                .slice(0, 4)
                .map(({ item, reason }) => (item.title || item.session) + "（" + reason + "）")
                .join("、") +
              (errors.length > 4 ? " 等会话。" : "。"),
          )
      }
    } finally {
      c.busy.set(false)
      progress.set("")
      if (c.base() === current.base) {
        if (c.selected() && c.refreshCurrent) c.refreshCurrent()
        else void c.refreshList()
      }
    }
  }
  return (
    <View class="min-h-0 flex-1">
      <View class="mt-2 h-9 flex-row items-center gap-1 px-3">
        <If
          when={!selection()}
          else={
            <>
              <Menu
                id="batch"
                width={170}
                open={open()}
                setOpen={open.set}
                choose={(id) => review.set(id as BatchKind)}
                trigger={
                  <View
                    role="button"
                    accessible
                    focusable
                    testID="batch-actions"
                    disabled={!count() || busy()}
                    accessibilityLabel="批量操作"
                    class="h-8 min-w-0 flex-1 flex-row items-center justify-center gap-2 rounded-lg bg-accent disabled:opacity-50"
                  >
                    <Text class="text-sm text-foreground">{"批量操作 · " + count()}</Text>
                    <Icon name="down" size={12} />
                  </View>
                }
                options={[
                  { id: "pin", label: "置顶" },
                  { id: "unpin", label: "取消置顶" },
                  { id: "delete", label: "删除", danger: true },
                ]}
              />
              <IconButton id="batch-cancel" label="取消多选" icon="close" disabled={busy()} onPress={cancel} />
            </>
          }
        >
          <View class="h-full flex-1 flex-row rounded-xl bg-secondary p-[3px]">
            <Each of={tabs()} key={(v) => v}>
              {(v) => (
                <View
                  role="button"
                  testID={"sessions-" + v()}
                  focusable
                  accessible
                  accessibilityLabel={tabName(v())}
                  onPress={() => mode.set(v())}
                  accessibilityState={{ selected: v() === tab() }}
                  class={
                    v() === tab()
                      ? "flex-1 flex-row items-center justify-center gap-1 rounded-[10px] bg-background shadow-sm"
                      : "flex-1 flex-row items-center justify-center gap-1"
                  }
                >
                  <Icon name={v() === "pin" ? "pin" : v() === "project" ? "folder" : "calendar"} size={14} />
                  <Text class="text-xs text-foreground">{tabName(v())}</Text>
                </View>
              )}
            </Each>
          </View>
          <If
            when={c.list().some((item) => !!member(c.base(), item))}
            else={
              <IconButton
                id="toggle-list"
                label="展开或收起会话"
                icon="list"
                onPress={() => expanded.set(!expanded())}
              />
            }
          >
            <IconButton
              id="select-sessions"
              label="多选会话"
              icon="list"
              disabled={busy()}
              onPress={() => {
                expanded.set(true)
                result.set("")
                selection.set({ base: c.base(), targets: [] })
              }}
            />
          </If>
        </If>
      </View>
      <Scroll class="mt-2 min-h-0 flex-1 px-2">
        <View class="h-7 flex-row items-center gap-1 px-2">
          <View
            class="h-full min-w-0 flex-1 flex-row items-center"
            accessible
            role="button"
            accessibilityLabel="展开或收起会话列表"
            focusable
            onPress={() => expanded.set(!expanded())}
          >
            <Icon name={expanded() ? "down" : "next"} size={12} />
            <Text class="text-xs text-muted-foreground">{section()}</Text>
          </View>
        </View>
        <If when={!!result()}>
          <Text class="p-2 text-xs text-muted-foreground">{result()}</Text>
        </If>
        <If when={expanded()}>
          <If when={tab() === "project" && failed()}>
            <View class="flex-row items-center gap-2 px-2">
              <Text class="text-xs text-muted-foreground">未确认项目分组</Text>
              <IconButton id="groups-retry" icon="refresh" label="重新读取分组" onPress={() => void refresh()} />
            </View>
          </If>
          <If when={tab() === "project" && loading() && !groups().length}>
            <Text class="p-2 text-xs text-muted-foreground">正在读取分组…</Text>
          </If>
          <Each of={entries()} key={(e) => JSON.stringify([c.base(), e.type, e.type === "row" ? e.item.id : e.id])}>
            {(entry) => {
              const heading = () => {
                const e = entry()
                return e.type === "heading" ? e : null
              }
              const row = () => {
                const e = entry()
                return e.type === "row" ? e.item : null
              }
              return (
                <If
                  when={!!row()}
                  else={
                    <View
                      class={
                        heading()?.nested
                          ? "ml-3 h-7 flex-row items-center gap-1 px-2 hover:bg-accent"
                          : "mt-1 h-8 flex-row items-center gap-1 px-2 hover:bg-accent"
                      }
                      role="button"
                      focusable
                      accessible
                      accessibilityLabel={heading()?.title}
                      disabled={!!query()}
                      onPress={() => fold(heading()!.id)}
                    >
                      <Icon name={!query() && folds().has(heading()!.id) ? "next" : "down"} size={12} />
                      <Text class="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground">
                        {heading()?.title}
                      </Text>
                      <Text class="text-xs text-muted-foreground">{heading()?.count}</Text>
                    </View>
                  }
                >
                  <If when={!!selection()} else={<SessionRow chat={c} session={row()!} close={props.close} />}>
                    <View
                      class={
                        picked(row()!)
                          ? "h-9 flex-row items-center gap-2 rounded-[10px] bg-accent px-2"
                          : "h-9 flex-row items-center gap-2 rounded-[10px] px-2 hover:bg-accent disabled:opacity-50"
                      }
                      testID={"select-session-" + row()!.id}
                      role="button"
                      accessible
                      focusable
                      accessibilityLabel={row()!.title || "未命名会话"}
                      accessibilityState={{ selected: picked(row()!) }}
                      disabled={busy() || protectedItem(row()!)}
                      onPress={() => toggle(row()!)}
                    >
                      <View class="size-4 items-center justify-center rounded border border-border">
                        <If when={picked(row()!)}>
                          <Icon name="check" size={14} />
                        </If>
                      </View>
                      <Text class="min-w-0 flex-1 truncate text-sm text-foreground">
                        {row()!.title || "未命名会话"}
                      </Text>
                    </View>
                  </If>
                </If>
              )
            }}
          </Each>
          <If when={!!query() && !items().length}>
            <Text class="p-2 text-sm text-muted-foreground">没有匹配的会话</Text>
          </If>
          <If when={c.list().length < c.total()}>
            <View
              class="h-9 items-center justify-center"
              testID="sessions-more"
              accessible
              disabled={busy()}
              role="button"
              focusable
              onPress={() => void c.refreshList(true)}
            >
              <Text class="text-sm text-muted-foreground">{tr("supervisor_sessions_more")}</Text>
            </View>
          </If>
        </If>
      </Scroll>
      <If when={!!review()}>
        <Modal
          danger={review() === "delete"}
          title={actionNames[review()!] + " " + count() + " 个会话"}
          description={reviewText()}
          action={progress() || "确认" + actionNames[review()!]}
          disabled={busy()}
          cancel={() => {
            if (!progress()) review.set(null)
          }}
          confirm={() => void confirm()}
        />
      </If>
    </View>
  )
}
