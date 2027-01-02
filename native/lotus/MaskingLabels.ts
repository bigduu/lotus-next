import { text, type LabelKey } from "./preferences"
import type { Preview } from "../../src/services/masking/preview"

export function mt(key: LabelKey, params: Record<string, string | number>) {
  return text(key).replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(params[name] ?? ""))
}
export const maskRoles = (roles: Preview["roles"]) => [
  mt("mask_chat_default", { model: roles?.chat ?? text("mask_target_unknown") }),
  mt("mask_vision_default", { model: roles?.vision ?? text("mask_target_unknown") }),
  text("mask_role_hint"),
].join("\n")

export function held(hold: Preview["hold"], media: boolean, strict: boolean) {
  if (hold === "unchecked_media") return text("mask_held_media")
  return text(media && !strict ? "mask_text_hold_with_image" : "mask_held")
}
export const sampleTooLong = (input: string) => input.length > 4096 || new TextEncoder().encode(input).length > 4096
