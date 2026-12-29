import { createMemo, For, onCleanup, Show } from "solid-js"
import { ChevronDown, ChevronRight, Search, X } from "@lucide/solid"
import type { ManagedSkill } from "@services/skill/types"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { Input } from "../../ui/input"
import { type createSkillCatalog, type SourceFilter, sourceKeys, statusKeys } from "./skillCatalog"
import { SkillIcon } from "./SkillIcon"

const statuses = Object.keys(statusKeys) as (keyof typeof statusKeys)[]
const sources = Object.keys(sourceKeys) as (keyof typeof sourceKeys)[]

export function SkillList(props: { catalog: ReturnType<typeof createSkillCatalog>; onSelect: (skill: ManagedSkill) => void }) {
  const text = createUiText()
  const catalog = props.catalog
  const apps = createMemo(() => [...new Set(catalog.skills().flatMap(skill => skill.appId ? [skill.appId] : []))])
  let search!: HTMLInputElement
  return <div class="skill-list">
    <div class="skill-filters">
      <div class="skill-search">
        <Search aria-hidden="true" />
        <Input ref={element => { search = element }} aria-label={text("search_skills_name_description_tools_7b0a1647")}
          placeholder={text("skill_find")} value={catalog.query()}
          onInput={event => catalog.setQuery(event.currentTarget.value)} />
        <Show when={catalog.query()}>
          <button type="button" aria-label={text("clear_search_b6f00afa")} onClick={() => { catalog.setQuery(""); search.focus() }}><X /></button>
        </Show>
      </div>
      <label>
        <select aria-label={text("skill_any_state")} value={catalog.status()}
          onChange={event => catalog.setStatus(event.currentTarget.value as keyof typeof statusKeys)}>
          <For each={statuses}>{key => <option value={key}>{text(statusKeys[key])}</option>}</For>
        </select>
        <ChevronDown aria-hidden="true" />
      </label>
      <label>
        <select aria-label={text("skill_any_source")} value={catalog.source()}
          onChange={event => catalog.setSource(event.currentTarget.value as SourceFilter)}>
          <For each={sources.filter(key => key === "all" || catalog.source() === key || catalog.skills().some(skill => skill.source === key))}>
            {key => <option value={key}>{text(sourceKeys[key])}</option>}
          </For>
          <For each={apps()}>{app => <option value={`app:${app}`}>{app}</option>}</For>
        </select>
        <ChevronDown aria-hidden="true" />
      </label>
    </div>
    <ul aria-label={text("skills_99aea2f9")}>
      <For each={catalog.filtered()} keyed={(skill: ManagedSkill) => skill.id}>
        {skill => {
          let row!: HTMLButtonElement
          // Back can focus this row while its switch is still waiting for the Host.
          onCleanup(() => {
            if (document.activeElement !== row) return
            queueMicrotask(() => {
              if (document.activeElement === document.body && search.offsetWidth) search.focus()
            })
          })
          return <li>
            <button ref={element => { row = element }} type="button" class="skill-row" aria-current={catalog.current()?.id === skill().id ? "true" : "false"}
              title={skill().name} onClick={() => props.onSelect(skill())}>
              <SkillIcon skill={skill()} />
              <span class="min-w-0">
                <strong class="block truncate">{skill().name}</strong>
                <span class="skill-row-meta" data-status={catalog.state(skill())}>
                  <span>{text(statusKeys[catalog.state(skill())])}</span>
                  <span class={skill().availability === "retained" ? "truncate skill-retained" : "truncate"}>
                    {skill().availability === "retained" ? text("skill_retained") : skill().appId || text(sourceKeys[skill().source])}
                  </span>
                </span>
              </span>
              <ChevronRight class="skill-chevron" aria-hidden="true" />
            </button>
          </li>
        }}
      </For>
    </ul>
    <Show when={catalog.filtered().length === 0 && !catalog.loading() && !catalog.loadError()}>
      <div class="skill-empty">
        <Show when={catalog.skills().length} fallback={<p>{text("no_skills_yet_990d5ec7")}</p>}>
          <p>{text("no_skills_match_the_current_search_578e81dc")}</p>
          <Button variant="link" onClick={catalog.reset}>{text("ledger_clear_filter")}</Button>
        </Show>
      </div>
    </Show>

  </div>
}
