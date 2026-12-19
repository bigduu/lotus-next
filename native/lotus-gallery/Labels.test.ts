import { test, expect } from "nsh/test"
import { getKitLabels as labels, setKitLabels, type KitLocale } from "../lotus-kit"

const cases: [KitLocale, string, string, string][] = [
  ["en-US", "Next page", "Side by side", "Fit width"],
  ["ja-JP", "次のページ", "左右に並べる", "幅に合わせる"],
  ["fr-FR", "Page suivante", "Côte à côte", "Ajuster à la largeur"],
  ["hi-IN", "अगला पेज", "साथ-साथ", "चौड़ाई में फ़िट करें"],
  ["zh-TW", "下一頁", "並排", "符合寬度"],
  ["zh-CN", "下一页", "对照", "适应宽度"],
]
test("Kit locale switches replace media, graph and review labels together without leaking previous overrides", () => {
  const keys = Object.keys(labels()).sort()
  try {
    for (const [locale, next, split, fit] of cases) {
      setKitLabels({ image: "custom", nextPage: "custom" })
      setKitLabels({ search: "override" }, locale)
      const t = labels()
      expect(Object.keys(t).sort()).toEqual(keys)
      expect(Object.values(t).every((v) => !!v.trim() && v !== "custom")).toBe(true)
      expect(t.search).toBe("override")
      expect([t.nextPage, t.split, t.fit]).toEqual([next, split, fit])
    }
  } finally {
    setKitLabels()
  }
  expect(labels().search).toBe("搜索")
})
