import type { Page } from "@playwright/test"

// Exercise the actual fallback declarations in the compiled stylesheets.
export async function omitColorMixAndHas(page: Page) {
  await page.evaluate(() => {
    function visit(sheet: CSSStyleSheet | CSSGroupingRule) {
      for (let i = sheet.cssRules.length - 1; i >= 0; i--) {
        const rule = sheet.cssRules[i]
        if (rule instanceof CSSSupportsRule && /color-mix\(|:has\(/.test(rule.conditionText)) {
          sheet.deleteRule(i)
        } else if (rule instanceof CSSStyleRule) {
          if (rule.selectorText.includes(":has(")) sheet.deleteRule(i)
          else for (const key of Array.from(rule.style)) {
            if (rule.style.getPropertyValue(key).includes("color-mix(")) rule.style.removeProperty(key)
          }
        } else if (rule instanceof CSSGroupingRule) visit(rule)
      }
    }
    for (const sheet of Array.from(document.styleSheets)) visit(sheet)
  })
}
