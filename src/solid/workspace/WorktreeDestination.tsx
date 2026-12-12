import { Show } from "solid-js"

import type { ProjectWorktrees, WorktreePreferences } from "@services/workspace/WorktreeService"
import { createUiText } from "../shell/uiText"
import { Button } from "../ui/button"

const originLabels = {
  global: "worktrees_root_global_default",
  project: "worktrees_root_project_default",
  unknown: "worktrees_root_saved_default",
} as const

export function effectiveWorktreeRoot(inventory?: ProjectWorktrees | null, preferences?: WorktreePreferences | null) {
  if (!inventory?.default_root) return null
  const path = inventory.default_root
  const origin = inventory.default_root_source
    ?? (preferences?.project_roots?.[inventory.project_id] === path ? "project"
      : preferences?.default_root === path ? "global" : "unknown")
  return { path, label: originLabels[origin] }
}

type EffectiveRoot = ReturnType<typeof effectiveWorktreeRoot>

function destinationPath(root: string, name: string): string | null {
  if (!root.trim() || !name.trim()) return null
  const windows = /^(?:[A-Za-z]:[\\/]|\\\\)/.test(root)
  const separator = windows && root.includes("\\") ? "\\" : "/"
  const prefix = windows ? root.replace(/[\\/]+$/, "") : root.replace(/\/+$/, "")
  return prefix + separator + name
}

export function WorktreeDefaultRoot(props: { root: EffectiveRoot }) {
  const text = createUiText()
  return <Show when={props.root} fallback={<p class="text-xs text-muted-foreground">{text("worktrees_root_no_default")}</p>}>
    {(root) => <p class="break-all text-xs text-muted-foreground">{text(root().label)} · {root().path}</p>}
  </Show>
}

export function WorktreeDestination(props: {
  root: string
  name: string
  defaultRoot: EffectiveRoot
  oneOff?: boolean
  disabled?: boolean
  onUseDefault: (path: string) => void
}) {
  const text = createUiText()
  const oneOff = () => props.oneOff ?? (props.root !== props.defaultRoot?.path)
  return <div class="space-y-1 rounded-lg bg-muted/60 p-2.5 text-xs">
    <p class="font-medium">{text("chat_worktree_target")}</p>
    <p class="break-all font-mono" data-worktree-target>{destinationPath(props.root, props.name) ?? text("chat_worktree_target_empty")}</p>
    <Show when={props.root.trim() && oneOff()}>
      <p class="text-muted-foreground">{text("worktrees_root_checkout_only")}</p>
    </Show>
    <WorktreeDefaultRoot root={props.defaultRoot} />
    <Show when={oneOff() ? props.defaultRoot : null}>
      {(root) => <Button type="button" variant="outline" size="sm" disabled={props.disabled}
        onClick={() => props.onUseDefault(root().path)}>{text("worktrees_use_default_root")}</Button>}
    </Show>
  </div>
}
