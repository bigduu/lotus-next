import { Show } from "solid-js"
import { cn } from "@/lib/utils"

const faces = [
  ["#e6efff", "#90bbff", "#264467"],
  ["#eeeafb", "#bca8fa", "#403563"],
  ["#dff3f0", "#7dd7c6", "#194e4b"],
  ["#fcebdc", "#fdb671", "#653f2d"],
  ["#fbe6e9", "#fb9aaa", "#6b3540"],
]

// Use the public actor ID, so live reordering, renames and filtering don't change a face.
function faceIndex(id: string) {
  let hash = 0
  for (let i = 0; i < id.length; i++) hash = (Math.imul(hash, 31) + id.charCodeAt(i)) >>> 0
  return hash % faces.length
}

export const actorColor = (id: string) => faces[faceIndex(id)][1]

export function ActorAvatar(props: { id: string; root?: boolean; class?: string }) {
  const index = () => faceIndex(props.id)
  const palette = () => faces[index()]
  return (
    <span aria-hidden="true" class={cn("subagent-avatar grid size-9 shrink-0 place-items-center", props.class)}
      style={{ background: props.root ? "#0c7967" : `color-mix(in srgb, ${palette()[0]} var(--avatar-tint, 100%), var(--background))` }}>
      <Show when={!props.root} fallback={
        <svg width="75%" height="75%" viewBox="0 0 32 32" fill="none" stroke="white" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">
          <path d="M10.5 21c-2.4 1.7-5.7.7-7-1.8-1.5-2.8-.3-5.9 2.3-7.2-.4-3 1.8-5.6 4.8-5.3a5.8 5.8 0 0 1 10.8 0c3-.3 5.2 2.3 4.8 5.3 2.6 1.3 3.8 4.4 2.3 7.2-1.3 2.5-4.6 3.5-7 1.8" />
          <path d="M16 6.5c-2.6 2.7-2.6 5.2 0 7.5 2.6-2.3 2.6-4.8 0-7.5ZM7.5 12.5c.3 4.3 2.6 6.3 6.4 5.5-.6-3.7-2.8-5.5-6.4-5.5ZM24.5 12.5c-.3 4.3-2.6 6.3-6.4 5.5.6-3.7 2.8-5.5 6.4-5.5Z" />
          <path d="M16 14v8c0 3.2-2.2 5.7-5.5 6.5M16 22c0 3.2 2.2 5.7 5.5 6.5M11 15.5l5 6 5-6M6 29.5c6.7-2 13.3-2 20 0" />
        </svg>
      }>
        <svg width="85%" height="85%" viewBox="0 0 36 36" fill={palette()[1]} stroke-linecap="round" stroke-linejoin="round"
          stroke={palette()[2]} stroke-width="1.6">
          <Show when={index() === 0}>
            <path d="M18 11V6m-4 0h8" stroke-width="2.5" /><path d="M4 20H2v5h2m28-5h2v5h-2" />
          </Show>
          <Show when={index() === 1}><path d="M8 14L6.5 6.5Q6.1 4 8 5l7.5 6M28 14l1.5-7.5Q29.9 4 28 5L20 11" /></Show>
          <Show when={index() === 2}><path d="M18 12V8M18 8C12 9 11 5 11 4c4 0 7 1 7 4ZM18 8c1-4 5-5 7-4-1 3-3 5-7 4Z" /></Show>
          <Show when={index() === 3}>
            <circle cx="18" cy="5.5" r="2.2" /><path d="M18 8v4M5 20Q1 20 2 25L6 26M31 20Q35 20 34 25L30 26" />
          </Show>
          <Show when={index() === 4}>
            <path d="M12 13l-2-5m14 5 2-5" /><circle cx="9.5" cy="6.4" r="1.6" /><circle cx="26.5" cy="6.4" r="1.6" />
          </Show>
          <rect x="4.7" y="10.1" width="26.6" height="20.3" rx={index() === 2 ? 10 : 8} />
          <path d="M9 14q1.2-1.6 4-1.6h7" stroke="white" opacity=".8" stroke-width="1.65" fill="none" />
          <rect x="8" y="15.4" width="20" height="11.8" rx="5.7" fill={palette()[2]} stroke="none" />
          <path d={index() === 3 ? "M12.5 22q1-4 3 0m5 0q1-4 3 0" : "M14 20v2.7M22 20v2.7"} stroke="white" stroke-width="2.2" fill="none" />
        </svg>
      </Show>
    </span>
  )
}
