import { Clipboard } from "nsh"
import { parseJianduSetup } from "../../src/services/plugin/setupValidation"
import type { JianduSetupReport } from "../../src/services/plugin/types"
import { ensure, conflict, unconfirmed, SettingError } from "./ProviderAPI"
import { get, catalogText } from "./CatalogService"
import type { Context } from "./CatalogActions"
import { versionPattern } from "./CatalogPlugins"
import { ownerGuard } from "./settingsCatalog"

type Active = () => boolean

export const jianduClipboard = { writeText: (value: string) => Clipboard.writeText(value) }

function sameHost(a: JianduSetupReport["host"], b: JianduSetupReport["host"]) {
  return a.os === b.os && a.arch === b.arch && a.libc === b.libc &&
    a.supported === b.supported && a.reason === b.reason
}
function sameSource(a: JianduSetupReport["release"], b: JianduSetupReport["release"]) {
  return a?.version === b?.version && a?.manifest_url === b?.manifest_url && a?.sha256 === b?.sha256
}

// Setup can resolve public release metadata on the Bamboo host. Read it only
// after an explicit check or a separately confirmed command, never on mount.
export async function jianduInspection(ctx: Context, current: Active) {
  const guided = !!ctx.page.memoryIssue
  ensure(!guided || ctx.page.memoryIssue === "request_failed")
  // The overview only changes the guidance. A successful summary or a plugin
  // inventory never grants access to commands, paths or installer actions.
  const owner = ownerGuard(ctx.base, current)
  async function allowed(active: Active, failure: string = conflict) {
    ensure(active() && await owner().catch(() => false) && active() && current(), failure)
  }
  async function read(active: Active, failure: string) {
    await allowed(active, failure)
    ensure(active() && current(), failure)
    const report = parseJianduSetup(await get(ctx.base, "plugins/jiandu/setup"))
    const { installed, install, trust, host, release, trust_action: publisher } = report
    if (installed.state === "missing") ensure(installed.version === null, failure)
    if (install.available || publisher?.available) {
      ensure(host.reason === null && release && versionPattern.test(release.version), failure)
      if (install.available) ensure(install.reason === null && trust.reason === null && installed.reason === null, failure)
      if (publisher?.available) ensure(catalogText(publisher.publisher.label, ""), failure)
    }
    // A slow report can outlive the owner admission or the current page.
    await allowed(active, failure)
    return report
  }
  const report = await read(current, conflict)
  async function recheck(active: Active) {
    const latest = await read(active, conflict).catch(error => {
      if (error instanceof SettingError) throw error
      return null
    })
    // No command has been sent. Discard the approval if the source changed
    // or could not be reread, so retry always starts at the check button.
    if (!latest) return "unavailable" as const
    if (latest.release?.version !== report.release?.version) return "changed" as const
    const { installed } = latest
    ensure(active() && current() && sameHost(latest.host, report.host) &&
      sameSource(latest.release, report.release) && installed.state === report.installed.state &&
      installed.version === report.installed.version && installed.reason === report.installed.reason, conflict)
    return latest
  }
  async function receipt(active: Active) {
    const confirmed = await read(active, unconfirmed)
    ensure(active() && current() && sameHost(confirmed.host, report.host), unconfirmed)
    return confirmed
  }
  return { guided, report, recheck, receipt, allowed }
}
