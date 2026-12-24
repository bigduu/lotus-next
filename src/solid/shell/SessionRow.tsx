import { AlertCircle, CalendarClock, Check, ShieldQuestionMark, Copy, List, MessageSquare, MoreHorizontal, Pencil, Pin, PinOff, RotateCcw, Sparkles, Trash2 } from "@lucide/solid"
import { createMemo, createSignal, createUniqueId, For, Show } from "solid-js"
import type { JSX } from "@solidjs/web"
import { hasWorkerOrigin, type ChatItem } from "@shared/types/chatMessages"
import { sessionRunTitle } from "@/lib/sessionRunTitle"
import { cn } from "@/lib/utils"
import type { CheckoutMergeState } from "@/lib/worktreeMergeState"
import { SIDEBAR_SESSION_DRAG_TYPE, type ProjectSidebarSection } from "@/lib/projectSidebarPreferences"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu"
import { failedSchedule } from "./scheduleSidebar"
import { createSidebarContextMenu } from "./createSidebarContextMenu"
import { createSessionTitleMotion } from "./createSessionTitleMotion"
import { SessionRunningIndicator } from "./SessionRunningIndicator"
import { createUiLocale, createUiText } from "./uiText"
import { WorktreeStateBadge, worktreeStateLabel } from "./WorktreeStateBadge"

const actionsButtonClass = [
  "mr-1 shrink-0 rounded p-1 text-muted-foreground outline-none feedback-motion transition-opacity",
  "hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
  "opacity-100 data-[state=open]:opacity-100 focus-within:opacity-100",
  "md:opacity-0 md:group-hover/row:opacity-100 md:group-focus-within/row:opacity-100",
].join(" ")

export function SidebarUnreadDot(props: { besideIcon?: boolean }) {
  const text = createUiText()
  return <span aria-hidden="true" title={text("new_messages_ce3b9bb1")} data-sidebar-unread-dot=""
    class={cn("size-1.5 rounded-full bg-primary", props.besideIcon && "absolute -right-0.5 -top-0.5")} />
}

export function SessionRow(props: {
  chat: ChatItem
  priority?: boolean
  shortcutProject?: string
  approval?: boolean
  pinnedRow?: "shortcut" | "home"
  active: boolean
  unread: boolean
  running?: boolean
  activityUnconfirmed?: boolean
  projectId?: string
  sectionId?: string | null
  mergeState?: CheckoutMergeState
  dragHandle?: JSX.Element
  scheduleDisclosure?: JSX.Element
  projectDragBound?: boolean
  actionsPending?: boolean
  sections?: readonly ProjectSidebarSection[]
  onMoveToCategory?: () => void
  onMoveToSection?: (sectionId: string | null) => void
  onSelect: () => void
  onRename: (title: string) => void
  onTogglePin: () => void
  onRegenerateTitle: () => void
  titleGenerating?: boolean
  onCopySessionId: () => void
  onClear: () => void
  onDelete: () => void
  selection?: { checked: boolean; toggle: () => void }
}) {
  const text = createUiText()
  const unreadId = createUniqueId()
  const runningId = createUniqueId()
  const approvalId = createUniqueId()
  const projectLabelId = createUniqueId()
  const failureId = createUniqueId()
  const checkoutId = createUniqueId()
  const [editing, setEditing] = createSignal(false)
  const [draft, setDraft] = createSignal("")
  const context = createSidebarContextMenu(() => !props.selection && !props.actionsPending)
  const [approachedActions, setApproachedActions] = createSignal(false)
  // Keep the real trigger after first use so closing motion and focus restoration can finish.
  const mountActions = createMemo<boolean>((previous) =>
    previous || approachedActions() || context.open())
  let focusedAction: HTMLButtonElement | undefined
  const actionsClass = () => cn(actionsButtonClass, props.selection && "hidden")
  const actionsStyle = () => props.active ? { opacity: "1" } : undefined
  const useTrigger = (button: HTMLButtonElement) => {
    context.triggerRef(button)
    const previous = focusedAction
    if (!previous) return
    focusedAction = undefined
    queueMicrotask(() => {
      const active = button.ownerDocument.activeElement
      if (button.isConnected && (active === previous || active === button.ownerDocument.body)) button.focus({ preventScroll: true })
    })
  }
  const locale = createUiLocale()
  const runTitle = createMemo(() => props.chat.createdByScheduleId
    ? sessionRunTitle(props.chat.title, locale(), props.chat.lastActivityAt) : undefined)
  const animateTitle = createSessionTitleMotion(() => props.chat, () => props.active)
  let dragged = false
  let categoryAfterMenu = false
  let renameAfterMenu = false

  const running = () => props.running ?? props.chat.isRunning === true
  const runFailed = () => !props.approval && !running() && (props.chat.lastRunStatus === "error" || failedSchedule(props.chat))
  const failureDetail = () => runFailed()
    ? props.chat.lastRunError?.trim() || text("session_last_run_failed_hint")
    : undefined
  const description = createMemo(() =>
    [props.shortcutProject ? projectLabelId : null, props.approval ? approvalId : null, props.unread ? unreadId : null, running() ? runningId : null, runFailed() ? failureId : null, props.mergeState ? checkoutId : null]
      .filter(Boolean).join(" ") || undefined,
  )

  const rename = () => {
    setDraft(props.chat.title)
    setEditing(true)
  }
  const onMenuCloseAutoFocus = () => {
    context.restoreFocus()
    if (categoryAfterMenu) {
      categoryAfterMenu = false
      queueMicrotask(() => props.onMoveToCategory?.())
    }
    if (renameAfterMenu) {
      renameAfterMenu = false
      queueMicrotask(rename)
    }
  }
  const commit = () => {
    if (!editing()) return
    const title = draft().trim()
    setEditing(false)
    if (title && title !== props.chat.title) props.onRename(title)
  }

  return (
    <Show when={!editing()} fallback={(
      <div class="mb-0.5 px-2 py-1">
        <input
          ref={(element) => queueMicrotask(() => {
            if (element.isConnected) {
              element.focus()
              element.select()
            }
          })}
          value={draft()}
          onInput={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.isComposing) return
            if (event.key === "Enter") commit()
            if (event.key === "Escape") {
              event.preventDefault()
              setEditing(false)
            }
          }}
          onBlur={commit}
          aria-label={text("rename_0d0cbac2")}
          class="w-full rounded-md border bg-background px-2 py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      </div>
    )}>
      <div
        role="group" aria-label={text("session_a6328025")}
        data-sidebar-session={props.priority || props.pinnedRow === "shortcut" ? undefined : props.chat.id}
        data-sidebar-pinned-session={props.pinnedRow ? props.chat.id : undefined}
        data-session-project={props.priority || props.pinnedRow === "shortcut" ? undefined : props.projectId}
        draggable={props.priority || props.pinnedRow === "shortcut" || props.selection || props.actionsPending || props.projectDragBound ? "false" : "true"}
        onPointerDown={() => { dragged = false }}
        onDragStart={(event) => {
          if (props.projectDragBound || props.selection || props.actionsPending) {
            event.preventDefault()
            return
          }
          dragged = true
          event.dataTransfer?.setData(SIDEBAR_SESSION_DRAG_TYPE, JSON.stringify({
            projectId: props.projectId ?? null,
            sessionId: props.chat.id,
          }))
          if (event.dataTransfer) event.dataTransfer.effectAllowed = "copyMove"
        }}
        onContextMenu={context.onContextMenu} onKeyDown={context.onKeyDown}
        data-current={props.active ? "" : undefined}
        class={cn(
          "sidebar-row group/row relative flex select-none items-center rounded-md feedback-motion switch-feedback hover:bg-sidebar-accent",
          props.active && "bg-sidebar-accent text-sidebar-accent-foreground",
        )}
      >
        {props.scheduleDisclosure}
        <button
          type="button"
          data-sidebar-session-open=""
          data-sidebar-session-shortcut={props.priority ? props.chat.id : undefined}
          role={props.selection ? "checkbox" : undefined}
          aria-checked={props.selection ? (props.selection.checked ? "true" : "false") : undefined}
          aria-current={!props.selection && props.active ? "page" : undefined}
          aria-describedby={description()}
          title={runTitle()?.label}
          aria-label={runTitle()?.label}
          onClick={(event) => {
            if (props.selection) {
              props.selection.toggle()
              return
            }
            if (dragged && event.detail !== 0) {
              event.preventDefault()
              return
            }
            props.onSelect()
          }}
          class={cn(
            "flex min-w-0 flex-1 items-center gap-2 py-2 pl-2 pr-1 text-left text-sm rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring",
            (props.active || props.unread) && "font-medium",
          )}
        >
          <Show when={props.selection}>{(selection) => (
            <span aria-hidden="true" class={cn("flex size-4 shrink-0 items-center justify-center rounded border",
              selection().checked && "border-primary bg-primary text-primary-foreground")}>
              <Show when={selection().checked}><Check class="size-3" /></Show>
            </span>
          )}</Show>
          <span title={props.approval ? text("sidebar_approval") : failureDetail()} data-session-run-failure={runFailed() ? "" : undefined}
            class="relative flex size-3.5 shrink-0 items-center justify-center"
            data-plain-session={!props.approval && !running() && !runFailed() && !props.chat.pinned && !props.unread && !props.chat.createdByScheduleId ? "" : undefined}>
            {props.approval ? (
              <ShieldQuestionMark aria-hidden="true" class="size-3.5 text-sidebar-foreground" />
            ) : running() ? (
              <SessionRunningIndicator unconfirmed={props.activityUnconfirmed} />
            ) : runFailed() ? (
              <AlertCircle aria-hidden="true" class="size-3.5 text-destructive" />
            ) : props.chat.pinned ? (
              <Pin class="size-3.5 text-muted-foreground" aria-hidden="true" />
            ) : props.unread ? null : props.chat.createdByScheduleId ? (
              <CalendarClock aria-hidden="true" class="size-3.5 text-muted-foreground" />
            ) : (
              <MessageSquare aria-hidden="true" class="size-3.5 text-muted-foreground" />
            )}
            <Show when={props.unread && !runFailed()}>
              <SidebarUnreadDot besideIcon={running() || props.chat.pinned} />
            </Show>
          </span>
          <span class="min-w-0 flex-1">
            <span class="flex items-center gap-1.5">
              <span ref={animateTitle} data-session-title="" class="flex-1 truncate">{runTitle()?.name || props.chat.title || text("new_session_c57c30bc")}</span>
              <Show when={hasWorkerOrigin(props.chat.kind, props.chat.parentSessionId, props.chat.workerOrigin)}>
                <span class="shrink-0 px-1 text-xs font-medium text-muted-foreground">{text("session_worker_role")}</span>
              </Show>
              <Show when={runTitle()}>{(run) => (
                <time datetime={run().datetime} class="shrink-0 text-xs font-normal tabular-nums text-muted-foreground">{run().clock}</time>
              )}</Show>
            </span>
            <Show when={props.shortcutProject}>
              <span aria-hidden="true" class="flex min-w-0 items-center gap-1 text-xs font-normal text-muted-foreground">
                <span title={props.shortcutProject} id={projectLabelId} style={{ "max-width": "60%" }} class="shrink-0 truncate">{props.shortcutProject}</span>
                <span>·</span>
                <span class="min-w-0 truncate">{text(props.approval ? "sidebar_approval_short" : running()
                  ? props.activityUnconfirmed ? "session_activity_unconfirmed" : "running_1f0eb99b"
                  : props.chat.activity === "waiting_user" ? "org_wait_user" : "sidebar_unread_short")}</span>
              </span>
            </Show>
            <Show when={props.active && props.mergeState}>{(merge) => (
              <span aria-hidden="true" class="line-clamp-2 wrap-anywhere text-xs font-normal text-muted-foreground">{worktreeStateLabel(merge(), text)}</span>
            )}</Show>
          </span>
          <Show when={!props.priority && !props.selection && !props.mergeState && !runTitle() && !runFailed()
            && (props.approval || running() || props.chat.activity === "waiting_user")}>
            <span class="sidebar-row-status" aria-hidden="true" data-waiting={props.approval || !running() ? "" : undefined}>
              {text(props.approval ? "sidebar_approval_short" : running()
                ? props.activityUnconfirmed ? "session_activity_unconfirmed" : "running_1f0eb99b" : "org_wait_user")}
            </span>
          </Show>
        </button>
        <Show when={props.approval}>
          <span id={approvalId} class="sr-only">{text("sidebar_approval")}</span>
        </Show>
        <Show when={props.unread}>
          <span id={unreadId} class="sr-only">{text("unread_messages_519491f4")}</span>
        </Show>
        <Show when={running()}>
          <span id={runningId} class="sr-only">{text(props.activityUnconfirmed ? "session_activity_unconfirmed" : "running_1f0eb99b")}</span>
        </Show>
        <Show when={runFailed()}>
          <span id={failureId} class="sr-only">{text("session_last_run_failed_hint")}</span>
        </Show>
        <Show when={props.mergeState}>{(merge) => (
          <WorktreeStateBadge id={checkoutId} merge={merge()} running={running() && !props.activityUnconfirmed} />
        )}</Show>
        <Show when={!props.selection}>{props.dragHandle}</Show>
        <Show when={mountActions()} fallback={
          <button type="button" disabled={props.actionsPending} data-slot="dropdown-menu-trigger" data-state="closed"
            aria-haspopup="menu" aria-expanded="false" aria-label={text("session_actions_e6f6d875")}
            style={actionsStyle()} class={actionsClass()}
            onPointerOver={(event) => {
              if (!props.actionsPending && event.pointerType === "mouse") setApproachedActions(true)
            }}
            onFocusIn={(event) => {
              if (!event.currentTarget.matches(":focus-visible")) return
              focusedAction = event.currentTarget
              setApproachedActions(true)
            }}
            onPointerDown={(event) => {
              if (!props.actionsPending && event.button === 0 && event.pointerType !== "touch") context.setOpen(true)
            }}
            onClick={() => context.setOpen(true)}>
            <MoreHorizontal class="size-4" />
          </button>
        }>
          <DropdownMenu open={!props.selection && context.open()} onOpenChange={context.setOpen}>
            <DropdownMenuTrigger
              ref={useTrigger} disabled={props.actionsPending}
              aria-haspopup="menu"
              aria-label={text("session_actions_e6f6d875")}
              style={actionsStyle()} class={actionsClass()}
            >
              <MoreHorizontal class="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent class="min-w-32 rounded-xl" onCloseAutoFocus={onMenuCloseAutoFocus}>
              <Show when={props.onMoveToCategory}>
                <DropdownMenuItem onSelect={() => { categoryAfterMenu = true }}><List />{text("category_move")}</DropdownMenuItem>
              </Show>
              <Show when={props.projectId && props.onMoveToSection}>
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger><List />{text("sidebar_move_to_section")}</DropdownMenuSubTrigger>
                  <DropdownMenuSubContent aria-label={text("sidebar_section_select_target")}>
                    <For each={props.sections}>{(section) => (
                      <DropdownMenuItem disabled={section.id === props.sectionId}
                        onSelect={() => props.onMoveToSection?.(section.id)}>
                        {section.id === props.sectionId ? <Check /> : <List />}{section.name}
                      </DropdownMenuItem>
                    )}</For>
                    <DropdownMenuItem disabled={props.sectionId === null} onSelect={() => props.onMoveToSection?.(null)}>
                      {props.sectionId === null ? <Check /> : <List />}{text("sidebar_no_section")}
                    </DropdownMenuItem>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              </Show>
              <Show when={!props.chat.localTextChat}>
                <DropdownMenuItem onSelect={props.onTogglePin}>
                  {props.chat.pinned ? <PinOff /> : <Pin />}
                  {props.chat.pinned ? text("unpin_c92179b7") : text("pin_173f88d2")}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => { renameAfterMenu = true }}><Pencil />{text("rename_0d0cbac2")}</DropdownMenuItem>
                <DropdownMenuItem disabled={props.titleGenerating} onSelect={props.onRegenerateTitle}>
                  <Sparkles />{text(props.titleGenerating ? "session_title_generating" : "generate_title_with_ai_f327dbdd")}
                </DropdownMenuItem>
              </Show>
              <DropdownMenuItem onSelect={props.onCopySessionId}><Copy />{text("copy_session_id_7df96a6b")}</DropdownMenuItem>
              <Show when={!props.chat.localTextChat}>
                <DropdownMenuItem variant="destructive" onSelect={props.onClear}><RotateCcw />{text("conversation_clear_action")}</DropdownMenuItem>
              </Show>
              <DropdownMenuItem variant="destructive" onSelect={props.onDelete}><Trash2 />{text("delete_2f9daa82")}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </Show>
      </div>
    </Show>
  )
}
