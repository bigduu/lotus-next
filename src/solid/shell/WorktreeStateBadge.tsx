import { CircleHelp, FolderGit2, GitBranch, GitMerge, GitCommitHorizontal } from "@lucide/solid"
import { Match, Show, Switch } from "solid-js"
import type { CheckoutMergeState } from "@/lib/worktreeMergeState"
import { cn } from "@/lib/utils"
import { createUiText } from "./uiText"

export function worktreeStateLabel(merge: CheckoutMergeState, text: ReturnType<typeof createUiText>) {
  const state = merge.state === "primary" ? merge.reason ?? "primary" : merge.state
  return text(`worktree_state_${state}`, { base: merge.baseRef || text("worktree_state_base") })
}

export function WorktreeStateBadge(props: { id: string; merge: CheckoutMergeState; running: boolean }) {
  const text = createUiText()
  const merged = () => props.merge.state === "merged"
  const working = () => props.merge.state === "in_progress"
  const tone = () => merged() ? "text-primary" : working() ? "text-amber-500" : "text-muted-foreground"
  const label = () => worktreeStateLabel(props.merge, text)

  return (
    <span id={props.id} role="img" aria-label={label()} title={label()} data-worktree-state={props.merge.state}
      class={`relative flex size-4 shrink-0 items-center justify-center ${tone()}`}>
      <Switch fallback={<GitBranch class="size-3.5" aria-hidden="true" />}>
        <Match when={merged()}><GitMerge class="size-3.5" aria-hidden="true" /></Match>
        <Match when={props.merge.state === "unknown"}><CircleHelp class="size-3.5" aria-hidden="true" /></Match>
        <Match when={props.merge.reason === "main_checkout"}><FolderGit2 class="size-3.5" aria-hidden="true" /></Match>
        <Match when={props.merge.reason === "base_tip"}><GitCommitHorizontal class="size-3.5" aria-hidden="true" /></Match>
      </Switch>
      <Show when={working()}>
        <span aria-hidden="true" class={cn("absolute right-0 top-0 size-1 rounded-full bg-amber-500",
          props.running && "animate-pulse")} />
      </Show>
    </span>
  )
}
