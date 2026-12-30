import { cn } from "@/lib/utils"

// A literal alpha keeps the draft visible on webviews without color-mix().
export function DropHint(props: { label: string; inset?: boolean }) {
  return (
    <div class={cn("pointer-events-none absolute inset-0 z-[60] flex items-center justify-center rounded-2xl border-2 border-dashed border-primary bg-black/5 text-sm font-medium text-foreground dark:bg-white/5",
      props.inset && "m-3")}>
      <span class="chat-arrival rounded-lg bg-background px-3 py-2 shadow-sm">{props.label}</span>
    </div>
  )
}
