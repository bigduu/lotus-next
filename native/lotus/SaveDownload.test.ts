import { expect, test } from "nsh/test"
import { saveDownload } from "./saveDownload"

const directory = "/home/Downloads"
const file = {
  name: "chat.md",
  title: "Export",
  data: "notes",
  format: { name: "Markdown", extension: "md" },
}

function fake(path: string | null) {
  const writes: Array<[string, string | Uint8Array]> = []
  const panel = {
    directory,
    choose: async () => path,
    write: async (to: string, data: string | Uint8Array) => {
      writes.push([to, data])
    },
  }
  return { panel, writes }
}

test("exports preserve the user's chosen name and filter, and validate after the dialog", async () => {
  const path = directory + "/月报/saved.MD"
  const { panel, writes } = fake(path)
  let picked = false
  const ok = await saveDownload(
    { ...file, valid: () => picked },
    {
      ...panel,
      choose: async (options) => {
        expect(options).toEqual({
          fileName: file.name,
          directory,
          title: file.title,
          filters: [{ name: "Markdown", extensions: ["md"] }],
        })
        picked = true
        return path
      },
    },
  )
  expect(ok).toBe(true)
  expect(writes).toEqual([[path, "notes"]])
})

test("cancelling a save panel skips permission refresh and file creation", async () => {
  const { panel, writes } = fake(null)
  let checked = false
  expect(await saveDownload({ ...file, valid: () => (checked = true) }, panel)).toBe(false)
  expect(checked).toBe(false)
  expect(writes.length).toBe(0)
})

test("a changed session or rejected owner check stops the save", async () => {
  for (const valid of [async () => false, async () => { throw Error("owner changed") }]) {
    const { panel, writes } = fake(directory + "/saved.md")
    const failed = await saveDownload({ ...file, valid }, panel).then(() => false, () => true)
    expect(failed).toBe(true)
    expect(writes.length).toBe(0)
  }
})

test("only the selected Downloads file with the requested format can be written", async () => {
  for (const suffix of ["-other/x.md", "/a/../b.md", "/./x.md", "//x.md", "/x.md.pdf", "/", "/\0.md"]) {
    const { panel, writes } = fake(directory + suffix)
    const failed = await saveDownload(file, panel).then(() => false, () => true)
    expect(failed).toBe(true)
    expect(writes.length).toBe(0)
  }
})

test("project artifacts preserve bytes and do not impose a document format", async () => {
  const path = directory + "/archive.zip"
  const data = new Uint8Array([0, 127, 255])
  const { panel, writes } = fake(path)
  const ok = await saveDownload({ name: "archive.zip", title: "Save artifact", data, valid: async () => true }, panel)
  expect(ok).toBe(true)
  expect(writes.length).toBe(1)
  expect(writes[0][0]).toBe(path)
  expect(writes[0][1]).toBe(data)
})
