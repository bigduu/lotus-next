import { createEffect, createSignal, For, Show } from "solid-js"
import { ChevronLeft, CodeXml, Copy, MessageSquare, MessageSquareText, Plug } from "@lucide/solid"
import { appTools } from "@services/skill/skillImport"
import type { ManagedSkill } from "@services/skill/types"
import { copyText } from "@shared/utils/clipboard"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { Switch } from "../../ui/switch"
import { SkillIcon } from "./SkillIcon"
import { sourceKeys, statusKeys } from "./skillCatalog"

const tabs = ["skill_tab_usage", "skill_tab_instructions", "skill_tab_quality"] as const

export function SkillDetails(props: {
  skill: ManagedSkill
  outsideFilter: boolean
  enabled: boolean
  unavailable: boolean
  busy: boolean
  canApply: boolean
  attached: boolean
  onApply: () => void
  onBack: () => void
  onToggle: (enabled: boolean) => void
}) {
  const text = createUiText()
  const [tab, setTab] = createSignal<typeof tabs[number]>(tabs[0])
  const [copy, setCopy] = createSignal<"copied_8f6f8d97" | "answer_data_copy_failed">()
  const viewOnly = () => props.skill.availability === "view_only"
  const [toolNames, setToolNames] = createSignal(new Map<string, string>())
  // Canonical MCP aliases are opaque. Match live names by exact server and alias.
  // Missing or disconnected apps still show the saved references.
  createEffect(() => props.skill.appId, appId => {
    setToolNames(new Map())
    if (!appId) return
    let current = true
    void appTools(appId).then(tools => {
      if (current) setToolNames(new Map(tools.map(tool => [tool.alias, tool.label])))
    }).catch(() => {})
    return () => { current = false }
  })
  const activeTab = () => tab() === tabs[1] && !props.skill.prompt ? tabs[0] : tab()
  const copyPrompt = async () => {
    if (!props.skill.prompt) return
    try { await copyText(props.skill.prompt); setCopy("copied_8f6f8d97") }
    catch { setCopy("answer_data_copy_failed") }
  }

  return <article class="skill-detail" aria-label={props.skill.name}>
    <button type="button" class="skill-back" onClick={props.onBack}><ChevronLeft />{text("skill_list_back")}</button>
    <div class="skill-identity">
      <SkillIcon skill={props.skill} />
      <div class="min-w-0">
        <h3>{props.skill.name}</h3>
        <p class="skill-meta">
          <Show when={props.skill.appId} fallback={text(sourceKeys[props.skill.source])}><Plug />{props.skill.appId}</Show>
          <Show when={!viewOnly()}><code>/{props.skill.name}</code></Show>
        </p>
      </div>
      <Show when={!viewOnly()}>
        <Button size="sm" disabled={!props.enabled || !props.canApply || props.busy || props.unavailable} onClick={props.onApply}>
          <MessageSquare />{text(props.attached ? "skill_view_draft" : "skill_apply_chat")}
        </Button>
      </Show>
    </div>
    <Show when={props.outsideFilter}><p class="skill-warning" role="status">{text("skill_outside_filter")}</p></Show>
    <Show when={props.skill.description}><p class="skill-description">{props.skill.description}</p></Show>
    <Show when={props.skill.availability === "retained"}>
      <p class="skill-warning">{text("skill_retained_help")}</p>
    </Show>
    <Show when={!viewOnly()} fallback={<p class="skill-scope">{text("skill_view_only")} · {text("skill_read_only")}</p>}>
      <div class="skill-scope">
        <div>
          <h4>{text("skill_scope_title")}</h4>
          <p>{text(!props.enabled ? "skill_scope_off" : props.canApply ? "skill_scope_on" : "skill_apply_unavailable")}</p>
        </div>
        <span data-on={props.enabled ? "true" : "false"}>{text(statusKeys[props.enabled ? "enabled" : "disabled"])}</span>
        <Switch checked={props.enabled} disabled={props.unavailable} readOnly={props.busy}
          class={props.busy ? "opacity-50" : undefined} aria-label={text("enable_57077dfa", { v0: props.skill.name })}
          onCheckedChange={props.onToggle} />
      </div>
    </Show>

    <div class="skill-tabs">
      <For each={tabs}>{key => <Show when={key !== tabs[1] || props.skill.prompt}>
        <button type="button" aria-pressed={activeTab() === key ? "true" : "false"}
          onClick={() => { setTab(key); setCopy(undefined) }}>{text(key)}</button>
      </Show>}</For>
    </div>
    <div class="skill-reading">
      <Show when={activeTab() === tabs[0]}>
        <Show when={!viewOnly()}>
          <h4>{text("skill_usage_title")}</h4>
          <div class="skill-example"><MessageSquareText aria-hidden="true" /><span>{text("skill_usage_hint")}</span></div>
          <h4>{text("skill_import_tools")} <span class="skill-count">{props.skill.tool_refs?.length ?? 0}</span></h4>
          <div class="skill-tools">
            <For each={props.skill.tool_refs} fallback={<span>{text("skill_no_tools")}</span>}>
              {tool => <div>
                <CodeXml aria-hidden="true" />
                <code title={tool}>{toolNames().get(tool) ?? tool}</code>
                <Show when={toolNames().has(tool)}><span>{props.skill.appId}</span></Show>
              </div>}
            </For>
          </div>
        </Show>
        <dl class="skill-facts">
          <div><dt>{text("skill_import_id")}</dt><dd><code>{props.skill.id}</code></dd></div>
          <Show when={props.skill.appId}><div><dt>{text("skill_source_label")}</dt><dd>{text(sourceKeys[props.skill.source])}</dd></div></Show>
          <Show when={props.skill.license}><div><dt>{text("skill_license_label")}</dt><dd>{props.skill.license}</dd></div></Show>
          <Show when={props.skill.compatibility}><div><dt>{text("compatible_0225420a")}</dt><dd>{props.skill.compatibility}</dd></div></Show>
        </dl>
      </Show>
      <Show when={activeTab() === tabs[1]}>
        <div class="flex items-center justify-end gap-2">
          <span role="status" class="text-xs">{copy() ? text(copy()!) : ""}</span>
          <Button variant="outline" size="sm" onClick={() => void copyPrompt()}><Copy />{text("copy_63d90d97")}</Button>
        </div>
        <pre>{props.skill.prompt}</pre>
      </Show>
      <Show when={activeTab() === tabs[2]}>
        <h4>{props.skill.score === null ? text("skill_unrated") : text("skill_quality_score", { v0: props.skill.score })}</h4>
        <p>{text("skill_quality_help")}</p>
        <Show when={props.skill.suggestions.length}>
          <details class="settings-disclosure mt-4">
            <summary>{text("skill_suggestions")}</summary>
            <ul class="list-disc space-y-2 ps-5">
              <For each={props.skill.suggestions}>{item => <li>
                <Show when={item.location}><strong class="me-2">{item.location}</strong></Show>{item.message}
              </li>}</For>
            </ul>
          </details>
        </Show>
      </Show>
    </div>
  </article>
}
