import { cleanup, Clipboard, computed, effect, Scroll, signal, Text, untracked, View, windowSize, type InputRef, type ViewRef } from "nsh"
import { Button, Icon, IconButton, Modal, SelectField, TextField } from "../lotus-kit"
import { sourceKeys } from "../../src/services/skill/skillCatalog"
import { skillManager, type SkillSettingsProps } from "./SkillManager"
import { SkillImport } from "./SkillImport"
import { accessLost, skillTools, type ManagedSkill } from "./SkillCatalog"
import { catalogText as safe } from "./CatalogService"
import { catalog } from "./locales/catalog"
import { text as t } from "./preferences"

type Manager = ReturnType<typeof skillManager>
const muted = "text-sm leading-5 text-muted-foreground"
const title = "text-sm font-semibold text-foreground"
const source = (item: ManagedSkill) => [t(sourceKeys[item.source]), safe(item.appId)].filter(Boolean).join(" · ")
const state = (manager: Manager, item: ManagedSkill) =>
  manager.state(item) === "view_only" ? t("skill_view_only") : catalog(manager.state(item) === "enabled" ? "active" : "disabled")

function SkillDetail(props: { manager: Manager; skill: ManagedSkill; page: SkillSettingsProps }) {
  const m = props.manager, item = () => props.skill
  const tab = signal("usage"), copied = signal<boolean | null>(null)
  const names = signal(new Map<string, string>())
  const tools = () => item().tool_refs ?? []
  const enabled = () => m.state(item()) === "enabled"
  const attached = () => props.page.chat?.skillIds().includes(item().id)
  const tabs = () => [
    { value: "usage", label: t("skill_tab_usage") },
    ...(item().prompt ? [{ value: "instructions", label: t("skill_tab_instructions") }] : []),
    { value: "quality", label: t("skill_tab_quality") },
  ]
  effect(() => {
    const server = item().appId, base = props.page.base
    names.set(new Map())
    if (!server || !tools().length) return
    let active = true
    cleanup(() => { active = false })
    void skillTools(base, server).then((list) => {
      if (active) names.set(new Map(list.map((row) => [row.alias, row.label])))
    }).catch((error) => { if (active && accessLost(error)) m.revoke() })
  })
  async function copy() {
    const row = item()
    if (!row.prompt) return
    try {
      await Clipboard.writeText(row.prompt)
      if (item() === row) copied.set(true)
    } catch {
      if (item() === row) copied.set(false)
    }
  }
  return (
    <View testID="catalog-detail" class={"min-w-0 gap-3 rounded-xl border border-border bg-card p-4 " +
      (windowSize().width < 1040 ? "w-full" : "flex-1")}>
      <If when={m.outside()}>
        <Text testID="skill-outside" class={muted}>{t("skill_outside_filter")}</Text>
      </If>
      <View class="gap-1">
        <Text class="text-lg font-semibold text-foreground">{safe(item().name)}</Text>
        <Text testID="skill-identity" class={muted}>{safe(item().id) + " · " + source(item())}</Text>
        <Text class="text-sm leading-5 text-foreground">{safe(item().description)}</Text>
      </View>
      <If when={item().availability === "retained"}>
        <Text class={muted}>{t("skill_retained_help")}</Text>
      </If>
      <If when={item().availability !== "view_only"} else={<Text class={muted}>{t("skill_read_only")}</Text>}>
        <View class="gap-2 rounded-lg bg-muted p-3">
          <View class="flex-row flex-wrap items-center gap-2">
            <Text class={title}>{t("skill_scope_title")}</Text>
            <Text testID="skill-state" class={muted}>{state(m, item())}</Text>
          </View>
          <Text class={muted}>{t(enabled() ? "skill_scope_on" : "skill_scope_off")}</Text>
          <View class="flex-row flex-wrap items-center gap-2">
            <Button id="catalog-toggle" compact disabled={m.busy() || m.failed()}
              label={t(enabled() ? "disable_4e6fd0e2" : "enable_action")}
              onPress={() => m.pending.set({ skill: item(), enabled: !enabled() })} />
            <If when={enabled()}>
              <Button id="skill-apply" compact variant="primary" label={t(attached() ? "skill_view_draft" : "skill_apply_chat")}
                disabled={m.busy() || m.failed() || !m.editable()} onPress={() => void m.apply(item())} />
            </If>
          </View>
          <If when={enabled() && !m.editable()}><Text class={muted}>{t("skill_apply_unavailable")}</Text></If>
        </View>
      </If>
      <View class="flex-row flex-wrap gap-2 border-t border-border pt-3">
        <Each of={tabs()} key={(entry) => entry.value}>
          {(entry) => (
            <Button id={"skill-tab-" + entry().value} compact label={entry().label}
              variant={tab() === entry().value ? "primary" : "outline"}
              onPress={() => { tab.set(entry().value); copied.set(null) }} />
          )}
        </Each>
      </View>
      <If when={tab() === "usage" || (tab() === "instructions" && !item().prompt)}>
        <If when={enabled()}><Text class={muted}>{t("skill_usage_hint")}</Text></If>
        <Text class={title}>{t("skill_import_tools") + " · " + tools().length}</Text>
        <If when={!tools().length}><Text class={muted}>{t("skill_no_tools")}</Text></If>
        <Each of={tools()}>
          {(tool) => (
            <View class="gap-1">
              <Text class="text-sm text-foreground">{safe(names().get(tool()) || tool())}</Text>
              <If when={names().has(tool()) && names().get(tool()) !== tool()}>
                <Text class="text-xs text-muted-foreground">{safe(tool())}</Text>
              </If>
            </View>
          )}
        </Each>
        <If when={!!item().license}><Text class={muted}>{t("skill_license_label") + "  " + safe(item().license)}</Text></If>
        <If when={!!item().compatibility}><Text class={muted}>{t("compatible_0225420a") + "  " + safe(item().compatibility)}</Text></If>
      </If>
      <If when={tab() === "instructions" && !!item().prompt}>
        <View class="flex-row flex-wrap items-center justify-end gap-2">
          <If when={copied() !== null}><Text class={muted}>{t(copied() ? "copied_8f6f8d97" : "answer_data_copy_failed")}</Text></If>
          <Button id="skill-copy" compact label={t("copy_63d90d97")} onPress={() => void copy()} />
        </View>
        <Text testID="skill-instructions" class="text-sm leading-5 text-foreground">{item().prompt}</Text>
      </If>
      <If when={tab() === "quality"}>
        <Text class={title}>
          {item().score == null ? t("skill_unrated") : t("skill_quality_score").replace("{{v0}}", String(item().score))}
        </Text>
        <Text class={muted}>{t("skill_quality_help")}</Text>
        <If when={item().suggestions.length > 0}>
          <Text class={title}>{t("skill_suggestions")}</Text>
          <Each of={item().suggestions}>
            {(suggestion) => (
              <Text class={muted}>{safe([suggestion().location, suggestion().message].filter(Boolean).join(" · "))}</Text>
            )}
          </Each>
        </If>
      </If>
    </View>
  )
}

export function SkillSettings(props: SkillSettingsProps) {
  const m = skillManager(props)
  const compact = () => windowSize().width < 1040
  const showing = () => compact() && m.opened() && !!m.current()
  const listed = computed(() => m.filtered().slice(0, m.limit()))
  const rows = new Map<string, ViewRef>()
  let search: InputRef | undefined, back: ViewRef | undefined
  let focusedRow: string | undefined
  // Back may have focused the row while its status was being verified.
  // Only that readback can move focus. Later filters are independent.
  effect(() => {
    const result = m.verified()
    if (!result || focusedRow !== result.skill.id) return
    untracked(() => {
      if (compact() && !showing() && !listed().some(row => row.id === result.skill.id)) search?.focus()
    })
  })
  const navigate = (id?: string) => {
    if (id) m.select(id)
    else m.back()
    queueMicrotask(() => {
      if (!compact()) return
      const node = showing() ? back : listed().includes(m.current()!) && rows.get(m.current()?.id || "")
      if (node) {
        node.focus()
        node.reveal({ vertical: "nearest", animated: false })
      } else search?.focus()
    })
  }
  const previous = () => m.replacement()?.previous.map((id) => {
    const name = m.skills().find((item) => item.id === id)?.name
    return name ? safe(name) + " · " + safe(id) : safe(id)
  }).join(", ") || ""
  return (
    <View class="gap-3">
      <View class="flex-row flex-wrap items-center gap-2">
        <Text class="min-w-0 flex-1 text-sm leading-5 text-muted-foreground">{t("skill_page_hint")}</Text>
        <Button id="skill-import" label={t("skill_import_title")} variant="primary" compact
          disabled={m.busy() || m.failed()} onPress={m.openImport} />
        <IconButton id="catalog-refresh" icon="refresh" label={t("refresh_aee88743")} disabled={m.busy()}
          onPress={() => void m.refresh()} />
      </View>
      <If when={m.loading()}><Text class={muted}>{t("loading_4927a53b")}</Text></If>
      <If when={!!m.installed()}>
        <Text testID="skill-added" class={title}>{t("skill_install_verified")
          .replace("{{name}}", () => safe(m.installed()?.name) + " · " + safe(m.installed()?.id))}</Text>
      </If>
      <If when={m.importing()}>
        <SkillImport page={props} manager={m} />
      </If>
      <If when={m.failed() || !!m.failure()}>
        <Text testID="catalog-error" class="text-sm text-destructive">
          {m.problem() ? t(m.problem()!) : m.failure() === "apply"
            ? t("skill_apply_error") : m.failure() === "save" ? catalog("unconfirmed") : catalog("loadError")}
        </Text>
      </If>
      <If when={!!m.changed()}>
        <View class="flex-row flex-wrap items-center gap-2">
          <Text class="text-sm text-foreground">{catalog("saveSuccess")}</Text>
          <Text class={muted}>{safe(m.changed()?.skill.name) + " · " + safe(m.changed()?.skill.id)}</Text>
          <Button id="skill-undo" compact label={t("ledger_undo")} disabled={m.busy()} onPress={() => {
            const entry = m.changed()
            if (entry) m.pending.set({ skill: entry.skill, enabled: !entry.enabled })
          }} />
        </View>
      </If>
      <If when={!showing()}>
        <TextField testID="catalog-search" ref={(node) => { search = node }} variant="compact"
          accessibilityLabel={t("skill_find")} placeholder={t("skill_find")}
          value={m.query()} onChange={(event) => m.filter("query", event.value)} />
        <View class="flex-row flex-wrap items-center gap-2">
          <SelectField id="skill-source" label={t("skill_any_source")} compact width={190} value={m.source()}
            options={m.sources()} onChange={(value) => m.filter("source", value)} />
          <SelectField id="catalog-filter" label={t("skill_any_state")} compact width={168} value={m.status()}
            options={m.statuses()} onChange={(value) => m.filter("status", value)} />
          <If when={!!m.query() || m.source() !== "all" || m.status() !== "all"}>
            <IconButton id="catalog-reset" icon="close" label={t("clear_search_b6f00afa")} onPress={() => m.filter("all")} />
          </If>
        </View>
      </If>
      <If when={showing()}>
        <View role="button" testID="skill-back" focusable accessible accessibilityLabel={t("skill_list_back")}
          ref={(node) => { back = node }} onPress={() => navigate()}
          class="h-9 flex-row items-center gap-2 rounded-lg px-2 hover:bg-accent focus:bg-accent">
          <Icon name="arrowLeft" /><Text class={title}>{t("skill_list_back")}</Text>
        </View>
      </If>
      <View class={compact() ? "gap-3" : "flex-row items-start gap-4"}>
        <If when={!showing()}>
          <Scroll class={compact() ? "w-full" : "w-[238px]"} style={{ maxHeight: Math.max(204, windowSize().height - 316) }}>
            <View class="gap-1">
              <If when={!m.loading() && !listed().length}>
                <Text testID="catalog-empty" class={muted}>{t("no_matches_7a54f3fc")}</Text>
              </If>
              <Each of={listed()} key={(item) => item.id}>
                {(item, index) => (
                  <View testID={"catalog-card-" + index()} ref={(node) => { rows.set(item().id, node) }}
                    role="button" accessible focusable accessibilityLabel={safe(item().name) + " · " + safe(item().id)}
                    accessibilityState={{ selected: m.current()?.id === item().id }}
                    onFocus={() => { focusedRow = item().id }}
                    onBlur={() => { if (focusedRow === item().id) focusedRow = undefined }}
                    onPress={() => navigate(item().id)}
                    class={"gap-1 rounded-xl p-3 hover:bg-accent focus:bg-accent " + (m.current()?.id === item().id ? "bg-muted" : "")}>
                    <Text class={title}>{safe(item().name)}</Text>
                    <Text class="truncate text-xs text-muted-foreground">{source(item()) + " · " + safe(item().id)}</Text>
                    <Text class="text-xs text-muted-foreground">{state(m, item())}</Text>
                  </View>
                )}
              </Each>
              <If when={m.filtered().length > m.limit()}>
                <Button id="catalog-more" label={t("project_work_more")} onPress={() => m.limit.update((value) => value + 20)} />
              </If>
            </View>
          </Scroll>
        </If>
        <If when={!compact() || showing()}>
          <Each of={m.current() ? [m.current()!] : []} key={(item) => item.id}>
            {(item) => <SkillDetail manager={m} skill={item()} page={props} />}
          </Each>
          <If when={!m.current() && !m.loading()}><Text class={muted}>{t("skill_empty_detail")}</Text></If>
        </If>
      </View>
      <If when={!!m.pending()}>
        <Modal title={safe(m.pending()?.skill.name)} description={safe(m.pending()?.skill.id) + "\n" + catalog("skillChange")}
          action={t(m.pending()?.enabled ? "enable_action" : "disable_4e6fd0e2")} disabled={m.busy()}
          cancel={() => m.pending.set(null)} confirm={() => void m.confirm()} />
      </If>
      <If when={!!m.replacement()}>
        <Modal title={t("skill_replace_title")} action={t("skill_replace_confirm")} disabled={m.busy()}
          description={t("skill_replace_body").replace("{{previous}}", () => previous())
            .replace("{{next}}", () => safe(m.replacement()?.skill.name) + " · " + safe(m.replacement()?.skill.id))}
          cancel={() => m.replacement.set(null)} confirm={() => {
            const target = m.replacement()
            if (target) void m.apply(target.skill, target)
          }} />
      </If>
    </View>
  )
}
