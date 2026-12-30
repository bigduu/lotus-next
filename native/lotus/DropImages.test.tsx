import { test, expect, type App } from "nsh/test"
import { api, bootstrap, composerApp, knownImageRoute, root } from "./composerHarness"
import { dropHint, readPictures, splitDrop, type FileDrop } from "./DropImages"

const input = "id:message-input"
const png = new URL("./fixtures/icon.png", import.meta.url).href
const photo = "id:photo-0"
const accept = "id:insert-paths"
const note = "file:///tmp/notes.txt"
const missing = new URL("./fixtures/never-created.png", import.meta.url).href
const session = api + "sessions/one"
const owner = api + "bootstrap"
const sends = (a: App) => a.requests().filter(r => r.method === "POST" && r.url.endsWith("/api/v1/chat"))

test("a dropped local image becomes a removable attachment without inserting or sending a path", async () => {
  const a = await composerApp("one", knownImageRoute)
  await a.waitFor("text:First session")
  await a.waitUntil(() => a.enabled(input))
  await a.type(input, "hello")
  await a.dropFiles(input, [png])
  expect(a.shows(accept)).toBe(false)
  await a.waitFor(photo)
  expect(a.value(input)).toBe("hello")
  expect(sends(a).length).toBe(0)
  await a.press("id:remove-photo-0")
  expect(a.shows(photo)).toBe(false)
  expect(a.value(input)).toBe("hello")
})

test("a mixed drop sends the selected image only after separately reviewing the ordinary path", async () => {
  const a = await composerApp("one", knownImageRoute)
  await a.waitFor("text:First session")
  await a.waitUntil(() => a.enabled(input))
  await a.dropFiles(input, [note, png])
  await a.waitFor(accept)
  expect(a.enabled("id:send")).toBe(false)
  await a.press(accept)
  await a.waitUntil(() => !!a.value(input))
  expect(a.value(input)).toBe("@/tmp/notes.txt ")
  await a.waitFor(photo)
  expect(sends(a).length).toBe(0)
  await a.waitUntil(() => a.enabled("id:send"))
  await a.press("id:send")
  await a.waitUntil(() => sends(a).length === 1)
  const body = JSON.parse(sends(a)[0].body!)
  expect(body.message).toBe("@/tmp/notes.txt ")
  expect(body.images.length).toBe(1)
  expect(body.images[0].name).toBe("icon.png")
  expect(body.images[0].type).toBe("image/png")
  expect(body.images[0].base64.startsWith("iVBORw0KGgo")).toBe(true)
  expect(JSON.stringify(body).includes("/fixtures/")).toBe(false)
})

const sample = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
test("a misleading JPEG name displays and sends the actual PNG type", async () => {
  const a = await composerApp("one", knownImageRoute)
  await a.waitFor("text:First session")
  await a.waitUntil(() => a.enabled(input))
  await a.dropFiles(input, [new URL("./fixtures/actual-png.jpg", import.meta.url).href])
  await a.waitUntil(() => a.shows(photo) || a.texts().some(t => t.includes("PNG")))
  expect(a.shows(photo)).toBe(true)
  expect(a.texts()).toContain("image/png")
  expect(a.shows(accept)).toBe(false)
  await a.press(photo)
  await a.waitFor("id:image-preview")
  expect(a.texts()).toContain("actual-png.jpg (image/png)")
  await a.keyboard.press("escape")
  await a.waitUntil(() => a.enabled("id:send"))
  expect(sends(a).length).toBe(0)
  await a.press("id:send")
  await a.waitUntil(() => sends(a).length === 1)
  const item = JSON.parse(sends(a)[0].body!).images[0]
  expect(item).toEqual({ name: "actual-png.jpg", type: "image/png", size: 68, base64: sample })
})

const data = (base64: string) => Uint8Array.from(atob(base64), c => c.charCodeAt(0))
function promised(name = "shot.png", type = "image/png", bytes: Uint8Array = data(sample)): FileDrop["files"][number] {
  const file = new File([bytes], name, { type })
  return { file, type, name, size: file.size, status: "read" }
}
const contents = (files: FileDrop["files"]) => splitDrop({ files, uris: [], mimeTypes: [], links: [] }).pictures

test("only supported desktop raster names request bytes, in the order dropped", () => {
  const names = ["a.JPG", "b.Jpeg", "图%20片.png", "1.gif", "2.WebP", "3.jfif"]
  const paths = ["notes.jpg.md", "image.png/data", "design.svg"].map(n => "file:///tmp/" + n)
  const batch = splitDrop({
    uris: [...names.map(n => "file:///tmp/" + n), ...paths, "file://server/x.jpg", "file:///tmp/%2f.png",
      "file:///tmp/../x.png", "file:///tmp/invalid%00.jpg", "file:///tmp/a.jpg?x", "file:///tmp/%E2%80%AE.png"],
    mimeTypes: ["image/jpeg", "image/jpeg", "", "", "", "", "", "", "image/svg+xml"],
    files: [], links: ["https://example.org/a.jpg"],
  })
  expect(batch.references).toEqual(paths)
  expect(batch.pictures.map(p => p.name)).toEqual(names.map(decodeURIComponent))
})

test("hover identifies images, references and mixed batches from names and offered types alone", () => {
  expect(dropHint({ uris: [note], mimeTypes: ["text/plain"] })).toBe("松开以引用文件")
  expect(dropHint({ uris: [], mimeTypes: ["image/png"] })).toBe("松开以添加图片")
  expect(dropHint({ uris: [note, png], mimeTypes: [] })).toBe("松开以添加图片并引用文件")
  expect(dropHint({ uris: [], mimeTypes: [] })).toBe("")
})

test("a macOS promised screenshot uses File bytes with no URI and ignores dragged web links", async () => {
  const gif = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"
  // One black pixel, encoded as lossless WebP and grayscale JFIF.
  const webp = "UklGRhoAAABXRUJQVlA4TA4AAAAvAAAAAAcQEf0PRET/Aw=="
  const jpeg = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIs" +
    "IxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AP7//2Q=="
  const { references, pictures } = splitDrop({
    uris: [note], mimeTypes: ["text/plain", "image/png", "image/gif", "image/webp", ""],
    links: ["https://example.org/shot.png"],
    files: [promised(), promised("second.gif", "image/gif", data(gif)), promised("3.webp", "image/webp", data(webp)),
      promised("4.jfif", "", data(jpeg))],
  })
  expect(references).toEqual([note])
  const result = await readPictures([], pictures, () => true)
  expect(result?.map(p => [p.name, p.type, p.base64])).toEqual([
    ["shot.png", "image/png", sample], ["second.gif", "image/gif", gif],
    ["3.webp", "image/webp", webp], ["4.jfif", "image/jpeg", jpeg],
  ])
})

test("promised files reject wrong names, types, status, truncated and corrupt bytes", async () => {
  const bad = data(sample)
  bad[41] ^= 1
  const picture = promised()
  const unreadable = [
    { ...picture, name: "changed.png" }, { ...picture, size: picture.size + 1 },
    { ...picture, type: "image/jpeg" }, { ...picture, file: null },
    promised("../other.png"), promised("control\nname.png"),
  ]
  const invalid = [
    promised("not.jpg", "text/plain"), promised("empty.png", "image/png", new Uint8Array()),
    promised("bad.png", "image/png", bad), promised("short.png", "image/png", data(sample).slice(0, -1)),
    promised("fake.png", "image/png", new TextEncoder().encode("<html>Not an image</html>")),
  ]
  for (const item of [...unreadable, ...invalid]) {
    await expect(readPictures([], contents([item]), () => true)).rejects.toThrow(
      invalid.includes(item) ? "PNG" : "“添加图片”",
    )
    const valid = await readPictures([], contents([item, picture]), () => true)
    expect(valid?.map(p => p.base64)).toEqual([sample])
  }
})

test("mixed dropped image failures group access and format advice without exposing system errors or paths", async () => {
  const denied = promised("private.png")
  denied.file!.arrayBuffer = async () => { throw Error("ACL denied /private/folder/private.png") }
  const broken = promised("secret.gif", "image/gif", new Uint8Array(24))
  const previous = (await readPictures([], contents([promised("old.png")]), () => true))!
  let notice = ""
  const items = await readPictures(previous, contents([denied, broken, denied, promised(), broken]), () => true,
    value => { notice = value })
  expect(items?.map(i => i.name)).toEqual(["old.png", "shot.png"])
  expect(notice.split("“添加图片”").length).toBe(2)
  expect(notice.split("PNG").length).toBe(2)
  for (const fragment of ["private", "secret", "ACL", "folder", "Bodhi", "Tauri", "升级"])
    expect(notice.includes(fragment)).toBe(false)
  await expect(readPictures([], contents([denied, broken]), () => true)).rejects.toThrow(notice)
})

test("image quotas include existing attachments and are checked before any file is read", async () => {
  const previous = (await readPictures([], contents([promised()]), () => true))!
  let reads = 0
  function offered(size: number) {
    const file = { name: "a.png", type: "image/png", size, arrayBuffer: async () => {
      reads++
      return new ArrayBuffer(0)
    } } as File
    return { file, status: "read" as const, name: file.name, type: file.type, size }
  }
  const limit = 10 * 1024 * 1024
  const attempt = (entries: FileDrop["files"]) => readPictures(previous, contents(entries), () => true)
  await expect(attempt(new Array(8).fill(offered(64)))).rejects.toThrow("8")
  await expect(attempt([offered(limit + 1)])).rejects.toThrow(/^单张图片超过 10 MiB/)
  await expect(attempt([{ ...offered(1), file: null, status: "tooLarge" }])).rejects.toThrow(/^单张图片超过 10 MiB/)
  await expect(attempt([offered(limit), offered(limit)])).rejects.toThrow(/^图片合计超过 20 MiB/)
  expect(reads).toBe(0)
  expect(previous.length).toBe(1)
  expect(previous[0].base64).toBe(sample)
})

test("an unreadable picture leaves previous and valid pictures and independently cancellable references", async () => {
  const a = await composerApp("one", knownImageRoute)
  await a.waitFor("text:First session")
  await a.type(input, "Draft")
  await a.paste(input, { files: ["./fixtures/icon.png"] })
  await a.waitFor(photo)
  await a.dropFiles(input, [png, missing, note])
  await a.waitFor(accept)
  expect(a.texts()).toContain("@/tmp/notes.txt")
  expect(a.texts().some(t => t.includes("never-created"))).toBe(false)
  expect(a.texts().some(t => t.startsWith("有图片无法读取") && t.includes("“添加图片”"))).toBe(true)
  expect(a.shows("id:photo-1")).toBe(true)
  expect(a.shows("id:photo-2")).toBe(false)
  await a.press("id:cancel-paths")
  expect(a.shows(photo)).toBe(true)
  expect(a.shows("id:photo-1")).toBe(true)
  expect(a.value(input)).toBe("Draft")
  expect(sends(a).length).toBe(0)
})

for (const [locale, failure] of [
  ["zh-CN", "有图片无法读取"], ["zh-TW", "有圖片無法讀取"], ["en-US", "Could not read"],
  ["ja-JP", "読み込めない画像"], ["fr-FR", "Impossible de lire"], ["hi-IN", "कुछ चित्र पढ़े नहीं जा सके"],
]) {
  test("unreadable image drop gives local picker advice without a path · " + locale, async () => {
    const a = await composerApp("one", knownImageRoute, { "lotus.preferences.v1": JSON.stringify({ locale }) })
    await a.waitFor("text:First session")
    await a.type(input, "Keep")
    await a.waitUntil(() => a.enabled("id:send"))
    const count = a.requests().length
    await a.dropFiles(input, [missing])
    await a.waitUntil(() => a.requests().length > count && a.enabled("id:send"))
    const picker = a.accessibility("id:attach-photo")?.label
    expect(!!picker).toBe(true)
    expect(a.texts().find(value => value.startsWith(failure))).toContain(picker!)
    expect(a.texts().some(value => /never-created|fixtures|ENOENT|Bodhi|Tauri/.test(value))).toBe(false)
    expect(a.value(input)).toBe("Keep")
    expect(a.shows(accept)).toBe(false)
    expect(a.shows(photo)).toBe(false)
    expect(sends(a).length).toBe(0)
  })
}

test("an image-only first draft requires explicit submission and sends no local URI", async () => {
  const a = await composerApp("", knownImageRoute)
  await a.waitUntil(() => a.enabled(input))
  await a.dropFiles(input, [png])
  await a.waitFor(photo)
  await a.waitUntil(() => a.enabled("id:send"))
  expect(a.value(input)).toBe("")
  expect(a.requests().filter(r => r.method === "POST")).toEqual([])
  expect(JSON.stringify(a.storage()).includes("icon.png")).toBe(false)
  await a.press("id:send")
  await a.waitUntil(() => sends(a).length === 1)
  const body = JSON.parse(sends(a)[0].body!)
  expect(body.message).toBe("")
  expect(body.images.length).toBe(1)
  expect(body.images[0].name).toBe("icon.png")
  expect(JSON.stringify(body).includes("file:")).toBe(false)
})

test("an oversized drop preserves the earlier draft and offers only the ordinary reference", async () => {
  const a = await composerApp("one", knownImageRoute)
  await a.waitFor("text:First session")
  await a.type(input, "Before")
  await a.paste(input, { files: ["./fixtures/icon.png"] })
  await a.waitFor(photo)
  const tooMany = Array.from({ length: 8 }, (_, i) => new URL("./fixtures/extra-" + i + ".png", import.meta.url).href)
  await a.dropFiles(input, [...tooMany, note])
  await a.waitFor(accept)
  expect(a.texts()).toContain("一次最多添加 8 张图片")
  expect(a.texts()).toContain("@/tmp/notes.txt")
  expect(a.shows(photo)).toBe(true)
  expect(a.shows("id:photo-1")).toBe(false)
  expect(a.value(input)).toBe("Before")
  expect(sends(a).length).toBe(0)
})

test("a drop rejected at the first owner check performs no further reads or writes", async () => {
  let deny = false
  const a = await composerApp("one", { [owner]: () => deny ? { status: 403 } : bootstrap })
  await a.waitFor("text:First session")
  await a.type(input, "A")
  await a.waitUntil(() => a.enabled("id:send"))
  const before = a.requests().length
  deny = true
  await a.dropFiles(input, [png, note])
  await a.waitUntil(() => a.requests().length > before && a.enabled("id:send"))
  expect(a.requests().slice(before).map(r => r.url)).toEqual([owner])
  expect(a.value(input)).toBe("A")
  expect(a.shows(photo)).toBe(false)
  expect(a.shows(accept)).toBe(false)
})

test("the selected model still has to accept images after a drop", async () => {
  const a = await composerApp("one", {
    [api + "bamboo/settings/provider-instances"]: { body: {
      defaults: { chat: { provider: "local", model: "alpha" } },
      instances: [{ id: "local", type: "openai", label: "Local", enabled: true,
        config: { runtime_models: ["alpha"], model_capabilities: { alpha: { supports_vision: false } } } }],
    } },
  })
  await a.waitFor("text:First session")
  await a.type(input, "Keep")
  await a.waitUntil(() => a.enabled("id:send"))
  await a.dropFiles(input, [png])
  await a.waitFor(photo)
  expect(a.shows("id:image-route")).toBe(true)
  expect(a.enabled("id:send")).toBe(false)
  await a.press("id:remove-photo-0")
  await a.waitUntil(() => a.enabled("id:send"))
  expect(a.value(input)).toBe("Keep")
  expect(sends(a).length).toBe(0)
})

for (const failure of ["owner", "lifetime", "running"]) test("a mixed drop cannot outlive a change of " + failure, async () => {
  let armed = false, owners = 0, reads = 0
  const a = await composerApp("one", {
    [owner]: () => armed && ++owners === 2 && failure === "owner" ? { status: 403 } : bootstrap,
    [session]: () => {
      const updated = armed && ++reads === 2
      const changed = failure === "lifetime" ? { root_mode_birth_token: "4e".repeat(32) } :
        { activity: "running", is_running: true }
      return { headers: { etag: '"1"' }, body: { session: updated ? { ...root, ...changed } : root } }
    },
  })
  await a.waitFor("text:First session")
  await a.type(input, "Keep")
  await a.waitUntil(() => a.enabled("id:send"))
  armed = true
  await a.dropFiles(input, [png, missing, note])
  await a.waitUntil(() => owners === 2 && !a.shows("text:正在读取图片…"))
  expect(a.texts().some(value => /有图片无法读取|never-created/.test(value))).toBe(false)
  expect(a.shows(accept)).toBe(false)
  expect(a.shows(photo)).toBe(false)
  expect(a.value(input)).toBe("Keep")
  expect(sends(a).length).toBe(0)
})

for (const action of ["edit", "compose", "navigate", "delete", "offline", "profile"]) {
  test("a late image and mixed path cannot return after " + action, async () => {
    let armed = false, checks = 0, release: (() => void) | undefined
    const a = await composerApp("one", {
      ...knownImageRoute,
      [session]: async () => {
        if (armed && ++checks === 2) await new Promise<void>(resolve => { release = resolve })
        return { headers: { etag: '"1"' }, body: { session: root } }
      },
    }, {}, undefined, "a1".repeat(16), true)
    await a.waitFor("text:First session")
    await a.type(input, "Keep")
    if (action === "delete") {
      await a.paste(input, { files: ["./fixtures/icon.png"] })
      await a.waitFor(photo)
    }
    await a.waitUntil(() => a.enabled("id:send"))
    armed = true
    await a.dropFiles(input, [png, note])
    await a.waitUntil(() => !!release)
    try {
      expect(a.enabled("id:send")).toBe(false)
      if (action === "edit") {
        await a.clear(input)
        await a.type(input, "Keep")
      } else if (action === "compose") {
        await a.compose(input, "zhong")
        await a.compose(input, "")
      } else if (action === "navigate") {
        await a.press("id:session-two")
        await a.waitFor("text:Second session")
        await a.press("id:session-one")
        await a.waitFor("text:First session")
      } else if (action === "delete") {
        await a.press("id:remove-photo-0")
        expect(a.shows(photo)).toBe(false)
        await a.dropFiles(input, [png])
        await a.waitFor(photo)
      } else if (action === "offline") {
        await a.press("id:interrupt-stream")
        expect(a.enabled("id:send")).toBe(false)
      } else {
        await a.press("id:host-exit")
        await a.press("id:host-other")
        await a.waitFor("text:handshakes-1")
        await a.waitUntil(() => a.enabled(input))
        expect(a.value(input)).toBe("")
        await a.type(input, "Other")
      }
      // Even the same text, reconnected stream and reopened original chat
      // must be usable before the old network response reaches the editor.
      await a.waitUntil(() => a.enabled("id:send"))
    } finally {
      release!()
    }
    await a.wait(150)
    expect(a.shows(photo)).toBe(action === "delete")
    expect(a.shows("id:photo-1")).toBe(false)
    expect(a.shows(accept)).toBe(false)
    expect(a.value(input)).toBe(action === "profile" ? "Other" : "Keep")
    expect(sends(a).length).toBe(0)
  })
}

test("a deferred host drop does not interrupt composition or steal the text editor's keyboard focus", async () => {
  const a = await composerApp("one", knownImageRoute)
  await a.waitFor("text:First session")
  await a.waitUntil(() => a.enabled(input))
  await a.type(input, "Caption")
  await a.compose(input, "zhong")
  await a.dropFiles(input, [png, note])
  await a.compose(input, "")
  expect(a.shows(accept)).toBe(false)
  expect(a.shows(photo)).toBe(false)
  expect(a.value(input)).toBe("Caption")
  await a.dropFiles(input, [png])
  await a.waitFor(photo)
  expect(sends(a).length).toBe(0)
  await a.waitUntil(() => a.enabled("id:send"))
  await a.keyboard.press("enter")
  await a.waitUntil(() => sends(a).length === 1)
  const body = JSON.parse(sends(a)[0].body!)
  expect(body.message).toBe("Caption")
  expect(body.images.length).toBe(1)
})

for (const target of ["other session", "return", "same-origin login", "typing"]) {
  test("a deferred host drop stays bound to the original editor after " + target, async () => {
    let owners = 0, login = false
    // Keep the same first-chat target across credential visits. No live
    // authenticated stream or real WebSocket is needed by this case.
    const first = target === "same-origin login"
    const a = await composerApp(first ? "" : "one", {
      ...knownImageRoute,
      [owner]: req => {
        owners++
        return !login ? bootstrap : { body: { ...bootstrap.body, auth: {
          policy: "credential_required", password_enabled: false, device_auth_enabled: true,
          request_state: new Headers(req.headers).has("authorization") ? "authenticated" : "required",
        } } }
      },
    }, {}, undefined, "a1".repeat(16), true)
    if (!first) await a.waitFor("text:First session")
    await a.waitUntil(() => a.enabled(input))
    await a.press("id:defer-drop")
    await a.dropFiles(input, [png, note])
    await a.waitFor("text:held")
    if (first) {
      await a.press("id:host-exit")
      login = true
      await a.press("id:host-auth")
      await a.waitFor("text:handshakes-1")
    } else if (target !== "typing") {
      await a.press("id:session-two")
      await a.waitFor("text:Second session")
      if (target === "return") {
        await a.press("id:session-one")
        await a.waitFor("text:First session")
      }
    }
    await a.waitUntil(() => a.enabled(input))
    await a.type(input, "My draft")
    await a.waitUntil(() => a.enabled("id:send"))
    const before = owners
    await a.press("id:defer-drop")
    await a.waitFor("text:delivered")
    const same = target === "typing"
    expect(a.shows(photo)).toBe(same)
    expect(a.shows(accept)).toBe(same)
    if (!same) {
      expect(owners).toBe(before)
      await a.dropFiles(input, [png])
      await a.waitFor(photo)
    }
    expect(a.value(input)).toBe("My draft")
    expect(sends(a).length).toBe(0)
  })
}

test("ordinary references, links, composition and text-only inputs never start an image admission", async () => {
  let reads = 0
  const a = await composerApp("one", { [owner]: () => { reads++; return bootstrap } })
  await a.waitFor("text:First session")
  await a.type(input, "Keep")
  await a.waitUntil(() => a.enabled("id:send"))
  const baseline = reads
  await a.dropFiles(input, [note])
  expect(a.shows(accept)).toBe(true)
  await a.press("id:cancel-paths")
  await a.dropFiles(input, ["https://example.org/x.png"])
  await a.compose(input, "zhong")
  await a.dropFiles(input, [png, note])
  await a.compose(input, "")
  expect(a.value(input)).toBe("Keep")
  await a.press("id:local-chat")
  await a.dropFiles(input, [png, note])
  expect(reads).toBe(baseline)
  expect(a.shows(accept)).toBe(false)
  expect(a.shows(photo)).toBe(false)
  expect(sends(a).length).toBe(0)
})

test("a second drop, paste and submit cannot race an image being checked", async () => {
  let hold = false, count = 0, release: (() => void) | undefined
  const a = await composerApp("", {
    ...knownImageRoute,
    [owner]: async () => {
      if (hold && ++count === 1) await new Promise<void>(resolve => { release = resolve })
      return bootstrap
    },
  })
  await a.waitUntil(() => a.enabled(input))
  await a.type(input, "Caption")
  await a.waitUntil(() => a.enabled("id:send"))
  hold = true
  await a.dropFiles(input, [png])
  await a.waitUntil(() => !!release)
  try {
    await a.dropFiles(input, [note])
    expect(a.shows(accept)).toBe(false)
    await a.dropFiles(input, [note, png])
    await a.paste(input, { files: ["./fixtures/icon.png"] })
    await a.keyboard.press("enter")
    expect(count).toBe(1)
    expect(sends(a).length).toBe(0)
    expect(a.shows(accept)).toBe(false)
    expect(a.shows(photo)).toBe(false)
  } finally {
    release!()
  }
  await a.waitFor(photo)
  expect(a.shows("id:photo-1")).toBe(false)
  expect(a.value(input)).toBe("Caption")
  expect(sends(a).length).toBe(0)
})

test("choosing a photo permanently retires an earlier path review", async () => {
  const a = await composerApp("one")
  await a.waitFor("text:First session")
  await a.type(input, "Before")
  await a.dropFiles(input, [note])
  await a.waitFor(accept)
  a.onPick(() => [{ name: "selected.png", data: data(sample), type: "image/png" }])
  await a.press("id:attach-photo")
  await a.waitFor(photo)
  expect(a.shows(accept)).toBe(false)
  expect(a.value(input)).toBe("Before")
  expect(sends(a).length).toBe(0)
})

test("late approval of a path loses authority when a pasted picture replaces the review", async () => {
  let hold = false, release: (() => void) | undefined
  const a = await composerApp("one", {
    [owner]: async () => {
      if (hold) await new Promise<void>(resolve => { release = resolve })
      return bootstrap
    },
  })
  await a.waitFor("text:First session")
  await a.type(input, "Before")
  await a.dropFiles(input, [note])
  await a.waitFor(accept)
  hold = true
  await a.press(accept)
  await a.waitUntil(() => !!release)
  try {
    hold = false
    await a.dropFiles(input, [png])
    expect(a.shows(accept)).toBe(true)
    expect(a.shows(photo)).toBe(false)
    await a.paste(input, { files: ["./fixtures/icon.png"] })
    await a.waitFor(photo)
    expect(a.shows(accept)).toBe(false)
  } finally {
    release!()
  }
  await a.wait(150)
  expect(a.value(input)).toBe("Before")
  expect(a.shows("id:photo-1")).toBe(false)
  expect(sends(a).length).toBe(0)
})
