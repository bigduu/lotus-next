import { Button, Card, Modal, SelectField, TextField } from "../lotus-kit"
import { cleanup, signal, View, Text, windowSize } from "nsh"
import {
  JianduMemoryApiError,
  sameJianduProjectContext,
  normalizeCreateProjectMemoryInput,
  createLookupQuery,
  type JianduMemoryDetail,
  type JianduMemoryListItem,
  type JianduMemoryPage,
  type JianduProjectContext,
  type JianduMemoryGranularity,
  type JianduMemoryType,
  type JianduMemoryStatus,
} from "../../src/services/memory/jianduContract"
import { CatalogDialog } from "./CatalogDialog"
import { same, type Values, type Action } from "./CatalogActions"
import { ensure, SettingError } from "./ProviderAPI"
import { memoryClient } from "./CatalogMemory"
import { sameAuthorization } from "./Transport"

const labels = { project: "项目", feedback: "反馈", reference: "参考", user: "用户" }
const statuses = { active: "有效", archived: "已归档", contradicted: "有冲突", stale: "已过期", superseded: "已替代" }
const granularity = { day: "天", week: "周", month: "月", quarter: "季度", year: "年" }
const choices = (options: Record<string, string>) => Object.entries(options).map(([value, label]) => ({ value, label }))
const split = (s: string) =>
  s
    .split(/[,，]/)
    .map((v) => v.trim())
    .filter(Boolean)
function parse(v: Values) {
  try {
    return normalizeCreateProjectMemoryInput({
      title: v.title,
      content: v.content,
      type: v.type as JianduMemoryType,
      tags: split(v.tags),
      keywords: split(v.keywords),
      entities: split(v.entities),
      granularity: v.unit === "none" ? undefined : (v.unit as JianduMemoryGranularity),
    })
  } catch {
    throw new SettingError("请填写标题和内容，并检查标签与关键词长度。")
  }
}
const create: Omit<Action, "apply"> = {
  id: "write",
  title: "新建项目记忆",
  action: "确认创建",
  description: "保存前会检查相似记忆。标签、关键词和实体用逗号分隔。",
  fields: [
    { key: "title", label: "标题", hint: "最多 160 个字符" },
    { key: "type", label: "类型", value: "project", options: choices(labels) },
    { key: "content", label: "内容", multiline: true, hint: "最多 4000 个字符" },
    { key: "tags", label: "标签" },
    { key: "keywords", label: "检索关键词" },
    { key: "entities", label: "实体" },
    { key: "unit", label: "时间粒度", value: "none", options: choices({ none: "不指定", ...granularity }) },
  ],
  review: (v) => "将创建「" + parse(v).title + "」，不自动合并相似记忆。",
}
export function ProjectMemories(props: {
  sessionId: string
  base: string
  busy: boolean
  onDirty: (v: boolean) => void
  onWriting: (v: boolean) => void
  onChange: () => void
}) {
  const { base, sessionId } = props
  const account = sameAuthorization(base)
  const context = signal<JianduProjectContext | null>(null),
    page = signal<JianduMemoryPage | null>(null),
    items = signal<JianduMemoryListItem[]>([])
  const opened = signal(false),
    loading = signal(false),
    writing = signal(false),
    notice = signal(""),
    error = signal("")
  const query = signal(""),
    status = signal<JianduMemoryStatus>("active")
  const detail = signal<JianduMemoryDetail | null>(null),
    creating = signal(false),
    archiving = signal(false)
  let alive = true,
    applied = { query: "", status: "active" as JianduMemoryStatus }
  cleanup(() => {
    alive = false
    if (creating()) props.onDirty(false)
    if (writing()) props.onWriting(false)
  })
  const current = () => alive && props.sessionId === sessionId && base === props.base && account()
  const busy = () => props.busy || loading() || writing()
  const api = memoryClient(base, current)
  function forget() {
    close()
    context.set(null)
    detail.set(null)
    page.set(null)
    items.set([])
    query.set("")
    notice.set("")
  }
  function revoked(e: unknown) {
    if (!(e instanceof JianduMemoryApiError) || !["access_denied", "context_unavailable"].includes(e.code)) return false
    forget()
    error.set(reason(e))
    return true
  }
  async function scope() {
    ensure(sessionId && sessionId !== "." && sessionId !== ".." && !/[\\/]/.test(sessionId), "请先选择项目会话。")
    ensure((!creating() && !archiving()) || context(), "请重新打开记忆管理并确认项目。")
    const resolved = await api.resolveProjectContext(sessionId)
    ensure(current())
    if (context() && !sameJianduProjectContext(resolved, context()!)) {
      forget()
      throw new SettingError("会话所属项目已改变，请重新打开记忆管理。")
    }
    return resolved
  }
  const reason = (e: unknown) =>
    e instanceof SettingError
      ? e.message
      : e instanceof JianduMemoryApiError && e.code === "context_unavailable"
        ? "请先选择关联项目的会话。"
        : e instanceof JianduMemoryApiError && e.code === "access_denied"
          ? "没有访问项目记忆的权限。"
          : "无法读取项目记忆，请检查 Jiandu 状态和当前会话。"
  async function search(more = false) {
    if (!current() || busy()) return
    const cursor = more ? page()?.nextCursor : undefined
    if (more && !cursor) return
    if (!more) {
      applied = { query: query().trim(), status: status() }
      items.set([])
      page.set(null)
    }
    loading.set(true)
    error.set("")
    detail.set(null)
    try {
      const next = await scope()
      const result = await api.queryProjectMemories(next, {
        query: applied.query,
        filters: { status: [applied.status] },
        cursor,
      })
      if (!current()) return
      context.set(next)
      page.set(result)
      items.set(Array.from(new Map([...items(), ...result.items].map((r) => [r.id, r])).values()))
    } catch (e) {
      if (current() && !revoked(e)) error.set(reason(e))
    } finally {
      if (current()) loading.set(false)
    }
  }
  async function inspect(item: JianduMemoryListItem) {
    if (busy()) return
    if (detail()?.id === item.id) {
      detail.set(null)
      return
    }
    loading.set(true)
    detail.set(null)
    error.set("")
    try {
      const next = await api.getProjectMemory(await scope(), item.id)
      if (current()) detail.set(next)
    } catch (e) {
      if (current() && !revoked(e)) error.set(reason(e))
    } finally {
      if (current()) loading.set(false)
    }
  }
  async function check(v: Values) {
    try {
      const draft = parse(v),
        ctx = await scope()
      const inventory = await api.queryProjectMemories(ctx, { query: "", limit: 1 })
      const related =
        inventory.matchedCount === 0
          ? inventory
          : await api.queryProjectMemories(ctx, { query: createLookupQuery(draft), limit: 5 })
      return (
        "项目 " +
        ctx.projectId +
        "\n" +
        (related.items.length
          ? "发现相似记忆，请核对是否重复。\n" + related.items.map((m) => m.title + " · " + m.summary).join("\n")
          : "未找到相似记忆。")
      )
    } catch (e) {
      if (current() && !revoked(e) && !context()) error.set(reason(e))
      throw new SettingError(reason(e))
    }
  }
  function close() {
    creating.set(false)
    archiving.set(false)
    props.onDirty(false)
  }
  async function save(values?: Values) {
    if (!current() || busy()) return
    const target = detail()
    if (!values && (!target || target.status === "archived" || !archiving())) return
    let sent = false,
      done = false
    notice.set("")
    error.set("")
    writing.set(true)
    props.onWriting(true)
    try {
      const ctx = await scope()
      if (values) {
        const draft = parse(values)
        sent = true
        await api.createProjectMemory(ctx, draft)
      } else if (target) {
        const verified = await api.getProjectMemory(ctx, target.id)
        ensure(same(verified, target), "内容已变更，请重新查看后再归档。")
        sent = true
        await api.archiveProjectMemory(ctx, target.id)
      }
      done = true
    } catch (e) {
      if (!current() || revoked(e)) return
      // Rechecking the session can fail before create is ever attempted.
      // Keep the original editor only while its project is still bound.
      if (values && !sent && context()) throw new SettingError(reason(e))
      error.set(sent ? "无法确认写入结果，请先刷新核对。" : reason(e))
    } finally {
      if (current()) {
        if (sent || !values || !context()) close()
        writing.set(false)
        props.onWriting(false)
        if (sent) {
          items.set([])
          detail.set(null)
          page.set(null)
        }
      }
    }
    if (done && current()) {
      notice.set(values ? "已创建项目记忆" : "已归档项目记忆")
      props.onChange()
      await search()
    }
  }
  return (
    <Card>
      <View class="flex-row items-center gap-2">
        <Text class="flex-1 text-sm font-semibold text-foreground">当前项目记忆</Text>
        <Button
          compact
          id="memory-open"
          disabled={!sessionId || busy()}
          label={opened() ? "收起" : "管理"}
          onPress={() => {
            opened.set(!opened())
            if (opened()) void search()
            else {
              context.set(null)
              page.set(null)
              items.set([])
              detail.set(null)
            }
          }}
        />
      </View>
      <If when={!sessionId}>
        <Text class="text-sm text-muted-foreground">选择项目会话后可以管理记忆。</Text>
      </If>
      <If when={opened()}>
        <If when={!!context()}>
          <Text class="text-xs text-muted-foreground">
            {context()?.projectId +
              " · " +
              context()?.activeSessionTitle +
              (context()?.authoritySessionId !== sessionId ? " · 根会话 " + context()?.authoritySessionTitle : "")}
          </Text>
        </If>
        <View class={windowSize().width < 870 ? "gap-2" : "flex-row items-center gap-2"}>
          <View class={windowSize().width < 870 ? "" : "flex-1 min-w-0"}>
            <TextField
              testID="memory-query"
              readonly={busy()}
              value={query()}
              placeholder="搜索项目记忆"
              accessibilityLabel="搜索项目记忆"
              onChange={(e) => query.set(e.value)}
            />
          </View>
          <SelectField
            id="memory-status"
            label="记忆状态"
            width={124}
            options={choices(statuses)}
            value={status()}
            disabled={busy()}
            onChange={(v) => status.set(v as JianduMemoryStatus)}
          />
          <View class="flex-row gap-2">
            <Button compact id="memory-search" label="查询" disabled={busy()} onPress={() => void search()} />
            <Button
              compact
              id="memory-create"
              label="新建"
              variant="primary"
              disabled={busy() || !context()}
              onPress={() => creating.set(true)}
            />
          </View>
        </View>
        <If when={!!error()}>
          <Text testID="memory-error" class="text-sm text-destructive">
            {error()}
          </Text>
        </If>
        <If when={!!notice()}>
          <Text class="text-sm text-muted-foreground">{notice()}</Text>
        </If>
        <If when={!!page() || loading()}>
          <Text class="text-xs text-muted-foreground">
            {loading() ? "读取中…" : "已显示 " + items().length + " / " + page()?.matchedCount}
          </Text>
        </If>
        <Each of={items()} key={(item) => item.id}>
          {(item) => (
            <View class="gap-2 rounded-xl bg-muted/40 p-3">
              <View class="flex-row items-center gap-2">
                <Text class="flex-1 text-sm font-medium text-foreground">{item().title}</Text>
                <Button
                  compact
                  id={"memory-detail-" + item().id}
                  label={detail()?.id === item().id ? "收起" : "详情"}
                  disabled={busy()}
                  onPress={() => void inspect(item())}
                />
              </View>
              <Text class="text-xs text-muted-foreground">
                {[labels[item().type], statuses[item().status], ...item().tags].join(" · ")}
              </Text>
              <Text class="text-sm text-muted-foreground">{item().summary}</Text>
              <If when={detail()?.id === item().id}>
                <Text class="text-sm text-foreground">{detail()?.body}</Text>
                <Text class="text-xs text-muted-foreground">
                  {[detail()?.updatedAt, ...(detail()?.keywords ?? []), ...(detail()?.entities ?? [])].join(" · ")}
                </Text>
                <If when={detail()?.bodyTruncated || detail()?.retrievalMetadataTruncated}>
                  <Text class="text-xs text-muted-foreground">当前仅显示部分内容。</Text>
                </If>
                <If when={detail()?.status !== "archived"}>
                  <Button
                    compact
                    id="memory-archive"
                    label="归档"
                    disabled={busy()}
                    onPress={() => archiving.set(true)}
                  />
                </If>
              </If>
            </View>
          )}
        </Each>
        <If when={!!page()?.nextCursor}>
          <Button id="memory-more" compact label="加载更多" disabled={busy()} onPress={() => void search(true)} />
        </If>
        <If when={creating()}>
          <CatalogDialog
            action={create}
            busy={writing()}
            dirty={props.onDirty}
            cancel={close}
            preflight={check}
            submit={(v) => save(v)}
          />
        </If>
        <If when={archiving()}>
          <Modal
            title="归档项目记忆"
            danger
            action="归档"
            disabled={writing()}
            cancel={() => {
              if (!writing()) close()
            }}
            confirm={() => void save()}
          >
            <Text class="text-sm text-foreground">{"归档「" + detail()?.title + "」后可在已归档列表查看。"}</Text>
          </Modal>
        </If>
      </If>
    </Card>
  )
}
