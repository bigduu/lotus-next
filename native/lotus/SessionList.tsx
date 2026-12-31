import { shell } from "./locales/shell"
import { Icon, IconButton, Menu, Modal } from "../lotus-kit"
import { cleanup, computed, effect, Scroll, signal, Text, untracked, View } from "nsh"
import { text as tr, localize as l } from "./preferences"
import type { Conversation } from "./conversation"
import { createSessionActivity, ActivityFilters } from "./SessionActivity"
import { scheduleGroups, type ScheduleGroup } from "./SessionInbox"
import { profileVisit } from "./ProfileIdentity"
import { SessionRow } from "./SessionMenu"
import {
  historyOwner,
  member,
  mutateOne,
  readGroups,
  sameTarget,
  type BatchItem,
  type Group,
  type Listed,
  type BatchKind,
} from "./SessionBatch"
type Tab = "recent" | "pin" | "project"
type Entry =
  { type: "row"; item: Listed; group?: ScheduleGroup } | { type: "heading"; id: string; title: string; count: number; nested: boolean }
type Selection = { base: string; targets: BatchItem[]; sameOwner(): boolean }

const untitled = () => shell("untitled")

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
    if (
      !heading(
        JSON.stringify(["p", id]),
        project?.name ||
          l("其他会话", "Other sessions", "其他工作階段", "その他のセッション", "Autres sessions", "अन्य सत्र"),
        values.length,
      )
    )
      continue
    if (!project?.sections.length) {
      rows(values)
      continue
    }
    const allowed = new Set(project.sections.map((s) => s.id))
    for (const section of [
      ...project.sections,
      { id: "", name: l("未分组", "Ungrouped", "未分組", "未分類", "Sans groupe", "बिना समूह") },
    ]) {
      const group = values.filter((item) => {
        const chosen = project.assignments[item.id]
        return (chosen && allowed.has(chosen) ? chosen : "") === section.id
      })
      if (group.length && heading(JSON.stringify(["s", id, section.id]), section.name, group.length, true)) rows(group)
    }
  }
  return entries
}
const actionName = (kind: BatchKind) =>
  tr(kind === "pin" ? "pin_173f88d2" : kind === "unpin" ? "unpin_c92179b7" : "delete_2f9daa82")
function batchTitle(kind: BatchKind, count: number) {
  const action = actionName(kind)
  return l(
    `${action} ${count} 个会话`,
    `${action} ${count} ${count === 1 ? "session" : "sessions"}`,
    `${action} ${count} 個工作階段`,
    `${count} 件のセッションを${action}`,
    `${action} ${count} ${count === 1 ? "session" : "sessions"}`,
    `${count} सत्र ${action}`,
  )
}
function confirmAction(kind: BatchKind) {
  const action = actionName(kind)
  return l(
    "确认" + action,
    "Confirm " + action.toLowerCase(),
    "確認" + action,
    action + "を確認",
    "Confirmer",
    "पुष्टि करें",
  )
}
function batchSummary(saved: number, skipped: number, failed: number) {
  const total = l(
    "已确认 " + saved + " 项",
    "Confirmed " + saved,
    "已確認 " + saved + " 項",
    saved + " 件を確認",
    "Confirmés " + saved,
    "पुष्टि हुई " + saved,
  )
  return !skipped && !failed
    ? total
    : total +
        l(
          "，跳过 " + skipped + " 项，未确认 " + failed + " 项",
          ", skipped " + skipped + ", unconfirmed " + failed,
          "，略過 " + skipped + " 項，未確認 " + failed + " 項",
          "、スキップ " + skipped + " 件、未確認 " + failed + " 件",
          ", ignorés " + skipped + ", non confirmés " + failed,
          ", छोड़े गए " + skipped + ", अपुष्ट " + failed,
        )
}
export function SessionList(props: { chat: Conversation; close: () => void; query: string }) {
  const c = props.chat as Conversation & { owner?: () => boolean; refreshCurrent?: () => void }
  const activity = createSessionActivity(c)
  const mode = signal<Tab>("recent"),
    groups = signal<Group[]>([]),
    folds = signal(new Set<string>()),
    open = signal(false),
    expanded = signal(true)
  const selection = signal<Selection | null>(null),
    review = signal<BatchKind | null>(null),
    progress = signal(""),
    result = signal<readonly [number, number, number] | null>(null),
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
  const tabName = (v: Tab) =>
    v === "project" ? tr("project_79f326be") : v === "pin" ? tr("pin_173f88d2") : tr("recent_997a5e6e")
  const items = computed(() => {
    const search = query()
    const lookup = new Map(groups().map((g) => [g.id, g.name]))
    return c
      .list()
      .filter(
        (s: Listed) =>
          s.id !== "bamboo-default-supervisor" &&
          (tab() !== "pin" || s.pinned) &&
          (!!search || !!selection() || !activity.selected() || activity.status(s) === activity.selected()) &&
          [s.id, s.title || untitled(), s.category, s.project_id && lookup.get(s.project_id)]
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
      return tr("today_d5f5a7a0")
    return tab() === "pin"
      ? l(
          "置顶会话",
          "Pinned sessions",
          "已釘選的工作階段",
          "固定したセッション",
          "Sessions épinglées",
          "पिन किए गए सत्र",
        )
      : tab() === "project"
        ? l(
            "项目会话",
            "Project sessions",
            "專案工作階段",
            "プロジェクトのセッション",
            "Sessions du projet",
            "प्रोजेक्ट सत्र",
          )
        : l("最近会话", "Recent sessions", "最近的工作階段", "最近のセッション", "Sessions récentes", "हाल के सत्र")
  }
  const histories = signal(new Set<string>()), held = signal("")
  function hold(id: string) {
    held.set(id)
    return () => held.update(current => current === id ? "" : current)
  }
  // A new occurrence can become the head while an older row still owns a dialog or editor.
  const showing = (group?: ScheduleGroup) =>
    !!group && (histories().has(group.id) || group.members.some(member => member.id === held()))
  const entries = computed<Entry[]>(() => {
    const all: Entry[] = tab() === "project" ? grouped(items(), groups(), folds(), query())
      : items().map((item) => ({ type: "row", item }))
    if (query() || selection() || activity.selected() || tab() === "pin") return all
    const output: Entry[] = []
    // Keep manually assigned project sections intact. Never move a row to another heading.
    let section: Listed[] = []
    const flush = () => {
      const { heads, children } = scheduleGroups(section, c.selected(), s => activity.status(s) === "unread")
      for (const item of section) {
        if (children.has(item.id)) continue
        const group = heads.get(item.id)
        output.push({ type: "row", item, group })
        if (group && showing(group))
          for (const member of group.members) output.push({ type: "row", item: member })
      }
      section = []
    }
    for (const e of all) {
      if (e.type === "row") section.push(e.item)
      else {
        flush()
        output.push(e)
      }
    }
    flush()
    return output
  })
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
    profileVisit(c.base())
    histories.set(new Set())
    selection.set(null)
    review.set(null)
    result.set(null)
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
  function showHistory(id: string) {
    const next = new Set(histories())
    if (next.has(id)) next.delete(id)
    else next.add(id)
    histories.set(next)
  }
  // Selection and the final preflight must agree if a receipt became uncertain.
  const candidate = (item: Listed) => c.sidebarChecks?.has(item.id)
    ? null : member(c.base(), item, c.historyLifetimes?.(item.id))
  const protectedItem = (item: Listed) =>
    !candidate(item) || c.list().filter((s) => s.id === item.id).length !== 1
  const picked = (item: Listed) => selection()?.targets.some((t) => sameTarget(candidate(item), t)) ?? false
  function toggle(item: Listed) {
    const current = selection(),
      entry = candidate(item)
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
    const names = visible.map((t) => (t.title || untitled()) + " · " + t.session).join("\n")
    return (review() === "delete" ? shell("batchDelete") : shell("batchPin")) + "\n\n" + names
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
          return active() && current.sameOwner() && !c.connecting() && !c.peerLocked?.() &&
            !(action === "delete" && c.hasDetachedDraft?.(item.session)) &&
            list.length === 1 && sameTarget(candidate(list[0]), item)
        }
        const status = await mutateOne(item, action, same)
        if (!active()) break
        if (typeof status === "object" && same()) {
          saved++
          c.forgetSession(item.session, status.deleted)
        } else if (status === "saved") {
          saved++
        } else {
          if (status === "changed") changed++
          errors.push({
            item,
            reason: tr(status === "changed" ? "workflow_run_status_skipped" : "unconfirmed_c098e854"),
          })
        }
      }
      if (active()) {
        const message = batchSummary(saved, changed, errors.length - changed)
        result.set([saved, changed, errors.length - changed])
        review.set(null)
        selection.set(null)
        if (errors.length)
          c.notice.set(
            message +
              l(
                "。请重新核对 ",
                ". Check again ",
                "。請重新核對 ",
                "。再確認してください ",
                ". À vérifier ",
                "। फिर जाँचें ",
              ) +
              errors
                .slice(0, 4)
                .map(
                  ({ item, reason }) =>
                    (item.title || item.session) + l("（", " (", "（", "（") + reason + l("）", ")", "）", "）"),
                )
                .join(l("、", ", ", "、", "、")) +
              (errors.length > 4
                ? l(" 等会话。", " and others.", " 等工作階段。", " など。", " et autres.", " और अन्य।")
                : l("。", ".", "。", "。", ".", "।")),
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
                    accessibilityLabel={shell("batch")}
                    class="h-8 min-w-0 flex-1 flex-row items-center justify-center gap-2 rounded-lg bg-accent disabled:opacity-50"
                  >
                    <Text class="text-sm text-foreground">{shell("batch") + " · " + count()}</Text>
                    <Icon name="down" size={12} />
                  </View>
                }
                options={[
                  { id: "pin", label: actionName("pin") },
                  { id: "unpin", label: actionName("unpin") },
                  { id: "delete", label: actionName("delete"), danger: true },
                ]}
              />
              <IconButton
                id="batch-cancel"
                label={tr("session_delete_cancel_selection")}
                icon="close"
                disabled={busy()}
                onPress={cancel}
              />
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
                  onPress={() => {
                    activity.filter.set(null)
                    mode.set(v())
                  }}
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
            when={c.list().some((item) => !!candidate(item))}
            else={
              <IconButton
                id="toggle-list"
                label={l(
                  "展开或收起会话",
                  "Toggle sessions",
                  "展開或收合工作階段",
                  "セッションを開閉",
                  "Afficher ou masquer les sessions",
                  "सत्र दिखाएँ या छिपाएँ",
                )}
                icon="list"
                onPress={() => expanded.set(!expanded())}
              />
            }
          >
            <IconButton
              id="select-sessions"
              label={l(
                "多选会话",
                "Select sessions",
                "選取多個工作階段",
                "セッションを複数選択",
                "Sélectionner des sessions",
                "सत्र चुनें",
              )}
              icon="list"
              disabled={busy()}
              onPress={() => {
                expanded.set(true)
                result.set(null)
                selection.set({ base: c.base(), targets: [], sameOwner: historyOwner(c.base()) })
              }}
            />
          </If>
        </If>
      </View>
      <If when={!query() && !selection()}>
        <ActivityFilters
          model={activity}
          reset={() => {
            mode.set("recent")
            expanded.set(true)
          }}
        />
      </If>
      <Scroll class="mt-2 min-h-0 flex-1 px-2">
        <View class="h-7 flex-row items-center gap-1 px-2">
          <View
            class="h-full min-w-0 flex-1 flex-row items-center"
            accessible
            role="button"
            accessibilityLabel={l(
              "展开或收起会话列表",
              "Toggle session list",
              "展開或收合工作階段清單",
              "セッション一覧を開閉",
              "Afficher ou masquer les sessions",
              "सत्र सूची दिखाएँ या छिपाएँ",
            )}
            focusable
            onPress={() => expanded.set(!expanded())}
          >
            <Icon name={expanded() ? "down" : "next"} size={12} />
            <Text class="text-xs text-muted-foreground">{section()}</Text>
          </View>
        </View>
        <If when={!!result()}>
          <Text class="p-2 text-xs text-muted-foreground">{result() && batchSummary(...result()!)}</Text>
        </If>
        <If when={expanded()}>
          <If when={tab() === "project" && failed()}>
            <View class="flex-row items-center gap-2 px-2">
              <Text class="text-xs text-muted-foreground">
                {l(
                  "未确认项目分组",
                  "Project groups unavailable",
                  "無法確認專案群組",
                  "グループ情報を確認できません",
                  "Groupes indisponibles",
                  "प्रोजेक्ट समूह उपलब्ध नहीं हैं",
                )}
              </Text>
              <IconButton
                id="groups-retry"
                icon="refresh"
                label={l(
                  "重新读取分组",
                  "Reload groups",
                  "重新載入群組",
                  "グループを再読み込み",
                  "Recharger les groupes",
                  "समूह फिर से लोड करें",
                )}
                onPress={() => void refresh()}
              />
            </View>
          </If>
          <If when={tab() === "project" && loading() && !groups().length}>
            <Text class="p-2 text-xs text-muted-foreground">
              {l(
                "正在读取分组…",
                "Loading groups…",
                "正在載入群組…",
                "グループを読み込み中…",
                "Chargement des groupes…",
                "समूह लोड हो रहे हैं…",
              )}
            </Text>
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
              const group = () => {
                const e = entry()
                return e.type === "row" ? e.group : undefined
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
                  <If when={!!selection()} else={
                    <SessionRow chat={c} session={row()!} close={props.close}
                      hold={hold} groupSize={(group()?.members.length ?? 0) + 1} expanded={showing(group())}
                      toggleHistory={() => { if (group()) showHistory(group()!.id) }} />
                  }>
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
                      accessibilityLabel={row()!.title || untitled()}
                      accessibilityState={{ selected: picked(row()!) }}
                      disabled={busy() || protectedItem(row()!)}
                      onPress={() => toggle(row()!)}
                    >
                      <View class="size-4 items-center justify-center rounded border border-border">
                        <If when={picked(row()!)}>
                          <Icon name="check" size={14} />
                        </If>
                      </View>
                      <Text class="min-w-0 flex-1 truncate text-sm text-foreground">{row()!.title || untitled()}</Text>
                    </View>
                  </If>
                </If>
              )
            }}
          </Each>
          <If when={!!query() && !items().length}>
            <Text class="p-2 text-sm text-muted-foreground">
              {l(
                "没有匹配的会话",
                "No matching sessions",
                "找不到符合的工作階段",
                "一致するセッションはありません",
                "Aucune session correspondante",
                "कोई मेल खाता सत्र नहीं मिला",
              )}
            </Text>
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
          title={batchTitle(review()!, count())}
          description={reviewText()}
          action={progress() || confirmAction(review()!)}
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
