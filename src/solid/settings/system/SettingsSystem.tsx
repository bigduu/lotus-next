import { createEffect, createSignal, For, Show, useContext } from "solid-js"
import { experienceModeStore } from "@shared/store/experienceModeState"
import { createUiText } from "../../shell/uiText"
import { createStoreSelector } from "../../state/createStoreSelector"
import { Button } from "../../ui/button"
import { Skeleton } from "../../ui/skeleton"
import { focusTask, SettingsTasks, TaskLink } from "../SettingsTasks"
import { AccessPasswordSettings } from "./AccessPasswordSettings"
import { createSystemConfig } from "./createSystemConfig"
import { AppMaintenanceSettings, SessionMaintenanceSettings } from "./MaintenanceSettings"
import { ProjectScanSettings } from "./ProjectScanSettings"
import { ContextManagementSettings, ImageHookSettings, MemorySettings, ProxySettings, SubagentSettings, ToolSettings } from "./RuntimeConfigSections"
import { TailscaleSettings } from "./TailscaleSettings"
import { WorkSettings } from "./WorkSettings"

export function SettingsSystem(props: { ownerAccess: boolean }) {
  const text = createUiText()
  const advanced = createStoreSelector(experienceModeStore, (state) => state.isAdvanced)
  const system = createSystemConfig(() => props.ownerAccess)
  const [passwordRevision, setPasswordRevision] = createSignal(0)
  const tasks = useContext(SettingsTasks)
  const labels = {
    run: () => text("settings_run"),
    images: () => text("settings_image_fallback"),
    dream: () => "Auto Dream",
    access: () => text("settings_server_access"),
    maintenance: () => text("settings_maintenance"),
  }
  type Group = keyof typeof labels
  const headings: Partial<Record<Group, HTMLElement>> = {}
  const heading = (group: Group) => (
    <div class="flex flex-wrap items-baseline justify-between gap-x-3 pt-3">
      <h3 class="text-base font-semibold" tabindex={-1} ref={(node) => {
        headings[group] = node
        if (group === "images" || group === "dream") tasks?.arrive(group, node)
      }}>{labels[group]()}</h3>
      <Show when={group === "images"}><TaskLink task="vision" /></Show>
      <Show when={group === "dream"}><TaskLink task="memory" /></Show>
    </div>
  )
  // The async config inserts the runtime groups above Access. Wait for its first layout.
  createEffect(() => !!system.config() || !!system.loadError(), (ready) => {
    if (ready && headings.access) tasks?.arrive("access", headings.access)
  })
  const workFlags = () => {
    const flags = system.config()?.features
    if (typeof flags?.ticket_mutation !== "boolean" || typeof flags.ticket_dispatch !== "boolean") return null
    return { ...flags, ticket_mutation: flags.ticket_mutation, ticket_dispatch: flags.ticket_dispatch }
  }

  const groups = (): Group[] => {
    if (advanced() && system.config()) return ["run", "images", "dream", "access", "maintenance"]
    return workFlags() ? ["run", "access", "maintenance"] : ["access", "maintenance"]
  }
  return (
    <div class="space-y-3">
      <Show when={props.ownerAccess}>
        <Show when={system.loading()}>
          <div role="status" aria-label={text("loading_4927a53b")} class="space-y-3">
            <Skeleton class="h-24 w-full rounded-lg" />
            <Skeleton class="h-24 w-full rounded-lg" />
            <Skeleton class="h-24 w-full rounded-lg" />
          </div>
        </Show>
        <Show when={system.invalid().length}>
          <p role="alert" class="text-sm text-destructive">{system.invalid().join(", ")} · {text("settings_invalid_file")}</p>
        </Show>
        <Show when={system.conflict()}>
          <Button size="sm" variant="secondary" onClick={() => { void system.reload(true) }}>{text("settings_discard_reload")}</Button>
        </Show>
        <Show when={system.loadError()}>{(error) => (
          <section class="space-y-2 py-3">
            <p role="alert" class="text-xs text-destructive">{text("could_not_load_configuration_395e6a71")}{error()}</p>
            <Button size="sm" variant="secondary" data-settings-task-recovery="" onClick={() => { void system.reload() }}>{text("retry_b8784c8d")}</Button>
          </section>
        )}</Show>
        <div class="flex flex-wrap gap-2">
          <For each={groups()}>{(group) =>
            <button type="button" class="rounded-md px-3 py-1.5 text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
              onClick={() => { const node = headings[group]; if (node) focusTask(node) }}>{labels[group]()}</button>
          }</For>
        </div>
        <Show when={groups().includes("run")}>{heading("run")}</Show>
        <Show when={workFlags()}>{(flags) => (
          <>
            <WorkSettings flags={flags()} saveSection={system.saveSection} />
            <ProjectScanSettings />
          </>
        )}</Show>
        <Show when={advanced() && system.config()}>{(config) => (
          <>
            <ContextManagementSettings config={config()} saveSection={system.saveSection} />
            <SubagentSettings config={config()} saveSection={system.saveSection} />
            <ToolSettings config={config()} saveSection={system.saveSection} />
            {heading("images")}
            <ImageHookSettings config={config()} saveSection={system.saveSection} />
            {heading("dream")}
            <MemorySettings config={config()} saveSection={system.saveSection} />
          </>
        )}</Show>
        {heading("access")}
        <Show when={advanced() && system.config()}>{(config) =>
          <ProxySettings config={config()} saveSection={system.saveSection} />
        }</Show>
        <TailscaleSettings passwordRevision={passwordRevision()} />
        <AccessPasswordSettings configReady={!!system.config() && !system.loading()} saveSection={system.saveSection}
          onChange={() => setPasswordRevision((previous) => previous + 1)} />
        {heading("maintenance")}
        <p class="text-sm text-muted-foreground">{text("settings_server_sessions")}</p>
        <SessionMaintenanceSettings advanced={advanced()} />
        <p class="text-sm text-muted-foreground">{text("settings_device_reset")}</p>
      </Show>
      <AppMaintenanceSettings ownerAccess={props.ownerAccess} />
    </div>
  )
}
