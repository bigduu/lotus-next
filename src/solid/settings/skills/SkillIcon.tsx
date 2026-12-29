import { createMemo, Show } from "solid-js"
import type { ManagedSkill } from "@services/skill/types"

const artwork = {
  code: () => <svg viewBox="0 0 64 64">
    <rect width="64" height="64" rx="16" fill="#EEEDFF"/>
    <rect x="16" y="13" width="37" height="36" rx="6" fill="#BCB9FF" transform="rotate(8 34 31)"/>
    <rect x="10" y="16" width="41" height="35" rx="6" fill="#6B60D9"/>
    <path fill="#9489F4" d="M10 22a6 6 0 0 1 6-6h29a6 6 0 0 1 6 6v3H10z"/>
    <g fill="white"><circle cx="16" cy="20.5" r="1.5"/><circle cx="21" cy="20.5" r="1.5"/></g>
    <path d="m23 33-5 5 5 5m14-10 5 5-5 5m-5-13-4 15" stroke="white" stroke-width="2.8" stroke-linejoin="round" stroke-linecap="round" fill="none"/>
  </svg>,
  notes: () => <svg viewBox="0 0 64 64">
    <rect width="64" height="64" rx="16" fill="#FFF1D8"/>
    <g transform="rotate(-8 32 32)"><rect x="12" y="15" width="34" height="39" rx="5" fill="#F2A236"/><rect x="15" y="15" width="31" height="36" rx="4" fill="#FFCC63"/></g>
    <path d="M24 12h15l10 10v25a5 5 0 0 1-5 5H24a5 5 0 0 1-5-5V17a5 5 0 0 1 5-5" fill="#FFFEF8" stroke="#F1A437" stroke-width="1.5"/>
    <path d="M39 12v7q0 3 3 3h7" fill="#FFCE72" stroke="#F1A437" stroke-linejoin="round" stroke-width="1.5"/>
    <path d="M26 26h8m-8 6h15m-15 6h10" fill="none" stroke="#D38418" stroke-width="2.5" stroke-linecap="round"/>
    <g transform="rotate(28 46 40)"><rect x="42" y="28" width="7" height="20" rx="2" fill="#E68620"/><path d="M42 46h7l-3.5 7z" fill="#A95616"/></g>
  </svg>,
  chart: () => <svg viewBox="0 0 64 64">
    <rect width="64" height="64" rx="16" fill="#DFF6ED"/>
    <rect x="12" y="33" width="10" height="17" rx="3" fill="#78CEB3"/><rect x="27" y="23" width="10" height="27" rx="3" fill="#36B289"/><rect x="42" y="13" width="10" height="37" rx="3" fill="#138363"/>
    <path d="M10 27 23 15l7 2 8-7m-6 0h6v6" stroke="#158566" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
  </svg>,
  pen: () => <svg viewBox="0 0 64 64">
    <rect width="64" height="64" rx="16" fill="#FCE7F1"/>
    <path d="m12 31 17-17 23 23-17 17z" fill="#F7A0C3"/>
    <path d="m11 53 8-27 14-6 11 11-6 14z" fill="#DD548A"/>
    <path d="m11 53 15-15" fill="none" stroke="#FCE7F1" stroke-width="2.5"/>
    <circle cx="28" cy="36" r="4.4" fill="#FFF8FC"/>
    <rect x="25" y="16" width="31" height="9" rx="3" transform="rotate(45 40.5 20.5)" fill="#B8316B"/>
  </svg>,
  language: () => <svg viewBox="0 0 64 64">
    <rect width="64" height="64" rx="16" fill="#E3F2FF"/>
    <rect x="9" y="12" width="29" height="31" rx="6" fill="#3685DC"/>
    <path d="m16 35 7-16 7 16m-11-5h8" fill="none" stroke="white" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>
    <rect x="26" y="23" width="29" height="30" rx="6" fill="#63AEF6" stroke="#E3F2FF" stroke-width="2"/>
    <path d="M40 29v4m-8 0h16m-3 0c-1 5-5 11-12 13m3-9q3 6 11 9" fill="none" stroke="white" stroke-width="2.6" stroke-linecap="round"/>
  </svg>,
  release: () => <svg viewBox="0 0 64 64">
    <rect width="64" height="64" rx="16" fill="#FEEBE1"/>
    <path d="M15 41h10l3 12h-9z" fill="#B95534"/>
    <path d="M12 25h12l24-12v36L24 38H12a4 4 0 0 1-4-4v-5q0-4 4-4" fill="#FB9A67"/>
    <path d="M25 25v13l23 11V13Z" fill="#F16B41"/>
    <rect x="44" y="11" width="6" height="40" rx="3" fill="#C94726"/>
    <path d="M53 24l3-2m-3 9h4m-4 7 3 2" stroke="#D65933" stroke-width="2.7" stroke-linecap="round"/>
  </svg>,
  board: () => <svg viewBox="0 0 64 64">
    <rect width="64" height="64" rx="16" fill="#E2F5F6"/>
    <rect x="13" y="13" width="38" height="41" rx="6" fill="#218F9C"/>
    <rect x="17" y="18" width="30" height="32" rx="3" fill="#F8FFFF"/>
    <rect x="23" y="10" width="18" height="10" rx="4" fill="#63BDC3"/>
    <path d="m21 29 3 3 5-6m-8 14 3 3 5-6m4-7h9m-9 11h9" stroke="#18818E" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round" fill="none"/>
  </svg>,
  blocks: () => <svg viewBox="0 0 64 64">
    <rect width="64" height="64" rx="16" fill="#F0ECFB"/>
    <rect x="12" y="12" width="18" height="18" rx="4" fill="#AE8BE3"/><rect x="12" y="34" width="18" height="18" rx="4" fill="#8957CA"/><rect x="34" y="34" width="18" height="18" rx="4" fill="#BFA3EF"/>
    <path d="M43 8 55 20 43 32 31 20Z" fill="#713ABB"/>
  </svg>,
  book: () => <svg viewBox="0 0 64 64">
    <rect width="64" height="64" rx="16" fill="#EAF0F5"/>
    <path d="M10 16q12-3 22 4 10-7 22-4v33q-12-3-22 3-10-6-22-3z" fill="#607992"/>
    <path d="M14 12q10-1 18 5 8-6 18-5v31q-10 0-18 5-8-5-18-5z" fill="#FFFFFC" stroke="#96ADBF" stroke-width="1.6"/>
    <path d="M32 17v30M19 23l8 2m-8 5 8 2m10-7 8-2m-8 9 8-2" stroke="#90A9BF" stroke-width="2.2" stroke-linecap="round"/>
    <path d="M40 12l6-1v10l-3-2-3 3Z" fill="#576F86"/>
  </svg>,
}

const categories: [RegExp, keyof typeof artwork][] = [
  [/translat|language|翻译/i, "language"],
  [/release|announce|发布/i, "release"],
  [/review|code|github|debug|test|代码|审查|调试/i, "code"],
  [/data|chart|sheet|分析|数据/i, "chart"],
  [/manual|guide|手册|指南/i, "book"],
  [/task|plan|board|todo|任务|计划/i, "board"],
  [/design|draw|figma|设计|标注/i, "pen"],
  [/doc|report|writ|note|文档|写作|摘要|纪要/i, "notes"],
]

export function SkillIcon(props: { skill: ManagedSkill }) {
  const icon = createMemo(() => {
    const label = props.skill.id + " " + props.skill.name
    const category = categories.find(([pattern]) => pattern.test(label))
    return artwork[category?.[1] ?? "blocks"]
  })
  return <span class="skill-icon" aria-hidden="true">
    <Show when={icon()} keyed>{Icon => <Icon />}</Show>
  </span>
}
