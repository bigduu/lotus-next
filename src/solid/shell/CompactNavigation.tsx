import { Bot, FolderClosed, Search, Settings, SquarePen } from "@lucide/solid"
import { BrandMark } from "../ui/brand-mark"
import { Button } from "../ui/button"
import { createUiText } from "./uiText"

export function CompactNavigation(props: {
  ready: boolean
  onExpand: () => void
  onNew: () => void
  onSearch: (opener: HTMLButtonElement) => void
  onProjects: (opener: HTMLButtonElement) => void
  assistantTitle?: string
  assistantActive?: boolean
  onSupervisor: () => void
  onSettings: (opener: HTMLButtonElement) => void
}) {
  const text = createUiText()
  const assistant = () => props.assistantTitle || text("personal_bot_title")
  return (
    <nav data-compact-navigation="" class="flex h-full flex-col items-center gap-3 border-e bg-sidebar py-3">
      <Button variant="ghost" size="icon" aria-label={text("sidebar_expand_navigation")}
        title={text("sidebar_expand_navigation")} onClick={props.onExpand}>
        <BrandMark class="size-7 text-(--workspace-accent)" />
      </Button>
      <Button variant="ghost" size="icon" title={text("new_session_58e21b87")} aria-label={text("new_session_58e21b87")}
        class="mt-1 bg-(--workspace-tint) text-(--workspace-accent)" onClick={props.onNew}>
        <SquarePen />
      </Button>
      <Button variant="ghost" size="icon" title={text("search_sessions_feb95554")} aria-label={text("search_sessions_feb95554")}
        onClick={event => props.onSearch(event.currentTarget)}><Search /></Button>
      <Button variant="ghost" size="icon" title={text("manage_projects_302f96cf")} aria-label={text("manage_projects_302f96cf")}
        onClick={event => props.onProjects(event.currentTarget)}><FolderClosed /></Button>
      <Button variant="ghost" size="icon" title={assistant()} aria-label={assistant()}
        aria-current={props.assistantActive ? "page" : undefined}
        class={props.assistantActive ? "bg-(--workspace-tint) text-(--workspace-accent)" : undefined}
        onClick={props.onSupervisor} disabled={!props.ready}><Bot /></Button>
      <Button variant="ghost" size="icon" title={text("system_settings_68ea5dd4")} aria-label={text("system_settings_68ea5dd4")}
        class="mt-auto" onClick={event => props.onSettings(event.currentTarget)}><Settings /></Button>
    </nav>
  )
}
