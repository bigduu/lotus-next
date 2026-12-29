import { createRoot, flush } from "solid-js"
import { afterEach, expect, it, vi } from "vitest"
import { publishSettingsChange } from "@services/config/settingsChanges"
import { skillService } from "@services/skill/SkillService"
import type { ManagedSkill } from "@services/skill/types"
import * as settings from "@services/skill/skillSettings"
import { createSkillCatalog } from "./skillCatalog"

let dispose: () => void
afterEach(() => { dispose(); vi.restoreAllMocks() })

const first: ManagedSkill = { id: "first", name: "First", description: "", source: "builtin",
  availability: "ready", score: null, suggestions: [] }
const imported = { ...first, id: "new", name: "New", source: "user" } as const

it("waits for a pre-publication settings refresh before confirming installation and selecting its row", async () => {
  let finish!: (skills: ManagedSkill[]) => void
  const beforePublish = new Promise<ManagedSkill[]>(resolve => { finish = resolve })
  const list = vi.spyOn(skillService, "listManagedSkills")
    .mockResolvedValueOnce([first]).mockReturnValueOnce(beforePublish).mockResolvedValueOnce([first, imported])
  vi.spyOn(settings, "readSkillSettings").mockResolvedValue({ disabled: new Set(["new"]), legacy: undefined, base: ["new"] })
  const catalog = createRoot(cleanup => {
    dispose = cleanup
    return createSkillCatalog(vi.fn())
  })
  flush()
  await vi.waitFor(() => { flush(); expect(catalog.loading()).toBe(false) })
  catalog.setSource("builtin")
  catalog.setQuery("First")
  publishSettingsChange({ type: "config.changed", section: "tools-skills" })
  expect(list).toHaveBeenCalledTimes(2)
  const result = catalog.load({ id: imported.id, enabled: false })
  finish([first])
  expect(await result).toBe(true)
  flush()
  expect(list).toHaveBeenCalledTimes(3)
  expect(catalog.query()).toBe("")
  expect(catalog.source()).toBe("all")
  expect(catalog.current()).toEqual(imported)
  expect(catalog.state(imported)).toBe("disabled")
  expect(catalog.installed()).toBe(imported.name)
})
