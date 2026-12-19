import { checkOwner } from "./settingsCatalog"
import { loadSnapshot, type Snapshot as ProviderSnapshot } from "./ProviderAPI"
import { createPreferences } from "./preferences"
import { batch, cleanup, computed, setColorScheme, signal, Storage } from "nsh"
import {
  applyMessageChannelControl,
  applyMessageChannelEvent,
  applyMessageHistory,
  emptyMessageTranscript,
  messageTranscriptToUi,
  type MessageTranscriptState,
} from "./messageProjection"
import type { ModelGroup, PickerModelRef, PickerSelection, OrdinaryEffort } from "./modelEffort"
import {
  editSidebar,
  type SidebarEdit,
  type PermissionMode,
  readGroups,
  readSession,
  saveSession,
  type Connection,
  type SessionEdit,
  type SessionSnapshot,
} from "./BambooSession"
import * as api from "./BambooChat"

type Appearance = "system" | "light" | "dark"
const backendKey = "lotus.backend"
const sessionKey = (base: string) => "lotus.session." + base
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
type Draft = {
  permission: PermissionMode
  pickedPermission?: boolean
  pickedModel?: boolean
  pickedEffort?: boolean
  text: string
  signature?: string
  id?: string
  model?: PickerModelRef
  effort: OrdinaryEffort
  ultra: boolean
}

export function createConversation() {
  const preferences = createPreferences()
  const base = signal(""),
    address = signal("http://127.0.0.1:9562"),
    selected = signal("")
  const list = signal<api.SessionItem[]>([]),
    total = signal(0),
    supportsStateFirst = signal(false),
    groups = signal<ModelGroup[]>([])
  const info = signal<SessionSnapshot | null>(null),
    lines = signal<MessageTranscriptState>(emptyMessageTranscript())
  const rows = computed(() => messageTranscriptToUi(lines()))
  const draft = signal(""),
    draftModel = signal<PickerModelRef | undefined>(undefined),
    draftEffort = signal<OrdinaryEffort>("auto")
  const draftPermission = signal<PermissionMode>("default")
  const permission = () => (selected() ? (info()?.permission ?? null) : draftPermission())
  const draftUltra = signal(false),
    appearance = signal<Appearance>("system"),
    panel = signal<"settings" | "connection" | "session" | null>(null)
  const connecting = signal(false),
    busy = signal(false),
    loading = signal(false),
    online = signal(false)
  const running = signal(false),
    runId = signal<string | null>(null)
  const notice = signal(""),
    streamNotice = signal(""),
    truncated = signal(false)
  const todo = signal<api.TaskItem[]>([]),
    todoError = signal(""),
    taskLoading = signal(false)
  const drafts = new Map<string, Draft>()
  let serviceGeneration = 0,
    generation = 0,
    historyRead = 0,
    infoRead = 0,
    taskRead = 0,
    listRead = 0
  let closeStream: (() => void) | undefined, settleTimer: ReturnType<typeof setTimeout> | undefined
  let defaultModel: PickerModelRef | undefined,
    defaultPermission: PermissionMode = "default",
    pickedModel = false,
    pickedPermission = false,
    pickedEffort = false,
    defaultUltra = false,
    defaultEffort: OrdinaryEffort = "auto",
    defaultsRead = 0,
    destroyed = false,
    themeRevision = 0
  const draftKey = () => base() + "\0" + selected()
  const target = (): Connection => ({ base: base(), session: selected() })
  const valid = (g: number) => !destroyed && g === generation
  const sameService = (g: number) => !destroyed && g === serviceGeneration
  const clearStream = () => {
    closeStream?.()
    closeStream = undefined
    clearTimeout(settleTimer)
  }
  cleanup(() => {
    destroyed = true
    clearStream()
  })

  function remember() {
    const key = draftKey(),
      old = drafts.get(key)
    drafts.set(key, {
      ...old,
      text: draft(),
      pickedModel,
      pickedPermission,
      pickedEffort,
      model: draftModel(),
      permission: draftPermission(),
      effort: draftEffort(),
      ultra: draftUltra(),
    })
  }
  async function refreshList(more = false) {
    const service = serviceGeneration,
      seq = ++listRead,
      offset = more ? list().length : 0
    try {
      const page = await api.sessions(base(), offset)
      if (!sameService(service) || seq !== listRead) return
      const unique = new Map((more ? list() : []).map((s) => [s.id, s]))
      for (const item of page.items) unique.set(item.id, item)
      list.set([...unique.values()])
      total.set(page.total)
      supportsStateFirst.set(page.supportsStateFirst)
    } catch (e) {
      if (sameService(service) && seq === listRead) notice.set(messageOf(e))
    }
  }
  async function refreshHistory(g: number) {
    const seq = ++historyRead,
      revision = lines().reconcileRevision
    try {
      const value = await api.history(target())
      if (valid(g) && seq === historyRead) {
        lines.update((state) => applyMessageHistory(state, value, revision))
        truncated.set(value.truncated)
      }
    } catch (e) {
      if (valid(g) && seq === historyRead) notice.set(messageOf(e))
    }
  }
  async function refreshInfo(g: number, afterTerminal = false, attempt = 0) {
    const seq = ++infoRead,
      ref = target(),
      liveAtRead = lines().liveVersion
    try {
      const value = await readSession(ref)
      if (!valid(g) || seq !== infoRead) return
      info.set(value)
      if (list().some((item) => item.id === ref.session && item.is_running !== value.running)) {
        list.update((items) =>
          items.map((item) => (item.id === ref.session ? { ...item, is_running: value.running } : item)),
        )
      }
      if (afterTerminal && value.running && attempt < 4) {
        clearTimeout(settleTimer)
        settleTimer = setTimeout(
          () => {
            if (valid(g)) void refreshInfo(g, true, attempt + 1)
          },
          150 * (attempt + 1),
        )
      } else if (value.running && !runId() && (!afterTerminal || !lines().terminal)) {
        const run = await api.activeRun(ref)
        if (valid(g) && seq === infoRead && run) {
          runId.set(run)
          running.set(true)
        }
      } else if (!value.running && liveAtRead === lines().liveVersion && (!lines().live.length || lines().terminal)) {
        runId.set(null)
        running.set(false)
      }
    } catch (e) {
      if (valid(g) && seq === infoRead) notice.set(messageOf(e))
    }
  }
  async function refreshTasks() {
    if (!selected()) return
    const g = generation,
      seq = ++taskRead
    taskLoading.set(true)
    todoError.set("")
    try {
      const items = await api.tasks(target())
      if (valid(g) && seq === taskRead) todo.set(items)
    } catch (e) {
      if (valid(g) && seq === taskRead) todoError.set(messageOf(e))
    } finally {
      if (valid(g) && seq === taskRead) taskLoading.set(false)
    }
  }
  function openPanel(value: "settings" | "session") {
    panel.set(panel() === value ? null : value)
    if (panel() === "session") void refreshTasks()
  }
  function enter(sid: string) {
    clearStream()
    const g = ++generation,
      key = base() + "\0" + sid,
      saved = drafts.get(key)
    batch(() => {
      selected.set(sid)
      info.set(null)
      lines.set(emptyMessageTranscript())
      truncated.set(false)
      runId.set(null)
      online.set(false)
      running.set(false)
      streamNotice.set("")
      notice.set("")
      loading.set(Boolean(sid))
      todo.set([])
      todoError.set("")
      taskLoading.set(false)
      draft.set(saved?.text ?? "")
      pickedModel = saved?.pickedModel ?? false
      pickedPermission = saved?.pickedPermission ?? false
      pickedEffort = saved?.pickedEffort ?? false
      draftModel.set(saved && (pickedModel || saved.text) ? saved.model : defaultModel)
      draftPermission.set(
        saved ? inheritedPermission(saved.permission, saved.text, pickedPermission) : defaultPermission,
      )
      draftEffort.set(saved && (pickedEffort || saved.text) ? saved.effort : defaultEffort)
      draftUltra.set(saved && (pickedEffort || saved.text) ? saved.ultra : defaultUltra)
    })
    if (base()) void Storage.setItem(sessionKey(base()), sid).catch(() => {})
    if (!sid) return
    closeStream = api.watchMessages(target(), {
      event(event) {
        if (!valid(g)) return
        lines.update((s) => applyMessageChannelEvent(s, event))
        if (
          event.type === "started" ||
          event.type === "delta" ||
          (event.type === "snapshot" && !event.terminal && event.messages.length > 0)
        ) {
          running.set(true)
        }
        if (event.type === "snapshot" && (event.terminal || event.history_committed)) {
          running.set(false)
          runId.set(null)
          void refreshHistory(g)
          void refreshInfo(g, true)
        } else if (
          event.type === "started" ||
          (event.type === "snapshot" && event.messages.length > 0) ||
          (event.type === "delta" && lines().needsReconcile)
        ) {
          void refreshHistory(g)
        }
      },
      control(control) {
        if (!valid(g)) return
        lines.update((s) => applyMessageChannelControl(s, control))
        if (control.type === "terminal") {
          running.set(false)
          runId.set(null)
          if (control.reason === "error") notice.set("运行出错，请查看会话后重试")
          if (control.reason === "cancelled") notice.set("已停止生成")
        }
        if (control.type !== "gap") {
          void refreshHistory(g)
          void refreshInfo(g, true)
          void refreshList()
          if (panel() === "session") void refreshTasks()
        }
      },
      status(ready, message) {
        if (valid(g)) {
          online.set(ready)
          streamNotice.set(message)
        }
      },
      resync() {
        if (valid(g)) {
          void refreshHistory(g)
          void refreshInfo(g)
        }
      },
    })
    void Promise.all([refreshHistory(g), refreshInfo(g)]).finally(() => {
      if (valid(g)) loading.set(false)
    })
    if (panel() === "session") void refreshTasks()
  }
  function reloadSession(sid: string, cleared = false) {
    if (!base() || !sid || destroyed) return
    const key = base() + "\0" + sid
    if (sid === selected()) remember()
    const previous = drafts.get(key)
    if (cleared && previous) drafts.set(key, { ...previous, id: undefined, signature: undefined })
    if (sid === selected()) enter(sid)
  }
  function forgetSession(sid: string) {
    if (!base() || !sid || destroyed) return
    const key = base() + "\0" + sid
    drafts.delete(key)
    if (sid === selected()) enter("")
    ++listRead
    list.update((items) => items.filter((s) => s.id !== sid))
  }
  function select(sid: string) {
    if (busy() || connecting() || !base() || sid === selected()) return
    remember()
    enter(sid)
  }
  async function connect(value: string) {
    if (busy() || connecting()) return
    let origin: string
    try {
      origin = api.backendOrigin(value)
    } catch (e) {
      notice.set(messageOf(e))
      return
    }
    connecting.set(true)
    notice.set("")
    try {
      const [page, catalog, defaults, last, provider] = await Promise.all([
        api.sessions(origin),
        readGroups({ base: origin, session: "" }),
        api.defaults(origin).catch(() => undefined),
        Storage.getItem(sessionKey(origin)).catch(() => null),
        checkOwner(origin)
          .then((owner) => (owner ? loadSnapshot(origin) : undefined))
          .catch(() => undefined),
      ])
      if (destroyed) return
      remember()
      serviceGeneration++
      defaultModel = defaults?.model
      defaultUltra = provider?.ultra ?? false
      defaultEffort = provider?.routes.chat.effort ?? "auto"
      defaultPermission = defaults?.permission ?? "default"
      batch(() => {
        base.set(origin)
        address.set(origin)
        list.set(page.items)
        total.set(page.total)
        supportsStateFirst.set(page.supportsStateFirst)
        groups.set(catalog)
        panel.set(null)
        enter(last && page.items.some((s) => s.id === last) ? last : "")
      })
      void Storage.setItem(backendKey, origin).catch(() => {})
    } catch (e) {
      if (!destroyed) notice.set(messageOf(e))
    } finally {
      if (!destroyed) connecting.set(false)
    }
  }
  // Tightening policy takes effect even for an inherited draft. A new, more
  // permissive policy must not silently elevate a message already being written.
  function inheritedPermission(current: PermissionMode, message: string, manual: boolean) {
    const rank = { default: 0, bypass: 1, auto: 2 }
    return manual || (message && rank[current] < rank[defaultPermission]) ? current : defaultPermission
  }
  function applyPermissionDefault(mode: PermissionMode) {
    defaultPermission = mode
    if (!selected()) draftPermission.set(inheritedPermission(draftPermission(), draft(), pickedPermission))
  }
  // The verified provider snapshot is authoritative. Refreshing display names
  // in the catalog is independent of the saved routing and permission policy.
  async function refreshDefaults(snapshot?: ProviderSnapshot) {
    if (!snapshot) return
    const origin = base(),
      service = serviceGeneration,
      seq = ++defaultsRead
    const { provider, model, effort } = snapshot.routes.chat
    defaultModel = provider && model ? { provider, model } : undefined
    defaultEffort = effort
    defaultUltra = snapshot.ultra
    if (!selected() && !draft() && !busy() && !connecting())
      batch(() => {
        if (!pickedModel) draftModel.set(defaultModel)
        if (!pickedEffort) {
          draftEffort.set(defaultEffort)
          draftUltra.set(defaultUltra)
        }
      })
    try {
      const catalog = await readGroups({ base: origin, session: "" })
      if (sameService(service) && seq === defaultsRead) groups.set(catalog)
    } catch {
      if (sameService(service) && seq === defaultsRead) notice.set("无法刷新模型目录，请重新连接 Bamboo")
    }
  }
  const canSend = () =>
    Boolean(
      base() &&
        draft().trim() &&
        !busy() &&
        !connecting() &&
        !running() &&
        (!selected() || (online() && info()?.canSend)),
    )
  async function send() {
    if (busy() || connecting() || running()) return
    if (!canSend()) return
    const text = draft(),
      oldSid = selected(),
      key = draftKey(),
      model = draftModel()
    // Never replay an inherited elevation as an explicit override. Bamboo
    // stamps its durable policy even when a previous readback timed out.
    const inheritPermission =
      !pickedPermission && draftPermission() === defaultPermission && defaultPermission !== "default"
    const options = {
      model,
      permission: draftPermission(),
      inheritPermission,
      effort: draftEffort(),
      ultra: draftUltra(),
    }
    const sig = JSON.stringify([text, oldSid ? null : options]),
      old = drafts.get(key)
    const id = old?.signature === sig && old.id ? old.id : crypto.randomUUID()
    drafts.set(key, { text, ...options, signature: sig, id })
    busy.set(true)
    notice.set("")
    try {
      const receipt = await api.submit(base(), oldSid || undefined, text, id, options)
      if (destroyed) return
      drafts.delete(key)
      draft.set("")
      if (!oldSid) enter(receipt.session)
      const g = generation
      void refreshHistory(g)
      // An accepted input is not authority to resume a whole session.
      if (receipt.failed) {
        notice.set("消息已接收，运行未启动。请核对会话后再操作。")
      } else if (receipt.run && !lines().terminal) {
        runId.set(receipt.run)
        running.set(true)
      }
      void refreshInfo(g)
      void refreshList()
    } catch (e) {
      if (!destroyed) notice.set(messageOf(e))
    } finally {
      if (!destroyed) busy.set(false)
    }
  }
  async function stop() {
    const g = generation,
      ref = target()
    if (busy() || connecting() || !selected() || !running()) return
    busy.set(true)
    try {
      const id = runId() ?? (await api.activeRun(ref))
      if (!id) throw new Error("没有可确认的活动运行")
      await api.stop(ref, id)
      if (valid(g)) {
        notice.set("已请求停止")
        void refreshHistory(g)
        void refreshInfo(g, true)
      }
    } catch (e) {
      if (valid(g)) notice.set(messageOf(e))
    } finally {
      if (valid(g)) busy.set(false)
    }
  }
  async function save(edit: SessionEdit) {
    const seen = info(),
      g = generation,
      ref = target()
    if (!seen?.editable || busy() || running() || connecting()) return false
    busy.set(true)
    notice.set("")
    try {
      const result = await saveSession(ref, seen, edit)
      if (valid(g)) {
        ++infoRead
        info.set(result)
        return true
      }
    } catch (e) {
      if (valid(g)) {
        notice.set(messageOf(e))
        info.set(null)
        await refreshInfo(g)
      }
    } finally {
      if (valid(g)) busy.set(false)
    }
    return false
  }
  async function choosePermission(mode: PermissionMode) {
    if (busy() || connecting() || running()) return false
    if (selected()) return save({ permission: mode })
    pickedPermission = true
    draftPermission.set(mode)
    return true
  }
  async function sidebar(sid: string, edit: SidebarEdit) {
    const g = generation
    if (busy() || connecting() || !base() || !list().some((s) => s.id === sid)) return false
    busy.set(true)
    notice.set("")
    try {
      const fresh = await editSidebar({ base: base(), session: sid }, edit)
      if (!valid(g)) return false
      if (sid === selected()) {
        ++infoRead
        info.set(fresh)
      }
      list.update((items) => items.map((s) => (s.id === sid ? { ...s, ...edit } : s)))
      void refreshList()
      return true
    } catch (e) {
      if (valid(g)) notice.set(messageOf(e))
      return false
    } finally {
      if (valid(g)) busy.set(false)
    }
  }
  const rename = (sid: string, title: string) =>
    title.trim() ? sidebar(sid, { title: title.trim() }) : Promise.resolve(false)
  const pin = (sid: string, pinned: boolean) => sidebar(sid, { pinned })
  function chooseModel(model: PickerModelRef) {
    if (selected()) void save({ model })
    else {
      pickedModel = true
      draftModel.set(model)
    }
  }
  function chooseEffort(effort: PickerSelection) {
    if (selected()) {
      if (effort !== "ultra") void save({ effort })
      return
    }
    pickedEffort = true
    draftUltra.set(effort === "ultra")
    if (effort !== "ultra") draftEffort.set(effort)
  }
  function theme(value: Appearance) {
    themeRevision++
    appearance.set(value)
    setColorScheme(value)
    void Storage.setItem("lotus.appearance", value).catch(() => {})
  }
  const themeAtStart = themeRevision
  void Storage.getItem("lotus.appearance")
    .then((v) => {
      if (!destroyed && themeRevision === themeAtStart && (v === "dark" || v === "light" || v === "system")) {
        appearance.set(v)
        setColorScheme(v)
      }
    })
    .catch(() => {})
  void Storage.getItem(backendKey)
    .then((v) => {
      if (!destroyed && !connecting() && !base() && v) void connect(v)
    })
    .catch(() => {})
  return {
    preferences,
    reloadSession,
    forgetSession,
    rename,
    pin,
    permission,
    choosePermission,
    base,
    address,
    selected,
    list,
    total,
    supportsStateFirst,
    groups,
    info,
    rows,
    lines,
    draft,
    draftModel,
    draftEffort,
    draftUltra,
    appearance,
    panel,
    connecting,
    busy,
    loading,
    online,
    running,
    notice,
    streamNotice,
    truncated,
    todo,
    todoError,
    taskLoading,
    canSend,
    send,
    stop,
    select,
    connect,
    chooseModel,
    chooseEffort,
    theme,
    openPanel,
    refreshDefaults,
    applyPermissionDefault,
    refreshTasks,
    refreshList,
  }
}
export type Conversation = ReturnType<typeof createConversation>
