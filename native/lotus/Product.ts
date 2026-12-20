import { appInfo } from "nsh"

export const isBamboo = () => appInfo().id === "com.bamboo.desktop"
export const managed = () => isBamboo() || appInfo().id === "com.bamboo.bodhi.native"
export const product = () => (isBamboo() ? "Bamboo" : "Lotus")
