import { CircleCheck, FileText, Folder, Info, Mail, RotateCcw } from "@lucide/solid"
import { createSignal, createUniqueId, For, Show } from "solid-js"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"

const examples = [
  { name: "mask_example_reply", icon: Mail, original: "alex@example.invalid", token: "[EMAIL_f3a1…]" },
  { name: "mask_example_path", icon: Folder, original: "/Users/demo/notes.txt", token: "/Users/[PATH_9bc2…]/notes.txt" },
] as const

function Shield() {
  const id = createUniqueId()
  return <svg viewBox="0 0 64 72" width="60" height="68" aria-hidden="true">
    <defs>
      <linearGradient id={id} x1="0" y1="0" x2=".65" y2="1">
        <stop stop-color="#bdeaff" /><stop offset=".46" stop-color="#8587ff" /><stop offset="1" stop-color="#5637cf" />
      </linearGradient>
    </defs>
    <path fill={`url(#${id})`} stroke="#b5c7ff" stroke-width="1.5"
      d="M32 3Q44 10 59 13V30Q59 57 32 69Q5 57 5 30V13Q20 10 32 3Z" />
    <path fill="#3529ad" opacity=".32" d="M32 9Q42 15 54 17V30Q54 52 32 63Z" />
    <path stroke="white" opacity=".55" fill="none" d="M32 9Q42 15 54 17V30Q54 52 32 63Q10 52 10 30V17Q22 15 32 9Z" />
    <path fill="none" stroke="white" stroke-width="3" d="M25 33V28a7 7 0 0 1 14 0V33" />
    <rect fill="white" x="20" y="31" width="24" height="17" rx="4" />
    <path stroke="#6652d6" stroke-width="3.5" stroke-linecap="round" d="M32 38v4" />
  </svg>
}

export function MaskingDemo() {
  const text = createUiText()
  const [sample, setSample] = createSignal<typeof examples[number]>(examples[0])
  const [run, setRun] = createSignal(1)
  const replay = () => setRun((value) => value + 1)
  return <div class="mask-demo">
    <div class="flex items-start gap-2">
      <details class="flex-1">
        <summary class="flex cursor-pointer items-center gap-2 py-1">
          <span class="settings-subheading">{text("mask_examples")}</span>
          <Info class="size-3.5 text-muted-foreground" aria-hidden="true" />
        </summary>
        <p class="settings-help">{text("mask_example_hint")}</p>
      </details>
      <div class="mask-selector">
        <For each={examples}>{(example) =>
          <button type="button" aria-pressed={sample() === example ? "true" : "false"} onClick={() => { setSample(example); replay() }}>
            <example.icon aria-hidden="true" class="size-3.5" />{text(example.name)}
          </button>
        }</For>
      </div>
      <Button size="icon" variant="ghost" class="size-8 motion-reduce:hidden" title={text("mask_replay")}
        aria-label={text("mask_replay")} onClick={replay}><RotateCcw aria-hidden="true" /></Button>
    </div>
    <Show when={run()} keyed>{(_run) =>
      <ol class="mask-flow">
        <li>
          <div class="mask-node"><Show when={sample() === examples[0]} fallback={<FileText />}><Mail /></Show></div>
          <span>{text("mask_original")}</span>
          <code>{sample().original}</code>
        </li>
        <li>
          <div class="mask-node"><Shield /></div>
          <span>{text("mask_example_model")}</span>
          <code>{sample().token}</code>
        </li>
        <li>
          <div class="mask-node"><CircleCheck /></div>
          <span>{text("mask_example_restored")}</span>
          <code>{sample().original}</code>
        </li>
      </ol>
    }</Show>
  </div>
}
