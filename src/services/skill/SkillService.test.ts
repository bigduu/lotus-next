import { afterEach, expect, it, vi } from "vitest";
import { apiClient } from "../api";
import { skillService } from "./SkillService";

vi.mock("../api", () => ({ apiClient: { get: vi.fn() } }));
afterEach(() => vi.resetAllMocks());

const callable = { id: "a", name: "A", description: "previous", prompt: "Check facts", tool_refs: ["Read"] };
const rated = { score_version: 1, state: "rated", score: 0 };

it("joins metadata by ID in catalog order and keeps the callable list independent", async () => {
  const entries = [
    { id: "z", name: "Draft", availability: "view_only", quality: { ...rated, score: 100 } },
    { ...callable, description: "current", source: "project", availability: "retained", quality: {
      ...rated, suggestions: [null, { message: 1 }, { message: "Add a step", location: "instructions" }],
    } },
  ];
  vi.mocked(apiClient.get).mockResolvedValueOnce({ skills: [callable], management: { entries } })
    .mockResolvedValueOnce({ skills: [callable], total: 1 });
  expect(await skillService.listManagedSkills()).toMatchObject([
    { id: "z", availability: "view_only", score: 100 },
    { id: "a", source: "project", prompt: "Check facts", availability: "retained", description: "current", tool_refs: ["Read"], score: 0,
      suggestions: [{ message: "Add a step", location: "instructions" }] },
  ]);
  expect((await skillService.listSkills()).skills).toEqual([callable]);
  expect(vi.mocked(apiClient.get).mock.calls).toEqual([
    ["skills?include_disabled=true&include_management=true&refresh=true"], ["skills"],
  ]);
});

it("uses definitions on older servers and respects an explicitly empty catalog", async () => {
  vi.mocked(apiClient.get).mockResolvedValueOnce({ skills: [callable] })
    .mockResolvedValueOnce({ skills: [callable], management: { entries: [] } });
  expect(await skillService.listManagedSkills()).toMatchObject([{ id: "a", source: "unknown", availability: "ready", score: null }]);
  expect(await skillService.listManagedSkills()).toEqual([]);
});

it.each([undefined, null, { ...rated, state: "unavailable" }, { ...rated, score_version: 2 },
  ...[NaN, Infinity, -1, 101, "20", 0.5, null].map((score) => ({ ...rated, score })),
])("treats unsupported or malformed quality as unrated (%j)", async (quality) => {
  const entries = [{ ...callable, availability: "ready", quality }];
  vi.mocked(apiClient.get).mockResolvedValue({ skills: [callable], management: { entries } });
  expect(await skillService.listManagedSkills()).toMatchObject([{ availability: "ready", score: null, suggestions: [] }]);
});
