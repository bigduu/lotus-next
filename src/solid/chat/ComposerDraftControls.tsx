import { BookText, Check, ChevronDown, FolderClosed } from "@lucide/solid"
import { createMemo, For, Show } from "solid-js"
import { appStore } from "@shared/store/appStore/state"
import { composerControlClassName } from "@/lib/composer/composerStyles"
import { createUiText } from "../shell/uiText"
import { createStoreSelector } from "../state/createStoreSelector"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu"
import { LazySearchablePicker } from "../ui/LazySearchablePicker"
import { projectPickerOption } from "../workspace/pickerOptions"

export function NewChatProjectControl(props: { projectId: string | null; onSelect: (id: string | null) => void }) {
  const text = createUiText()
  const projects = createStoreSelector(appStore, (state) => state.projects)
  const available = createStoreSelector(appStore, (state) => state.projectsAvailable)
  const options = createMemo(() => [
    { value: "", label: text("no_project_4fdaa950"), pinned: true },
    ...Object.values(projects())
      .filter((project) => project.status === "active" && project.project_path_status === "configured")
      .sort((first, second) => second.updated_at.localeCompare(first.updated_at))
      .map(projectPickerOption),
  ])
  const selected = () => props.projectId ? projects()[props.projectId] : undefined

  return <Show when={available() !== false}>
    <LazySearchablePicker includeValueInLabel label={text("select_project_682279bf")} searchLabel={text("picker_search_projects")}
      options={options()} value={props.projectId ?? ""} onSelect={(value) => props.onSelect(value || null)}
      selectedLabel={selected()?.name ?? props.projectId ?? text("no_project_4fdaa950")}
      title={selected()?.project_path ?? text("select_project_682279bf")} placement="top-start"
      triggerClass={composerControlClassName}
      leadingIcon={<FolderClosed aria-hidden="true" class="size-4 shrink-0" />} />
  </Show>
}

export function createDraftPrompt() {
  const prompts = createStoreSelector(appStore, (state) => state.systemPrompts)
  const selectedId = createStoreSelector(appStore, (state) => state.lastSelectedPromptId)
  const active = createMemo(() => prompts().find((prompt) => prompt.id === selectedId())
    ?? prompts().find((prompt) => prompt.isDefault) ?? prompts()[0])
  return { active, prompts }
}

export function NewChatPromptControl(props: { prompt: ReturnType<typeof createDraftPrompt> }) {
  const text = createUiText()
  return <Show when={props.prompt.active()}>{(prompt) =>
    <DropdownMenu placement="top-start">
      <DropdownMenuTrigger type="button" class={composerControlClassName}
        aria-label={text("system_prompt_b9068145", { v0: prompt().name })}
        title={text("system_prompt_b9068145", { v0: prompt().name })}>
        <BookText class="size-4 shrink-0" />
        <span class="truncate">{text("system_prompt_b9068145", { v0: prompt().name })}</span>
        <ChevronDown class="size-3 shrink-0 opacity-60" />
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <For each={props.prompt.prompts()} keyed={(entry) => entry.id}>{(entry) =>
          <DropdownMenuItem onSelect={() => appStore.getState().setLastSelectedPromptId(entry().id)}>
            <Show when={entry().id === prompt().id} fallback={<span class="size-3.5" />}><Check class="size-3.5" /></Show>
            <span class="truncate">{entry().name}</span>
          </DropdownMenuItem>
        }</For>
      </DropdownMenuContent>
    </DropdownMenu>
  }</Show>
}
