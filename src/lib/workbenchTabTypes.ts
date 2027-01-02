export const workbenchToolTabs = ["inspector", "review", "results", "subagents", "task-dag", "side-chat"] as const
export type WorkbenchToolTab = typeof workbenchToolTabs[number]
export type RightWorkbenchTab = WorkbenchToolTab | "browser"
