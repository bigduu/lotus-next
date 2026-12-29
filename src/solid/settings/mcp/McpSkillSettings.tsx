import { createSignal, createUniqueId, For, Show } from "solid-js"
import { BookOpen, ChevronRight } from "@lucide/solid"
import type { McpServer } from "@services/mcp"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { Switch } from "../../ui/switch"
import { ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogTitle } from "../../ui/responsive-dialog"
import { McpAppIcon } from "./McpAppIcon"
import { createSkillOverMcp } from "./skillOverMcp"

export function McpSkillSettings(props: { servers: McpServer[]; locked: boolean }) {
  const skills = createSkillOverMcp()
  const text = createUiText()
  const helpId = createUniqueId()
  const [open, setOpen] = createSignal(false)
  const locked = () => props.locked || skills.busy() || skills.failed()
  let trigger: HTMLButtonElement | undefined
  const failure = () => <Show when={skills.failed()}>
    <div class="flex items-center justify-between gap-3 text-xs text-destructive" role="alert">
      {text("mcp_skill_error")}
      <Button size="sm" variant="ghost" onClick={() => void skills.refresh()}>{text("refresh_mcp_list_7e60055b")}</Button>
    </div>
  </Show>
  return <>
    <Show when={!open()}>{failure()}</Show>
    <Show when={skills.mode()}>{(mode) => <>
      <button ref={(node) => { trigger = node }} type="button" class="mcp-skills" aria-label={text("mcp_skills_manage")}
        onClick={() => setOpen(true)}>
        <span class="mcp-icon"><BookOpen aria-hidden="true" /></span>
        <span class="mcp-skill-title">Skill over MCP</span>
        <span class="mcp-skill-text">{text("mcp_skill_summary")}</span>
        <span class="mcp-skill-link">
          {mode().enabled ? text("mcp_skill_count", { total: mode().servers.length }) : text("mcp_disabled")}
          <span>{text("mcp_manage")}</span><ChevronRight class="size-4" aria-hidden="true" />
        </span>
      </button>
      <Show when={open()}>
        <ResponsiveDialog open onOpenChange={setOpen}>
          <ResponsiveDialogContent class="p-5 sm:max-w-lg" onCloseAutoFocus={(event: Event) => { event.preventDefault(); trigger?.focus() }}>
            <ResponsiveDialogTitle>Skill over MCP</ResponsiveDialogTitle>
            <div class="mt-5 space-y-3 overflow-y-auto">
              <div class="flex items-center justify-between gap-4">
                <span class="settings-field-label">{text("mcp_skill_use")}</span>
                <Switch checked={mode().enabled} aria-label="Skill over MCP" aria-describedby={helpId}
                  disabled={locked()} onCheckedChange={(value) => void skills.update(value)} />
              </div>
              <p id={helpId} class="settings-help">{text("mcp_skill_help")}</p>
              {failure()}
              <ul class="divide-y border-t">
                <For each={props.servers} keyed={(app: McpServer) => app.id}>{(app) => {
                  const selected = () => mode().servers.includes(app().id)
                  const name = () => app().name || app().id
                  return <li class="flex items-center gap-3 py-3">
                    <McpAppIcon server={app()} />
                    <span class="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">{name()}
                      <Show when={!mode().enabled && selected()}>
                        <span class="block text-xs text-muted-foreground">{text("mcp_skill_paused")}</span>
                      </Show>
                    </span>
                    <Switch checked={selected()} disabled={!mode().enabled || locked()}
                      aria-label={text("mcp_skill_use") + " · " + app().id}
                      onCheckedChange={(value) => void skills.update(value, app().id)} />
                  </li>
                }}</For>
              </ul>
            </div>
            <div class="mt-4 flex justify-end">
              <Button size="sm" onClick={() => setOpen(false)}>{text("done_c0b3fbff")}</Button>
            </div>
          </ResponsiveDialogContent>
        </ResponsiveDialog>
      </Show>
    </>}</Show>
  </>
}
