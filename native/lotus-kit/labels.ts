import { signal } from "nsh"

const defaults = {
  cancel: "取消",
  close: "关闭",
  choose: "请选择",
  search: "搜索",
  searchPlaceholder: "搜索…",
  editablePlaceholder: "搜索或输入自定义值",
  empty: "没有匹配的选项",
  copyCode: "复制代码",
  refresh: "刷新",
  refreshing: "正在同步…",
}

export type KitLabels = typeof defaults
export const labels = signal<KitLabels>(defaults)

/** Replace the current locale as a unit. Missing strings return to the defaults. */
export function setKitLabels(next: Partial<KitLabels> = {}) {
  labels.set({ ...defaults, ...next })
}
