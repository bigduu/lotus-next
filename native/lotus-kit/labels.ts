import { signal } from "nsh"

const defaults = {
  previousPage: "上一页",
  nextPage: "下一页",
  openingPdf: "正在打开 PDF…",
  pdfFailed: "无法预览此文档，请保存后查看。",
  diagram: "图表",
  source: "源代码",
  imageFailed: "图片不可用",
  viewImage: "查看图片",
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
