import { Show } from "solid-js"
import type { JSX } from "@solidjs/web"

import { backendSupports, onBackendFeatures } from "@/lib/backendFeatures"
import { worktreeService, WORKTREE_ROOT_VALIDATION_FEATURE } from "@services/workspace/WorktreeService"
import { createExternalSnapshot } from "../chat/snapshots"
import { createUiText } from "../shell/uiText"
import { Input } from "../ui/input"
import { HostFolderBrowseButton } from "./HostFolderBrowseButton"

export function WorktreeRootField(props: {
  id: string
  label: string
  value: string
  onChange: (path: string) => void
  disabled?: boolean
  required?: boolean
  placeholder?: string
  error?: string | null
  children?: JSX.Element
}) {
  const text = createUiText()
  const canBrowse = createExternalSnapshot(onBackendFeatures, () => backendSupports(WORKTREE_ROOT_VALIDATION_FEATURE))

  return <div class="space-y-1.5">
    <label for={props.id} class="text-xs font-medium">{props.label}</label>
    <div class="flex flex-wrap items-center gap-2">
      <Input id={props.id} value={props.value} required={props.required} disabled={props.disabled}
        aria-invalid={props.error ? "true" : undefined} aria-describedby={props.error ? props.id + "-error" : undefined}
        placeholder={props.placeholder} autocomplete="off" class="min-w-0 flex-1 basis-56"
        onInput={(event) => props.onChange(event.currentTarget.value)} />
      <div class="flex flex-wrap items-center gap-2 empty:hidden">
        <Show when={canBrowse()}>
          <HostFolderBrowseButton label={text("worktrees_browse")} ariaLabel={text("worktrees_browse_root", { label: props.label })}
            initialPath={props.value} selectLabel={text("worktrees_use_folder")} disabled={props.disabled}
            validate={async (path, signal) => (await worktreeService.validateRoot(path, signal)).path}
            onSelect={props.onChange} />
        </Show>
        {props.children}
      </div>
    </div>
    <Show when={props.error}><p id={props.id + "-error"} class="text-xs text-destructive">{props.error}</p></Show>
  </div>
}
