import { ChevronLeft, X } from "@lucide/solid"
import { createEffect, createMemo, createSignal, Errored, onSettled, Show, untrack } from "solid-js"
import { Dynamic } from "@solidjs/web"

import { isCommandComposing } from "@/lib/commandComposition"
import { createRetryableImport } from "@/runtime/createRetryableImport"
import { createUiText } from "../shell/uiText"
import { GoalButton } from "../project-goals/LazyProjectGoals"
import { Button } from "../ui/button"
import type { ProjectWorkBoard, ProjectWorkBoardProps } from "./ProjectWorkBoard"

type BoardLoader = () => Promise<{ ProjectWorkBoard: typeof ProjectWorkBoard }>
const boardUrl = "./ProjectWorkBoard.tsx"
const loadBoard = createRetryableImport<typeof import("./ProjectWorkBoard")>(
  () => import("./ProjectWorkBoard"),
  index => import(/* @vite-ignore */ `${boardUrl}?project-work-retry=${index}`),
)

interface ProjectWorkPaneProps extends Omit<ProjectWorkBoardProps, "project"> {
  project: ProjectWorkBoardProps["project"] | null
  docked: boolean
  onClose: () => void
  onGoals?: (button: HTMLElement) => void
  metadataError?: string | null
  loadBoard?: BoardLoader
}

export function ProjectWorkPane(props: ProjectWorkPaneProps) {
  const text = createUiText()
  let closeButton: HTMLButtonElement | undefined
  const [loadAttempt, setLoadAttempt] = createSignal(1)
  const [board, setBoard] = createSignal<typeof ProjectWorkBoard>()
  const [loadFailed, setLoadFailed] = createSignal(false)
  const requestedLoad = createMemo(() => props.project?.id && !board() ? loadAttempt() : 0)

  const focusClose = () => { closeButton?.focus({ preventScroll: true }) }
  onSettled(focusClose)

  createEffect(requestedLoad, (attempt) => {
    if (!attempt) return
    let current = true
    setLoadFailed(false)
    const load = untrack(() => props.loadBoard) ?? loadBoard
    void load().then((loaded) => {
      if (current) setBoard(() => loaded.ProjectWorkBoard)
    }).catch(() => {
      if (current) setLoadFailed(true)
    })
    return () => { current = false }
  })

  const retry = () => {
    // The retry button disappears while loading. Keep Escape inside the pane.
    focusClose()
    setLoadAttempt((attempt) => attempt + 1)
  }

  const loadError = () => (
    <div role="alert" class="p-4 text-sm">
      <p>{text("work_load_failed")}</p>
      <Button class="mt-2" variant="outline" onClick={retry}>{text("retry_b8784c8d")}</Button>
    </div>
  )

  return (
    <section id="project-work-pane" aria-labelledby="project-work-heading" aria-describedby="project-work-description"
      class="flex min-h-0 min-w-0 flex-1 flex-col bg-background"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented && !isCommandComposing(event)) {
          event.preventDefault()
          event.stopPropagation()
          props.onClose()
        }
      }}>
      <header class="flex min-h-14 shrink-0 items-center gap-2 border-b px-3 py-2">
        <Button ref={(element) => { closeButton = element }} type="button" size="icon" variant="ghost"
          class={props.docked ? "order-last" : undefined}
          aria-label={text(props.docked ? "project_work_close_board" : "back_to_chat_5b8ac6b1")} onClick={props.onClose}>
          <Dynamic component={props.docked ? X : ChevronLeft} class="size-4" aria-hidden="true" />
        </Button>
        <h2 id="project-work-heading" class="min-w-0 flex-1 truncate text-sm font-semibold">
          {text("project_work_board_title")}
          <Show when={props.project?.name}>{(name) => (
            <span class="font-normal text-muted-foreground" title={name()}>{` · ${name()}`}</span>
          )}</Show>
        </h2>
        <Show when={props.onGoals}>{open => <GoalButton open={open()} />}</Show>
        <p id="project-work-description" class="sr-only">{text(props.executionSession ? "project_work_bind_session" : "project_work_readonly")}</p>
      </header>
      <Show when={props.metadataError}><p role="alert" class="px-4 pt-3 text-sm text-destructive">{props.metadataError}</p></Show>
      <Show when={board()} fallback={(
        <Show when={loadFailed()} fallback={(
          <Show when={props.project || !props.metadataError}>
            <p role="status" class="p-4 text-sm text-muted-foreground" data-testid="project-work-loading">{text("project_work_loading")}</p>
          </Show>
        )}>{loadError()}</Show>
      )}>{(Board) => (
        <Show when={props.project?.id} keyed>{(_projectId) => (
          <Show when={loadAttempt()} keyed>{(_attempt) => (
            <Errored fallback={loadError}>
              <Dynamic component={Board()} project={props.project!} ownerAccess={props.ownerAccess}
                sourceSession={props.sourceSession} sourceBirth={props.sourceBirth}
                onPreviewSource={props.onPreviewSource} onReuseSource={props.onReuseSource}
                onSettings={props.onSettings} controls={props.controls} initialTicketId={props.initialTicketId} onOpenSession={props.onOpenSession} executionSession={props.executionSession} />
            </Errored>
          )}</Show>
        )}</Show>
      )}</Show>
    </section>
  )
}
