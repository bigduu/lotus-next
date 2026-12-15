import { Archive, FolderClosed, MoreHorizontal, Pencil, Trash2, UsersRound } from "@lucide/solid"
import { Show } from "solid-js"
import type { DiscussionBinding } from "@services/discussions"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../ui/dropdown-menu"
import type { createSidebarContextMenu } from "./createSidebarContextMenu"
import { createUiText } from "./uiText"

export type DiscussionRequest =
  | { action: "archives" }
  | { action: "rename" | "delete" | "archive"; binding: DiscussionBinding }
  | { action: "move"; binding: DiscussionBinding; drop?: { projectId: string; sectionId: string | null } }

export type DiscussionActions = {
  manage: (request: DiscussionRequest) => void
  canMove: (binding: DiscussionBinding) => boolean
}

export function DiscussionMenu(props: {
  binding: DiscussionBinding
  context?: ReturnType<typeof createSidebarContextMenu>
  actions?: DiscussionActions
  onMembers: () => void
  disabled?: boolean
}) {
  const text = createUiText()
  let membersRequested = false
  const onMenuClosed = () => {
    props.context?.restoreFocus()
    if (!membersRequested) return
    membersRequested = false
    // The dropdown focuses its trigger after this callback. Give the roster
    // focus only once that restoration (including the context origin) is done.
    queueMicrotask(props.onMembers)
  }
  const label = () => text("discussion_manage_actions") + " · " + props.binding.title
  return <DropdownMenu open={props.context?.open()} onOpenChange={props.context?.setOpen}>
    <DropdownMenuTrigger ref={(element: HTMLButtonElement) => props.context?.triggerRef(element)} aria-label={label()} title={label()} disabled={props.disabled}
      class="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground">
      <MoreHorizontal class="size-4" aria-hidden="true" />
    </DropdownMenuTrigger>
    <DropdownMenuContent onCloseAutoFocus={onMenuClosed}>
      <DropdownMenuItem onSelect={() => { membersRequested = true }}>
        <UsersRound />{text("discussion_members")}
      </DropdownMenuItem>
      <Show when={props.binding.revision !== undefined && props.actions}>{actions => <>
        <DropdownMenuItem onSelect={() => actions().manage({ action: "rename", binding: props.binding })}>
          <Pencil />{text("discussion_manage_rename")}
        </DropdownMenuItem>
        <Show when={actions().canMove(props.binding)}>
          <DropdownMenuItem onSelect={() => actions().manage({ action: "move", binding: props.binding })}>
            <FolderClosed />{text("sidebar_move_to_section")}
          </DropdownMenuItem>
        </Show>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => actions().manage({ action: "archive", binding: props.binding })}>
          <Archive />{text("discussion_manage_archive")}
        </DropdownMenuItem>
        <DropdownMenuItem class="text-destructive" onSelect={() => actions().manage({ action: "delete", binding: props.binding })}>
          <Trash2 />{text("discussion_manage_delete")}
        </DropdownMenuItem>
      </>}</Show>
    </DropdownMenuContent>
  </DropdownMenu>
}
