export type Value = string | number | boolean
export type Change = { id: string; value?: Value }
export type Job = { sources: string[]; state: string; change?: Change }

export const maxRegions = 4
export const maxLength = 12000
export const maxOutput = 65536
