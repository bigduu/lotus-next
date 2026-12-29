import { createSignal, For, onSettled, Show, useContext } from "solid-js"
import { Plus, RefreshCw, X } from "@lucide/solid"
import { skillService } from "@services/skill/SkillService"
import type { ManagedSkill, SkillDefinition } from "@services/skill/types"
import { appStore } from "@shared/store/appStore/state"
import { SkillDraftContext } from "../../chat/skillDraft"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogDescription, ResponsiveDialogTitle } from "../../ui/responsive-dialog"
import { createSkillCatalog } from "./skillCatalog"
import { SkillDetails } from "./SkillDetails"
import { SkillImportDialog } from "./SkillImportDialog"
import { SkillList } from "./SkillList"
import "./skills.css"

export function SettingsSkills(props: { headingId: string; onMcp: () => void }) {
  const text = createUiText()
  const draft = useContext(SkillDraftContext)
  const catalog = createSkillCatalog(id => draft?.clear(id))
  const [open, setOpen] = createSignal(false)
  const [adding, setAdding] = createSignal(false)
  const [applying, setApplying] = createSignal(false)
  const [applyError, setApplyError] = createSignal(false)
  const [replace, setReplace] = createSignal<{ skill: ManagedSkill; previous: SkillDefinition }>()
  const busy = () => catalog.loading() || catalog.saving() || applying()
  const dismiss = () => { setApplyError(false); catalog.dismiss() }
  let root!: HTMLDivElement
  let mounted = true
  onSettled(() => () => { mounted = false })

  const navigate = (detail: boolean) => {
    const origin = document.activeElement
    setOpen(detail)
    requestAnimationFrame(() => {
      if (!mounted || open() !== detail) return
      // A keyboard user may have reached a control before the next frame.
      const focused = document.activeElement
      if (focused && focused !== document.body && focused !== origin) return
      const target = detail ? root.querySelector<HTMLElement>(".skill-back")
        : root.querySelector<HTMLElement>('.skill-row[aria-current="true"]') ?? root.querySelector<HTMLElement>(".skill-search input")
      if (target?.offsetWidth) {
        target.focus({ preventScroll: true })
        target.scrollIntoView({ block: "nearest" })
      }
    })
  }
  const installed = async (id: string, enabled: boolean) => {
    setAdding(false)
    dismiss()
    void appStore.getState().loadSkills()
    if (await catalog.load({ id, enabled })) {
      navigate(true)
      requestAnimationFrame(() => root.querySelector('.skill-row[aria-current="true"]')?.scrollIntoView({ block: "nearest" }))
    }
  }

  const apply = async (skill: ManagedSkill, expected: SkillDefinition | null | undefined, confirmed = false) => {
    if (!draft || expected === undefined || busy() || catalog.state(skill) !== "enabled" || catalog.loadError()) return
    if (expected && expected.id !== skill.id && !confirmed) {
      setReplace({ skill, previous: expected })
      return
    }
    setReplace(undefined)
    setApplying(true)
    dismiss()
    try {
      // Recheck the callable catalog. A file or the active draft can change while the dialog is open.
      const { skills } = await skillService.listSkills(undefined, true)
      const live = skills.find(item => item.id === skill.id)
      if (!mounted) return
      if (!live || live.name !== skill.name || live.prompt !== skill.prompt ||
          JSON.stringify(live.tool_refs) !== JSON.stringify(skill.tool_refs) ||
          draft.current() !== expected || catalog.current()?.id !== skill.id || !draft.apply(live)) {
        setApplyError(true)
      }
    } catch {
      if (mounted) setApplyError(true)
    } finally {
      if (mounted) setApplying(false)
    }
  }

  return <div class="skills-page" ref={element => { root = element }}>
    <div class="skills-header">
      <h2 class="settings-title" id={props.headingId} tabindex={-1}>{text("skills_99aea2f9")}</h2>
      <p class="settings-panel-hint">{text("skill_page_hint")}</p>
      <div>
        <Button size="icon" variant="outline" aria-label={text("refresh_aee88743")} title={text("refresh_aee88743")}
          onClick={() => { dismiss(); void catalog.load() }} disabled={busy()}>
          <RefreshCw class={catalog.loading() ? "animate-spin" : undefined} />
        </Button>
        <Button disabled={busy()} aria-label={text("skill_import_title")} onClick={() => setAdding(true)}>
          <Plus /><span class="skill-add-label">{text("skill_import_title")}</span>
          <span class="skill-add-short">{text("add_7a8a11ea")}</span>
        </Button>
      </div>
    </div>

    <Show when={catalog.loadError()}>{message => <p class="skill-alert" role="alert">{text(message())}</p>}</Show>
    <Show when={applyError()}><p class="skill-alert" role="alert">{text("skill_apply_error")}</p></Show>
    <div class="skill-notice" data-visible={catalog.result() || catalog.installed() ? "true" : "false"}>
      <span role="status">{catalog.installed() ? text("skill_install_verified", { name: catalog.installed() })
        : catalog.result()?.success ? text("skill_state_saved") : ""}</span>
      <Show when={catalog.result()}>{result => <>
        <Show when={!result().success}><span class="skill-alert" role="alert">{text("failed_to_save_skill_state_369d373b")}</span></Show>
        <span class="truncate">{result().skill.name}</span>
        <Button size="sm" variant="link" disabled={busy() || !!catalog.loadError()}
          onClick={() => void catalog.toggle(result().skill, result().success ? !result().enabled : result().enabled)}>
          {text(result().success ? "ledger_undo" : "retry_b8784c8d")}
        </Button>
      </>}</Show>
      <Show when={catalog.result() || catalog.installed()}>
        <Button size="icon" variant="ghost" aria-label={text("close_3fd47edc")} onClick={dismiss}><X /></Button>
      </Show>
    </div>

    <Show when={catalog.skills().length || !catalog.loading()} fallback={<p class="settings-help">{text("loading_4927a53b")}</p>}>
      <div class="skill-split" data-detail={open() && catalog.current() ? "true" : "false"}>
        <SkillList catalog={catalog} onSelect={skill => { catalog.select(skill.id); dismiss(); navigate(true) }} />
        <Show when={!catalog.current()}><p class="skill-placeholder">{text("skill_empty_detail")}</p></Show>
        <For each={catalog.current() ? [catalog.current()!] : []} keyed={(skill: ManagedSkill) => skill.id}>
          {skill => <SkillDetails skill={skill()} outsideFilter={catalog.outsideFilter()} enabled={catalog.state(skill()) === "enabled"}
            unavailable={!!catalog.loadError()} busy={busy()}
            canApply={draft?.current() !== undefined} attached={draft?.current()?.id === skill().id}
            onApply={() => void apply(skill(), draft?.current())} onBack={() => navigate(false)}
            onToggle={enabled => { setApplyError(false); void catalog.toggle(skill(), enabled) }} />}
        </For>
      </div>
    </Show>

    <Show when={adding()}>
      <SkillImportDialog onClose={() => setAdding(false)} onInstalled={(id, enabled) => void installed(id, enabled)}
        onMcp={() => { setAdding(false); props.onMcp() }} />
    </Show>
    <Show when={replace()} keyed>{target => <ResponsiveDialog open onOpenChange={value => { if (!value) setReplace(undefined) }}>
      <ResponsiveDialogContent class="p-5" showCloseButton={false}>
        <ResponsiveDialogTitle>{text("skill_replace_title")}</ResponsiveDialogTitle>
        <ResponsiveDialogDescription class="mt-2 [overflow-wrap:anywhere]">
          {text("skill_replace_body", { previous: target.previous.name, next: target.skill.name })}
        </ResponsiveDialogDescription>
        <div class="mt-5 flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={() => setReplace(undefined)}>{text("cancel_2cd0f3be")}</Button>
          <Button disabled={busy()} onClick={() => void apply(target.skill, target.previous, true)}>{text("skill_replace_confirm")}</Button>
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>}</Show>
  </div>
}
