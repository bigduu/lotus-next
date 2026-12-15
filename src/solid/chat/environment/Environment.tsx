import { ChevronRight, File, FileDiff, FolderGit2, FolderKanban, Image as ImageIcon, ListFilter, Monitor } from "@lucide/solid"
import { createEffect, For, Show } from "solid-js"
import type { JSX } from "@solidjs/web"
import { isCommandComposing } from "@/lib/commandComposition"
import type { SessionPlacement } from "@services/chat/AgentService"
import type { SessionFileChangeSummary } from "@/lib/sessionFileChanges"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import type { EnvironmentController } from "./createEnvironment"
import { environmentPathName, type EnvironmentSource } from "./environmentSources"

function EnvironmentRow(props: {
  icon: JSX.Element
  label: string
  detail?: string | null
  trailing?: JSX.Element
  onClick?: () => void
  ariaLabel?: string
}) {
  const content = () => <>
    <span class="text-muted-foreground">{props.icon}</span>
    <span class="min-w-0 flex-1">
      <span class="block truncate text-sm font-medium">{props.label}</span>
      <Show when={props.detail}>
        <span class="block truncate text-xs text-muted-foreground" title={props.detail ?? undefined}>{props.detail}</span>
      </Show>
    </span>
    {props.trailing}
  </>
  return <Show when={props.onClick} fallback={<div class="flex items-center gap-3 px-3 py-2">{content()}</div>}>
    <button type="button" aria-label={props.ariaLabel}
      class="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      onClick={() => props.onClick?.()}>
      {content()}
    </button>
  </Show>
}

export function EnvironmentLauncher(props: {
  environment: EnvironmentController
  onSwitch?: () => void
  labeled?: boolean
}) {
  const text = createUiText()
  const environment = props.environment
  const label = () => text(environment.visible() ? "collapse_environment_4c6b8293" : "open_environment_052cba79")
  return <Button type="button" size={props.labeled ? "sm" : "icon"} variant="ghost"
    aria-label={label()} title={label()}
    aria-expanded={environment.visible() ? "true" : "false"} aria-controls={environment.controlsId}
    disabled={environment.disabled() && !props.onSwitch} onClick={() => (props.onSwitch ?? environment.toggle)()}>
    <ListFilter aria-hidden="true" />
    <Show when={props.labeled}>{text("environment_title")}</Show>
  </Button>
}

function SourceRow(props: {
  source: EnvironmentSource
  text: ReturnType<typeof createUiText>
  onPreviewImage: (url: string) => void
}) {
  const image = () => props.source.kind === "image" ? props.source.previewUrl : undefined
  function preview() {
    const url = image()
    if (url) props.onPreviewImage(url)
  }
  return <EnvironmentRow
    icon={<Show when={image()} fallback={props.source.kind === "image" ? <ImageIcon class="size-4" /> : <File class="size-4" />}>
      <img src={image()} alt="" class="size-8 rounded-md border object-cover" />
    </Show>}
    label={props.source.name}
    trailing={<Show when={image()}><ChevronRight class="size-4 text-muted-foreground" /></Show>}
    onClick={image() ? preview : undefined}
    ariaLabel={image() ? props.text("preview_2078e163", { v0: props.source.name }) : undefined}
  />
}

export function EnvironmentCard(props: {
  environment: EnvironmentController
  workspace?: string | null
  projectName?: string | null
  placement?: SessionPlacement | null
  changes: SessionFileChangeSummary
  sources: readonly EnvironmentSource[]
  historyStatus?: string
  subagentStatus?: JSX.Element
  hasUnreadEarlier?: boolean
  onRetryHistory?: () => void
  onReturnToWorkbench?: () => void
  onOpenReview: () => void
  onPreviewImage: (url: string) => void
}) {
  const text = createUiText()
  const environment = props.environment
  const canLoadEarlier = () => props.hasUnreadEarlier && !props.historyStatus
  const countsIncomplete = () => Boolean(props.historyStatus || props.hasUnreadEarlier)
  const workspaceLabel = () => props.workspace ? environmentPathName(props.workspace) : text("no_workspace_set_ed50070e")
  const placementLabel = () => props.placement
    ? props.placement.kind === "local" ? text("local_8a94c4a1") : props.placement.kind
    : text("execution_location_unconfirmed_64b94db6")
  const transition = () => {
    const motion = environment.floating()
      ? "opacity 200ms ease-out, transform 200ms ease-out"
      : "opacity 200ms ease-out, max-height 200ms ease-out, margin-top 200ms ease-out"
    // Let keyboard focus enter immediately on open, and finish fading before hiding on close.
    return environment.visible() ? motion : `${motion}, visibility 200ms ease-out`
  }
  let island!: HTMLDivElement
  const launcher = `button[aria-controls="${environment.controlsId}"]`

  createEffect(environment.visibleVisit, (visit) => {
    if (!visit) return
    const document = island.ownerDocument
    const currentVisitClicks = new WeakSet<MouseEvent>()
    const captureClick = (event: MouseEvent) => { currentVisitClicks.add(event) }
    const belongsToIsland = (target: EventTarget | null) =>
      target instanceof Element && (island.contains(target) || !!target.closest(launcher))
    const isOtherLayer = (target: EventTarget | null) => target instanceof Element &&
      !!target.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-slot="popover-content"], [data-slot="dialog-overlay"], [data-slot="sheet-overlay"]')
    const modalOpen = () => !!document.querySelector('[aria-modal="true"][data-state="open"]')
    const closeOnOutsideClick = (event: MouseEvent) => {
      // Session selection can restore a card before this click reaches the window.
      if (!currentVisitClicks.has(event) || environment.visibleVisit() !== visit) return
      if (environment.wide() || event.defaultPrevented || event.button !== 0 || belongsToIsland(event.target) || modalOpen()) return
      // A control may disappear before the click reaches the window.
      const path = event.composedPath()
      if (path.includes(island)) return
      const fromLayer = path.some((target) =>
        isOtherLayer(target) || (target instanceof Element &&
          target.matches('#right-workbench, [aria-controls="right-workbench"], [data-slot="settings-page"]')))
      if (!fromLayer) environment.dismiss()
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || isCommandComposing(event) || environment.visibleVisit() !== visit) return
      if (environment.wide() && !belongsToIsland(event.target)) return
      if (modalOpen() || isOtherLayer(event.target)) return
      const focusWasInside = island.contains(document.activeElement)
      event.preventDefault()
      if (focusWasInside && props.onReturnToWorkbench) {
        props.onReturnToWorkbench()
        return
      }
      environment.dismiss()
      if (focusWasInside) document.querySelector<HTMLElement>(launcher)?.focus({ preventScroll: true })
    }
    document.defaultView?.addEventListener("click", captureClick, true)
    document.defaultView?.addEventListener("click", closeOnOutsideClick)
    document.defaultView?.addEventListener("keydown", closeOnEscape)
    return () => {
      document.defaultView?.removeEventListener("click", captureClick, true)
      document.defaultView?.removeEventListener("click", closeOnOutsideClick)
      document.defaultView?.removeEventListener("keydown", closeOnEscape)
    }
  })

  // Docking can switch a closed floating card to inline. Its previous
  // max-height must never animate through the transcript while disabled.
  return <div ref={(element) => { island = element }} data-environment-floating=""
    data-placement={environment.floating() ? "floating" : "inline"} data-state={environment.visible() ? "open" : "closed"}
    hidden={environment.disabled()}
    aria-hidden={environment.visible() ? "false" : "true"} inert={!environment.visible()}
    class={`min-h-0 overflow-y-auto rounded-2xl ${environment.floating()
      ? "absolute right-3 top-3 z-30 w-80" : "relative mx-3 self-stretch"}`}
    style={{
      opacity: environment.visible() ? 1 : 0,
      transform: environment.floating() && !environment.visible() ? "translateX(0.75rem) scale(0.98)" : undefined,
      "transform-origin": "top right",
      "max-height": environment.floating() ? "calc(100% - 1.5rem)" : environment.visible() ? "min(36dvh, 16rem)" : "0px",
      "margin-top": !environment.floating() && environment.visible() ? "0.75rem" : undefined,
      visibility: environment.visible() ? "visible" : "hidden",
      "pointer-events": environment.visible() ? "auto" : "none",
      transition: transition(),
    }}>
    <section id={environment.controlsId} aria-label={text("environment_title")} data-environment-card="" tabindex={-1}
      class="w-full rounded-2xl border bg-popover p-2 text-popover-foreground shadow-lg">
      <div class="px-3 pb-2 pt-1 text-sm font-semibold">{text("environment_title")}</div>
      <EnvironmentRow icon={<FileDiff class="size-4" />} label={text("environment_changes")}
        detail={countsIncomplete() ? undefined : text("changed_files_b757f839", { v0: props.changes.fileCount, count: props.changes.fileCount })}
        trailing={<Show when={!countsIncomplete()}>
          <span class="flex shrink-0 items-center gap-1 text-xs tabular-nums">
            <span class="text-green-600 dark:text-green-400">+{props.changes.addedLines}</span>
            <span class="text-red-600 dark:text-red-400">−{props.changes.removedLines}</span>
            <ChevronRight class="size-4 text-muted-foreground" />
          </span>
        </Show>}
        onClick={() => props.onOpenReview()} />
      <Show when={props.subagentStatus}>
        <div class="space-y-1 px-3">{props.subagentStatus}</div>
      </Show>
      <EnvironmentRow icon={<Monitor class="size-4" />} label={placementLabel()} detail={props.placement?.host} />
      <EnvironmentRow icon={<FolderGit2 class="size-4" />} label={workspaceLabel()} detail={props.workspace} />
      <Show when={props.projectName}>{(name) =>
        <EnvironmentRow icon={<FolderKanban class="size-4" />} label={name()} detail={text("project_79f326be")} />
      }</Show>
      <div class="mx-2 my-2 border-t" />
      <div class="flex items-center justify-between px-3 pb-1 text-sm text-muted-foreground">
        <span>{text("environment_sources")}</span>
        <Show when={!countsIncomplete()}><span class="text-xs tabular-nums">{props.sources.length}</span></Show>
      </div>
      <Show when={props.historyStatus}>
        <p role="status" class="px-3 py-2 text-xs text-muted-foreground">{props.historyStatus}</p>
      </Show>
      <Show when={props.onRetryHistory}>
        <Button type="button" variant="ghost" size="sm" onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            const button = event.currentTarget
            if (button.ownerDocument.activeElement === button) {
              button.closest("section")?.focus({ preventScroll: true })
            }
            props.onRetryHistory?.()
          }}>{text("retry_b8784c8d")}</Button>
      </Show>
      <Show when={canLoadEarlier()}>
        <Button type="button" variant="ghost" size="sm" onClick={environment.loadEarlier}>{text("load_earlier_sources")}</Button>
      </Show>
      <Show when={props.sources.length} fallback={<Show when={!countsIncomplete()}>
        <div class="px-3 py-2 text-xs text-muted-foreground">{text("this_session_has_no_source_files_yet_b1b2a050")}</div>
      </Show>}>
        <div class="space-y-0.5">
          <For each={props.sources.slice(0, 5)} keyed={(source) => source.id}>
            {(source) => <SourceRow source={source()} text={text} onPreviewImage={props.onPreviewImage} />}
          </For>
        </div>
      </Show>
    </section>
  </div>
}
