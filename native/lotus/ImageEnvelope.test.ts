import { expect, test } from "nsh/test"
import { chatLimitBytes, exceedsChatLimit } from "../../src/lib/chatImagePolicy"
import { chatRequest, type SendOptions } from "./BambooChat"
import { fileLimit } from "./attachments"
import { fileMessage } from "./fileDraft"

const file = { name: "小结.md", parts: [{ path: "", text: 'alpha "one"\n检查' }] }
const photo = (n: number, length = 0) => ({
  id: "not-submitted-" + n,
  name: "图-" + n + ".png", type: "image/png", size: fileLimit, base64: "A".repeat(length),
})
const reference = { work_id: "w", id: "work" }
const settings: SendOptions = {
  model: { provider: "default", model: "alpha" },
  ultra: false, permission: "default", effort: "high", projectId: "project",
  skillIds: ["read"], workspacePath: "/example", prompt: "图片", images: [photo(1), photo(2)],
}
const encoded = (body: object) => new TextEncoder().encode(JSON.stringify(body)).length

for (const kind of ["first", "session", "ticket", "guidance"]) {
  test(kind + " measures the exact UTF-8 JSON body including image metadata, never its local IDs", () => {
    const existing = kind !== "first"
    const options = {
      ...settings,
      reference: kind === "ticket" ? reference : undefined,
      expectedRootMode: kind === "session" ? { birth_token: "e".repeat(64), epoch: 9, tool_authority_revision: 5 } : undefined,
    }
    const caption = '中\n"图"\\'
    const base = chatRequest(existing ? "one" : undefined, caption, "id", options)
    const body = kind === "guidance"
      ? { text: caption, mode: "after_run", id: "id", images: base.images }
      : base
    expect(JSON.stringify(body).includes("not-submitted")).toBe(false)
    const images = body.images!
    const space = chatLimitBytes - encoded(body)
    images[0].base64 = "A".repeat(Math.floor(space / 2))
    images[1].base64 = "A".repeat(space - images[0].base64.length)
    expect(exceedsChatLimit(body)).toBe(false)
    images[1].base64 += "A"
    expect(exceedsChatLimit(body)).toBe(true)
    images[1].base64 = images[1].base64.slice(0, -1)
    if ("message" in body) {
      body.message = fileMessage(caption, [file])
    } else body.text += "图"
    expect(exceedsChatLimit(body)).toBe(true)
  })
}

test("two locally permitted 10 MiB images exceed Bamboo's 25 MiB even with an empty caption", () => {
  const length = Math.ceil(fileLimit / 3) * 4
  const images = [photo(1, length), photo(2, length)]
  expect(length * 2).toBe(27962032)
  expect(exceedsChatLimit(chatRequest(undefined, "", "id", { ...settings, images }))).toBe(true)
  expect(exceedsChatLimit(chatRequest("one", "", "id", { ...settings, images: [images[0]] }))).toBe(false)
})
