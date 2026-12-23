import { expect, it } from "vitest"
import { readActivity } from "./activity"

const data = { requests: 2, replacements: 4, restored_text: 9, restored_tool_arguments: 1, by_category: { MANUAL: 1, PATH: 3 } }

it("keeps known counters only, including multiple uses of the same label", () => {
  const activity = readActivity({ ...data, original: "unexpected", by_category: { ...data.by_category, EMAIL: 0, unexpected: 5 } })
  expect(activity).toEqual({
    requests: 2, replacements: 4, restored_text: 9, restored_tool_arguments: 1,
    breakdown: [{ label: "mask_cat_path", n: 3 }, { label: "mask_cat_manual", n: 1 }],
  })
})

it("distinguishes an idle Host from missing or malformed activity", () => {
  expect(readActivity({ requests: 0, replacements: 0, restored_text: 0, restored_tool_arguments: 0, by_category: {} }))
    .toMatchObject({ requests: 0, breakdown: [] })
  for (const input of [undefined, {}, { ...data, requests: -1 }, { ...data, replacements: NaN },
    { ...data, restored_text: "9" }, { ...data, restored_tool_arguments: 1e20 },
    { ...data, by_category: [] }, { ...data, by_category: { EMAIL: "original" } }]) expect(readActivity(input)).toBeNull()
})
