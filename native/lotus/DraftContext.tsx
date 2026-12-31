import { Floating, hint, Icon, IconButton, Modal, TextField } from "../lotus-kit"
import { Text, Scroll, View, cleanup, signal } from "nsh"
import type { Conversation } from "./conversation"
import { catalogText, loadCatalog, original, type Entry } from "./CatalogService"
import { checkOwner } from "./settingsCatalog"
import { callableSkills, sameCallable, verifyCallable, type SkillDefinition } from "./SkillCatalog"
import { draftTarget } from "./SkillManager"

type Source = "skills" | "prompts"

export function DraftOptions(p: { chat: Conversation; close: () => void }) {
  const c = p.chat,
    origin = c.base(),
    target = draftTarget(c),
    tab = signal<Source>("skills"),
    query = signal(""),
    loading = signal(false),
    applying = signal(false),
    failed = signal(""),
    removed = signal(false)
  const result = signal<Entry[]>([]),
    selected = signal([...c.skillIds()]),
    prompt = signal(c.prompt())
  let available = new Map<string, SkillDefinition>()
  let seq = 0,
    alive = true
  cleanup(() => {
    alive = false
    seq++
  })
  const current = () => alive && target.same()
  const locked = () => !current() || applying()
  async function read(next: Source) {
    if (applying()) return
    const request = ++seq
    tab.set(next)
    query.set("")
    result.set([])
    loading.set(true)
    failed.set("")
    try {
      if (!current() || !(await checkOwner(origin)) || !current()) throw Error()
      const live = next === "skills" ? await callableSkills(origin) : undefined
      const rows: Entry[] = live
        ? live.map((skill) => ({
            id: skill.id, title: catalogText(skill.name), summary: "", category: "", details: [catalogText(skill.description)],
          }))
        : (await loadCatalog(origin, "prompts")).rows.filter((r) => !!original(r).content)
      if (request !== seq || !current()) return
      if (live) {
        // Only the first read can hydrate an ID without a previous definition.
        const fresh = new Map(live.map((item) => [item.id, item]))
        const kept = selected().filter((id) => {
          const item = fresh.get(id), previous = available.get(id)
          return item && (!previous || sameCallable(item, previous))
        })
        available = fresh
        if (kept.length !== selected().length) {
          removed.set(true)
          selected.set(kept)
        }
      }
      result.set(rows)
    } catch {
      if (alive && seq === request) failed.set("读取失败，重新选择上方标签以重试。")
    } finally {
      if (alive && seq === request) loading.set(false)
    }
  }
  const list = () => result().filter((e) => (e.title + " " + e.id).toLowerCase().includes(query().trim().toLowerCase()))
  const picked = (row: Entry) => (tab() === "skills" ? selected().includes(row.id) : prompt() === original(row).content)
  const toggle = (row: Entry) => {
    if (locked() || loading() || !result().includes(row)) return
    if (tab() === "prompts") prompt.set(picked(row) ? "" : String(original(row).content))
    else if (picked(row)) selected.set(selected().filter((id) => id !== row.id))
    else if (available.has(row.id)) selected.set([...selected(), row.id])
  }
  async function confirm() {
    if (locked() || loading() || failed()) return
    applying.set(true)
    try {
      const chosen = selected().map((id) => {
        const item = available.get(id)
        if (!item) throw Error()
        return item
      })
      await verifyCallable(origin, chosen, current)
      if (!current()) return
      c.skillIds.set(selected())
      c.prompt.set(prompt())
      p.close()
    } catch {
      if (alive) {
        failed.set("应用前核对失败，请点“技能”重新读取。")
        result.set([])
      }
    } finally {
      if (alive) applying.set(false)
    }
  }
  void read("skills")
  return (
    <Modal
      title="本次消息的上下文"
      action="应用到草稿"
      cancel={p.close}
      disabled={locked() || loading() || !!failed()}
      confirm={() => void confirm()}
    >
      <View class="flex-row gap-1 rounded-xl bg-muted p-1">
        <Each of={["skills", "prompts"] as const} key={(v) => v}>
          {(v) => (
            <View
              role="button"
              accessible
              focusable
              testID={"context-" + v()}
              accessibilityState={{ selected: v() === tab() }}
              class={
                v() === tab()
                  ? "h-8 flex-1 items-center justify-center rounded-lg bg-background shadow-sm"
                  : "h-8 flex-1 items-center justify-center"
              }
              onPress={() => void read(v())}
            >
              <Text class="text-sm font-medium text-foreground">
                {v() === "skills" ? "技能  " + selected().length : "提示词  " + (prompt() ? "1" : "0")}
              </Text>
            </View>
          )}
        </Each>
      </View>
      <TextField
        testID="context-filter"
        value={query()}
        onChange={(e) => query.set(e.value)}
        placeholder={tab() === "skills" ? "搜索已启用的技能" : "搜索提示词预设"}
        variant="compact"
      />
      <Scroll class="h-[242px] shrink">
        <If when={!list().length}>
          <Text class="p-3 text-sm text-muted-foreground">
            {loading() ? "正在读取…" : failed() || "没有匹配的条目"}
          </Text>
        </If>
        <Each of={list()} key={(r) => tab() + "/" + r.id}>
          {(r) => (
            <View
              role="button"
              accessible
              focusable
              accessibilityLabel={r().title + " · " + catalogText(r().id)}
              accessibilityState={{ selected: picked(r()) }}
              testID={"pick-" + tab() + "-" + r().id}
              onPress={() => toggle(r())}
              class="flex-row items-center gap-3 rounded-lg p-2 hover:bg-accent focus:bg-accent"
            >
              <Icon name={picked(r()) ? "check" : tab() === "skills" ? "book" : "page"} />
              <View class="min-w-0 flex-1 gap-1">
                <Text class="truncate text-sm font-medium text-foreground">{r().title}</Text>
                <Text class="text-xs text-muted-foreground">{catalogText(r().id)}</Text>
                <Text class="truncate text-xs text-muted-foreground">
                  {tab() === "skills" ? r().details[0] : r().summary}
                </Text>
              </View>
            </View>
          )}
        </Each>
      </Scroll>
      <If when={removed()}>
        <Text class="text-xs text-foreground">部分技能已变更或不可用，已取消勾选。请核对后再应用。</Text>
      </If>
      <Text class="text-xs text-muted-foreground">技能可多选，提示词会作为系统提示词随本次消息发送。</Text>
    </Modal>
  )
}
export function ContextChips(p: { chat: Conversation }) {
  const c = p.chat
  const disabled = () => c.busy() || c.connecting()
  return (
    <If when={!!c.prompt() || c.skillIds().length > 0}>
      <Scroll horizontal class="h-9">
        <View class="flex-row items-center gap-1.5 px-1">
          <If when={!!c.prompt()}>
            <View class="h-8 flex-row items-center rounded-lg bg-muted pl-2">
              <Text class="text-xs text-foreground">自定义提示词</Text>
              <IconButton
                id="remove-prompt"
                icon="close"
                label="移除提示词"
                disabled={disabled()}
                onPress={() => c.prompt.set("")}
              />
            </View>
          </If>
          <Each of={c.skillIds()} key={(id) => id}>
            {(id) => (
              <View class="h-8 flex-row items-center rounded-lg bg-muted pl-2">
                <Text class="max-w-[190px] truncate text-xs text-foreground">{id()}</Text>
                <IconButton
                  id={"remove-skill-" + id()}
                  icon="close"
                  label="移除技能"
                  disabled={disabled()}
                  onPress={() => c.skillIds.set(c.skillIds().filter((v) => v !== id()))}
                />
              </View>
            )}
          </Each>
        </View>
      </Scroll>
    </If>
  )
}

export function EnvironmentMenu(p: { chat: Conversation }) {
  const c = p.chat,
    open = signal(false)
  const actions = () => [
    ...(c.selected()
      ? [
          { key: "review", title: "文件变更", icon: "page" as const, run: () => c.inspect("review") },
          { key: "files", title: "工作区文件", icon: "folder" as const, run: () => c.inspect("files") },
        ]
      : []),
    { key: "project", title: "项目与工作目录", icon: "branch" as const, run: () => c.openProjects("folders") },
    ...(c.owner() && !c.photoReview?.()
      ? [{ key: "context", title: "技能与提示词", icon: "book" as const, run: () => c.contextOpen.set(true) }]
      : []),
    { key: "settings", title: "系统设置", icon: "settings" as const, run: () => c.openPanel("settings") },
  ]
  return (
    <Floating
      open={open()}
      onOpenChange={open.set}
      width={302}
      align="end"
      padding={10}
      trigger={
        <View
          testID="environment"
          accessible
          focusable
          role="button"
          accessibilityLabel="打开环境"
          tooltip={hint("打开环境", open(), "bottom")}
          class="size-8 items-center justify-center rounded-lg hover:bg-accent"
        >
          <Icon name="tune" />
        </View>
      }
    >
      <View class="gap-1">
        <Text class="px-2 py-1 text-sm font-semibold text-foreground">环境</Text>
        <Text class="truncate px-2 text-xs text-muted-foreground">
          {c.info()?.workspace || c.workspacePath() || c.base()}
        </Text>
        <Each of={actions()} key={(a) => a.key}>
          {(a) => (
            <View
              role="button"
              accessible
              focusable
              testID={"environment-" + a().key}
              accessibilityLabel={a().title}
              class="h-10 flex-row items-center gap-3 rounded-lg px-2 hover:bg-accent focus:bg-accent"
              onPress={() => {
                open.set(false)
                a().run()
              }}
            >
              <Icon name={a().icon} />
              <Text class="flex-1 text-sm text-foreground">{a().title}</Text>
              <Icon name="next" size={14} />
            </View>
          )}
        </Each>
      </View>
    </Floating>
  )
}
