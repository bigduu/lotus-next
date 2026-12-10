import type { Locator } from "@playwright/test"

export async function chooseWorkflow(dialog: Locator, query: string, detail: string, label = "选择编排") {
  await dialog.getByRole("button", { name: label, exact: true }).click()
  await dialog.getByRole("combobox", { name: "搜索工作流", exact: true }).fill(query)
  await dialog.getByRole("option").filter({ hasText: detail }).click()
}
