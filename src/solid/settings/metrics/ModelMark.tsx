import { Box } from "@lucide/solid"
import { Show } from "solid-js"
import { ProviderMark } from "../ProviderArt"

const families: [RegExp, string][] = [
  [/^(gpt|chatgpt|o[134](?:-|$)|codex)/, "openai"],
  [/^claude/, "anthropic"],
  [/^gemini/, "gemini"],
  [/^deepseek/, "deepseek"],
  [/^qwen/, "qwen"],
  [/^kimi/, "kimi"],
  [/^glm/, "zhipu"],
  [/^minimax/, "minimax"],
]

export function ModelMark(props: { model: string; size?: number }) {
  const family = () => {
    const name = props.model.split("/").at(-1)?.toLowerCase() ?? ""
    return families.find(([pattern]) => pattern.test(name))?.[1]
  }
  return <Show when={family()} fallback={<Box aria-hidden="true" size={props.size ?? 18} class="shrink-0 text-muted-foreground" />}>
    {(type) => <ProviderMark type={type()} size={props.size ?? 18} />}
  </Show>
}
