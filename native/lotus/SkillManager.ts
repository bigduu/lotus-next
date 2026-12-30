import { batch, cleanup, computed, effect, signal, untracked } from "nsh"
import type { Conversation } from "./conversation"
import { catalogText } from "./CatalogService"
import { accessLost, skillPage, toggleSkill, verifyCallable, type ManagedSkill, type SkillPage } from "./SkillCatalog"
import { sourceKeys, statusKeys } from "../../src/services/skill/skillCatalog"
import { text } from "./preferences"

export type SkillSettingsProps = {
  base: string
  chat?: Conversation
  secondary?: Conversation
  onWriting?: (writing: boolean) => void
}
type Toggle = { skill: ManagedSkill; enabled: boolean }
type Attachment = { skill: ManagedSkill; previous: string[]; same: () => boolean }

export function canApplySkills(c: Conversation) {
  return c.owner() && !c.connecting() && !c.busy() && !c.running() && !c.localText() && !c.executionBlocked() &&
    !c.retention?.editingBlocked() && !c.workReference() && (!c.selected() || c.info()?.editable === true)
}

export function draftTarget(c: Conversation) {
  const identity = c.skillDraftIdentity(), previous = c.skillIds(), prompt = c.prompt()
  const same = () => identity === c.skillDraftIdentity() && previous === c.skillIds() &&
    prompt === c.prompt() && canApplySkills(c)
  return { same, previous }
}

export function skillManager(props: SkillSettingsProps) {
  const page = signal<SkillPage | null>(null)
  const query = signal(""), source = signal("all"), status = signal("all")
  const selected = signal(""), retained = signal(""), opened = signal(false), limit = signal(20)
  const loading = signal(false), failed = signal(false), writing = signal(""), applying = signal(false)
  const changed = signal<Toggle | null>(null), pending = signal<Toggle | null>(null)
  const replacement = signal<Attachment | null>(null)
  const failure = signal<"apply" | "save" | null>(null)
  let generation = 0, navigation = 0

  const busy = () => loading() || !!writing() || applying()
  const connected = () => !!props.base && (!props.chat ||
    (props.chat.base() === props.base && !props.chat.connecting() && props.chat.owner()))
  const capture = () => {
    const seq = generation, origin = props.base
    return () => seq === generation && origin === props.base && connected()
  }
  const skills = () => page()?.skills ?? []
  const state = (skill: ManagedSkill) => skill.availability === "view_only" ? "view_only"
    : page()?.disabled.has(skill.id) ? "disabled" : "enabled"
  const filtered = computed(() => {
    const term = query().trim().toLowerCase()
    return skills().filter((skill) =>
      (source() === "all" || source() === skill.source || (skill.appId && source() === "app:" + skill.appId)) &&
      (status() === "all" || status() === state(skill)) &&
      (!term || [skill.id, skill.name, skill.description, skill.license, skill.compatibility, skill.appId,
        ...(skill.tool_refs ?? [])].join(" ").toLowerCase().includes(term)))
  })
  // Keep the actual action target in view after its status changes. Choosing
  // another skill or editing any filter releases that selection.
  const current = computed(() => skills().find((item) => item.id === retained()) ??
    filtered().find((item) => item.id === selected()) ?? filtered()[0])
  const outside = () => !!current() && !filtered().includes(current()!)
  const sources = computed(() => {
    const apps = [...new Set(skills().flatMap((entry) => entry.appId ? [entry.appId] : []))].sort()
    return [...Object.entries(sourceKeys).map(([value, label]) => ({ value, label: text(label) })),
      ...apps.map((id) => ({ value: "app:" + id, label: "MCP · " + catalogText(id) }))]
  })
  const statuses = () => Object.entries(statusKeys).map(([value, label]) => ({ value, label: text(label) }))
  function filter(name: "source" | "query" | "status" | "all", value = "") {
    navigation++
    batch(() => {
      if (name === "source" || name === "all") source.set(value || "all")
      if (name === "status" || name === "all") status.set(value || "all")
      if (name === "query" || name === "all") query.set(value)
      limit.set(20)
      retained.set("")
      opened.set(false)
      failure.set(null)
    })
  }
  function select(id: string) {
    navigation++
    batch(() => {
      selected.set(id)
      retained.set(writing() === id ? id : "")
      opened.set(true)
      failure.set(null)
    })
  }
  function back() {
    navigation++
    opened.set(false)
  }
  function revoke() {
    generation++
    props.onWriting?.(false)
    writing.set("")
    applying.set(false)
    loading.set(false)
    page.set(null)
    failed.set(true)
    changed.set(null)
    replacement.set(null)
    pending.set(null)
  }
  function sync(next: SkillPage) {
    page.set(next)
    for (const pane of [props.chat, props.secondary]) {
      if (pane && pane.base() === props.base && !pane.connecting() && pane.owner())
        pane.clearDisabledSkills(next.disabled)
    }
    if (!sources().some((option) => option.value === source())) filter("source")
  }
  async function refresh() {
    if (!connected() || busy()) return
    const active = capture()
    loading.set(true)
    changed.set(null)
    failure.set(null)
    try {
      const next = await skillPage(props.base, active)
      if (active()) {
        sync(next)
        failed.set(false)
      }
    } catch {
      if (active()) {
        page.set(null)
        failed.set(true)
      }
    } finally {
      if (active()) loading.set(false)
    }
  }

  effect(() => {
    const origin = props.base, ready = connected()
    untracked(() => {
      generation++
      props.onWriting?.(false)
      writing.set("")
      applying.set(false)
      loading.set(false)
      pending.set(null)
      replacement.set(null)
      changed.set(null)
      selected.set("")
      filter("all")
      page.set(null)
      failed.set(!ready)
      if (origin && ready) void refresh()
    })
  })
  cleanup(() => {
    generation++
    props.onWriting?.(false)
  })

  async function confirm() {
    const change = pending()
    pending.set(null)
    if (!change || failed() || busy() || !connected()) return
    const { skill, enabled } = change
    if (!skills().includes(skill) || state(skill) === "view_only") return
    const active = capture(), step = navigation
    if (current() === skill) retained.set(skill.id)
    writing.set(skill.id)
    changed.set(null)
    failure.set(null)
    props.onWriting?.(true)
    try {
      const verified = await toggleSkill(props.base, skill, enabled, active, () => step === navigation)
      if (!active() || !verified) return
      sync(verified)
      changed.set({ skill: verified.skills.find((entry) => entry.id === skill.id)!, enabled })
    } catch (error) {
      if (active()) {
        if (accessLost(error)) revoke()
        failure.set("save")
        failed.set(true)
      }
    } finally {
      if (active()) {
        writing.set("")
        props.onWriting?.(false)
      }
    }
  }

  const editable = () => !!props.chat && connected() && canApplySkills(props.chat)
  async function apply(skill: ManagedSkill, confirmed?: Attachment) {
    const chat = props.chat
    replacement.set(null)
    if (!chat || !editable() || current() !== skill || state(skill) !== "enabled" || failed() || busy())
      return failure.set("apply")
    const target = draftTarget(chat), previous = target.previous
    if (confirmed && (confirmed.skill !== skill || !confirmed.same())) return failure.set("apply")
    if (!confirmed && previous.length && !previous.includes(skill.id))
      return replacement.set({ skill, ...target })
    if (previous.includes(skill.id)) return chat.panel.set(null)
    applying.set(true)
    failure.set(null)
    changed.set(null)
    const active = capture(), step = navigation
    const same = () => active() && step === navigation && current() === skill && target.same()
    try {
      await verifyCallable(props.base, [skill], same)
      if (!same()) throw Error()
      chat.skillIds.set([skill.id])
      chat.panel.set(null)
    } catch (error) {
      if (active() && accessLost(error)) revoke()
      else if (active() && step === navigation) failure.set("apply")
    } finally {
      if (active()) applying.set(false)
    }
  }
  return {
    skills, state, query, source, status, filtered, current, outside, sources, statuses, select, filter, opened, limit, back, revoke,
    refresh, busy, loading, failed, failure, changed, pending, confirm, editable, apply, replacement, capture,
  }
}
