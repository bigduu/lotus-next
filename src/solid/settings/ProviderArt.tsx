import { Show } from "solid-js"
import { Cable } from "@lucide/solid"
import mountains from "@/assets/providers/mountains.svg"
import openai from "@/assets/providers/openai.svg"
import anthropic from "@/assets/providers/claude.svg"
import gemini from "@/assets/providers/gemini.svg"
import deepseek from "@/assets/providers/deepseek.svg"
import kimi from "@/assets/providers/kimi.svg"
import qwen from "@/assets/providers/qwen.svg"
import zhipu from "@/assets/providers/zhipu.svg"
import minimax from "@/assets/providers/minimax.svg"
import zai from "@/assets/providers/zai.svg"

const artwork = { openai, anthropic, gemini, deepseek, kimi, qwen, zhipu, minimax, zai }
const domains = new Map<string, keyof typeof artwork>([
  ["api.openai.com", "openai"], ["api.anthropic.com", "anthropic"], ["generativelanguage.googleapis.com", "gemini"],
  ["api.deepseek.com", "deepseek"], ["api.moonshot.cn", "kimi"], ["api.moonshot.ai", "kimi"],
  ["dashscope.aliyuncs.com", "qwen"], ["open.bigmodel.cn", "zhipu"], ["api.z.ai", "zai"],
  ["api.minimax.io", "minimax"], ["api.minimaxi.com", "minimax"],
])
const artKey = (type?: string, url?: unknown) => {
  if (typeof url === "string" && url.trim()) {
    try { return domains.get(new URL(url).hostname) } catch { return }
  }
  if (type && Object.hasOwn(artwork, type)) return type as keyof typeof artwork
}

export function ProviderMark(props: { type?: string; url?: unknown; size?: number }) {
  const brand = () => artKey(props.type, props.url)
  const size = () => props.size ?? 24
  return <Show when={brand()} fallback={<Cable aria-hidden="true" size={size()} />}>
    {(key) => <img aria-hidden="true" alt="" width={size()} height={size()} src={artwork[key()]}
      class={["zai", "openai", "kimi"].includes(key()) ? "shrink-0 provider-monochrome" : "shrink-0"} />}
  </Show>
}

export function ProviderLandscape() {
  return <img alt="" aria-hidden="true" draggable={false} src={mountains}
    class="pointer-events-none absolute inset-0 size-full select-none object-cover object-right-bottom provider-landscape" />
}
