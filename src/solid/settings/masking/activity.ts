import { object } from "./presets"

const categories = {
  EMAIL: "mask_cat_email", PATH: "mask_cat_path", MANUAL: "mask_cat_manual", USER: "mask_cat_username",
  CREDENTIAL: "mask_cat_credential_mode", CN_ID: "mask_cat_china_resident_id", PHONE: "mask_cat_phone",
  PERSON: "mask_cat_person", ADDRESS: "mask_cat_address",
} as const

const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0

// Only counters and known display labels may enter the view. Do not keep a raw
// snapshot, which may contain patterns or additional fields on a newer Host.
export function readActivity(value: unknown) {
  if (!object(value)) return null
  const { requests, replacements, restored_text, restored_tool_arguments, by_category } = value
  if (!count(requests) || !count(replacements) || !count(restored_text) ||
    !count(restored_tool_arguments) || !object(by_category)) return null
  const breakdown = []
  for (const [name, label] of Object.entries(categories)) {
    const n = by_category[name]
    if (n === undefined) continue
    if (!count(n)) return null
    if (n) breakdown.push({ label, n })
  }
  return { requests, replacements, restored_text, restored_tool_arguments, breakdown: breakdown.sort((a, b) => b.n - a.n) }
}

export type Activity = ReturnType<typeof readActivity>
