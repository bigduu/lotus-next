import { catalog } from "./locales/catalog"
import { jianduText } from "./locales/jiandu"
import { text } from "./preferences"
import { jianduClipboard, jianduInspection } from "./CatalogJiandu"
import { Button } from "../lotus-kit"
import { Text, View, signal, cleanup } from "nsh"
import { parseNovaAppSetup } from "../../src/services/plugin/setupValidation"
import { compareStableTarget, officialSource } from "../../src/lib/settings/officialPlugins"
import { ensure, conflict, unconfirmed } from "./ProviderAPI"
import { get, loadCatalog, original, pathId } from "./CatalogService"
import { fresh, post, same, type Action, type Context } from "./CatalogActions"
import { versionPattern } from "./CatalogPlugins"
import { sameAuthorization } from "./Transport"

type Report = { message: string; actions: Action[] }
type Caption = string | (() => string)
const caption = (value: Caption) => typeof value === "function" ? value() : value
const nova = async (base: string) => parseNovaAppSetup(await get(base, "plugins/nova/app"))
const path = "plugins/official/"
async function release(base: string, id: string) {
  const result = await get(base, path + id + "/release")
  ensure(result.id === id && typeof result.version === "string" && versionPattern.test(result.version))
  return result.version
}
async function officialActions(
  ctx: Context,
  id: string,
  current: () => boolean,
  retry: (message: () => string) => void,
): Promise<Report> {
  const { base, tab } = ctx
  const jiandu = id === "jiandu" ? await jianduInspection(ctx, current) : undefined
  const actions: Action[] = []
  const add = (
    key: string,
    title: Caption,
    warning: Caption,
    run: (active: () => boolean) => Promise<string | { recheck: () => string }>,
  ) => {
    actions.push({
      id: key,
      get title() { return caption(title) },
      fields: [],
      danger: key !== "copy",
      get action() { return this.title },
      review: () => caption(warning),
      apply: async (_, active) => {
        const notice = await run(active)
        ensure(active(), unconfirmed)
        if (typeof notice !== "string") {
          ensure(current(), conflict)
          retry(notice.recheck)
          return { page: ctx.page, notice: "" }
        }
        // The command may already have succeeded. A late inventory belongs
        // to this review only while its original owner and page are current.
        ensure(current(), unconfirmed)
        const page = await loadCatalog(base, tab)
        if (jiandu) {
          ensure(page.memoryIssue !== "access_denied", unconfirmed)
          await jiandu.allowed(active, unconfirmed)
        }
        ensure(active() && current(), unconfirmed)
        return { page, notice }
      },
    })
  }
  if (jiandu) {
    const { guided, report, recheck, receipt, allowed } = jiandu
    const step = report.installed.state
    // The desktop app is optional. A ready or unverified connector cannot
    // explain failed totals and must not grant actions via this fallback.
    if (guided && step !== "missing" && step !== "installing")
      return { actions, get message() { return jianduText("unknown") } }

    const retrySetup = (reason: "changed" | "unavailable") => ({
      recheck: () => reason === "changed" ? jianduText("changed") : catalog("configUnavailable"),
    })
    const trust = report.trust_action
    if (trust?.available)
      add(
        "trust",
        () => text("plugin_jiandu_review_trust"),
        () => [text("plugin_jiandu_trust_description"), text("plugin_jiandu_trust_publisher") + "  " +
          trust.publisher.label, text("plugin_jiandu_trust_key"), trust.publisher.public_key].join("\n"),
        async (active) => {
          const latest = await recheck(active)
          if (typeof latest === "string") return retrySetup(latest)
          ensure(active() && current() && same(latest.trust_action, trust), conflict)
          await post(base, path + "jiandu/trust", "POST", {
            expected_revision: trust.expected_revision,
            expected_public_key: trust.publisher.public_key,
          })
          ensure(active(), unconfirmed)
          const fresh = await receipt(active)
          ensure(fresh.trust.trusted, unconfirmed)
          return jianduText("trusted")
        },
      )
    // setup.release is the host's bundled floor. The installer accepts only
    // the signed npm target returned by discovery at the time of the write.
    const target = async (active: () => boolean) => {
      ensure(active() && current(), conflict)
      const version = await release(base, id).catch(() => null)
      await allowed(active)
      if (!version || !report.release) return null
      const order = compareStableTarget(report.release.version, version)
      return order === 0 || order === 1 ? version : null
    }
    if (report.install.available && report.release) {
      const version = await target(current)
      if (!version) return {
        actions: [],
        get message() {
          return (guided ? jianduText("missing") + " " : "") + text("plugin_release_unknown")
        },
      }
      add(
        "install",
        () => text("plugin_jiandu_install"),
        () => "Jiandu · " + text("plugin_release_version").replace("{{version}}", () => version) +
          "\n" + text("plugin_install_location"),
        async (active) => {
          const latest = await recheck(active)
          if (typeof latest === "string") return retrySetup(latest)
          ensure(active() && current() && latest.install.available, conflict)
          const next = await target(active)
          if (next !== version) return { recheck: () => next ? jianduText("changed") : text("plugin_release_unknown") }
          ensure(active() && current(), conflict)
          await post(base, path + "jiandu/install", "POST", { version }, 180000)
          ensure(active(), unconfirmed)
          const confirmed = await receipt(active)
          ensure(confirmed.installed.state === "ready" && confirmed.installed.version === version, unconfirmed)
          return jianduText("installed")
        },
      )
    }
    if (report.installed.state === "ready" && report.external_client)
      add("copy", "复制 MCP 配置", "将 Bamboo 主机的 Jiandu 启动命令和数据目录复制到系统剪贴板。", async (active) => {
        const fresh = await recheck(active)
        if (typeof fresh === "string") return retrySetup(fresh)
        ensure(
          active() && current() &&
            fresh.installed.state === "ready" &&
            fresh.external_client &&
            same(fresh.external_client, report.external_client),
          conflict,
        )
        const result = await jianduClipboard.writeText(
          JSON.stringify({ mcpServers: { jiandu: fresh.external_client } }, null, 2),
        )
        ensure(result !== "failed", "未能复制配置。")
        return result === "written" ? "已复制 MCP 配置" : "已请求复制 MCP 配置"
      })
    if (guided) return {
      actions,
      get message() {
        if (step === "installing") return jianduText("installing")
        const reason = !report.host.supported ? text("plugin_jiandu_unsupported") :
          !actions.length ? jianduText("disabled") : ""
        return [jianduText("missing"), reason].filter(Boolean).join(" ")
      },
    }
    const state = { ready: "已就绪", missing: "尚未安装", installing: "正在安装", unverified: "未通过验证" }[
      report.installed.state
    ]
    return {
      actions,
      message:
        "Jiandu · " +
        state +
        (report.host.supported
          ? report.trust.trusted
            ? " · 已信任发布者"
            : " · 未信任发布者"
          : " · 当前系统暂不受支持"),
    }
  }
  ensure(id === "nova")
  const setup = await nova(base)
  const install = setup.connector.state === "missing" && !ctx.row
  const installed = ctx.row && setup.connector.state === "verified" && setup.connector.version === original(ctx.row).version
    ? setup.connector.version : null
  if (install || installed) {
    // Failed discovery must not hide the verified connector's other actions.
    const version = install ? await release(base, id) : await release(base, id).catch(() => null)
    const source = officialSource("nova", version)
    if (source && (install || (installed && compareStableTarget(installed, source.version) === 1))) {
      add(
        install ? "install" : "update",
        catalog(install ? "installNova" : "updateNova"),
        catalog(install ? "installNovaReview" : "updateNovaReview").replace(
          "{{package}}",
          source.package + "@" + source.version,
        ),
        async (active) => {
          if (!install) await fresh(ctx, active)
          const current = await nova(base)
          ensure(same(current.connector, setup.connector) && (await release(base, id)) === version && active(), conflict)
          const reply = await post(base, install ? "plugins/install" : "plugins/nova/update", "POST", { source }, 180000)
          ensure(reply.id === id && reply.version === version && active(), unconfirmed)
          const after = await nova(base)
          ensure(after.connector.state === "verified" && after.connector.version === version, unconfirmed)
          return catalog(install ? "novaInstalled" : "novaUpdated")
        },
      )
    }
  }
  const artifact = setup.artifact
  if (setup.install.available && artifact)
    add(
      "app",
      "安装 Nova 应用",
      "将在 Bamboo 主机安装 " + artifact.version + " 本机临时签名开发版。请核对 SHA-256 校验值。\n" + artifact.sha256,
      async (active) => {
        const fresh = await nova(base)
        ensure(active() && fresh.install.available && same(fresh.artifact, artifact), conflict)
        await post(base, "plugins/nova/app/install", "POST", { artifact_id: artifact.artifact_id }, 180000)
        ensure(active(), unconfirmed)
        const after = await nova(base)
        ensure(
          after.app?.state === "installed" &&
            after.app.success &&
            after.app.version === artifact.version &&
            after.app.connector_compatible,
          unconfirmed,
        )
        return "Nova 应用已安装。"
      },
    )
  if (setup.start?.available && setup.app?.version)
    add("start", "启动 Nova", "在 Bamboo 主机请求启动 Nova " + setup.app.version + "。", async (active) => {
      const current = await nova(base)
      ensure(
        active() && current.start?.available && current.observation && current.app?.version === setup.app?.version,
        conflict,
      )
      const reply = await post(base, "plugins/nova/app/start", "POST", {
        observed_at: current.observation.observed_at,
        app_version: current.app?.version,
      })
      ensure(reply.action === "start_requested", unconfirmed)
      parseNovaAppSetup(reply.setup)
      return "已请求启动，请在主机上确认应用状态。"
    })
  const server = setup.desktop_server_id
  if (server && setup.app?.success && setup.app.state === "installed" && setup.app.connector_compatible)
    add("restart", "重连桌面", "重新连接已启用的 Nova 桌面服务。", async (active) => {
      const [current, inventory] = await Promise.all([nova(base), loadCatalog(base, "mcp")])
      ensure(
        active() &&
          current.desktop_server_id === server &&
          current.app?.success &&
          current.app.state === "installed" &&
          current.app.connector_compatible &&
          inventory.rows.find((r) => r.id === server)?.toggle?.enabled,
        conflict,
      )
      const result = await post(base, "mcp/servers/" + pathId(server) + "/connect", "POST")
      ensure(result.server_id === server, unconfirmed)
      return "已提交桌面重连请求。"
    })
  return {
    actions,
    message:
      setup.connector.state === "verified"
        ? catalog(setup.app?.state === "installed" ? "novaVerifiedWithApp" : "novaVerified")
        : catalog("novaUnverified"),
  }
}
export function OfficialControls(props: {
  id: string
  context: Context
  busy: boolean
  choose: (action: Action) => void
}) {
  const checked = signal<{ page: Context["page"]; data: Report | null } | undefined>(undefined)
  const pending = signal(false)
  const report = () => {
    const result = checked()
    return result && result.page === props.context.page ? result.data : undefined
  }
  let live = true
  cleanup(() => {
    live = false
  })
  async function load() {
    if (props.busy || pending()) return
    pending.set(true)
    checked.set(undefined)
    const { context, id } = props
    const current = () => live && context.base === props.context.base && id === props.id &&
      context.page === props.context.page
    try {
      const retry = (message: () => string) => {
        if (current()) checked.set({ page: context.page, data: { actions: [], get message() { return message() } } })
      }
      const sameAccount = sameAuthorization(context.base)
      const data = await officialActions(context, id, () => current() && sameAccount(), retry)
      if (current()) checked.set({ page: context.page, data: sameAccount() ? data : null })
    } catch {
      if (current()) checked.set({ page: context.page, data: null })
    } finally {
      if (live) pending.set(false)
    }
  }
  const guided = () => props.context.page?.memoryIssue === "request_failed"
  return (
    <View class="gap-2">
      <If when={guided()}>
        <Text class="text-sm text-foreground">{report()?.message ?? jianduText("unavailable")}</Text>
      </If>
      <If when={props.id === "jiandu"}>
        <Text class="text-xs text-muted-foreground">{jianduText("network")}</Text>
      </If>
      <View class="flex-row flex-wrap gap-2">
        <Button
          compact
          label={
            pending()
              ? catalog("checking")
              : props.id === "jiandu" ? jianduText("check") : catalog("checkConfig").replace("{{name}}", "Nova")
          }
          id={"catalog-setup-" + props.id}
          disabled={props.busy || pending()}
          onPress={() => void load()}
        />
        <Each of={report()?.actions ?? []} key={(a) => a.id}>
          {(a) => (
            <Button
              compact
              id={"catalog-" + props.id + "-" + a().id}
              label={a().title}
              disabled={props.busy}
              onPress={() => {
                const action = a()
                if (props.busy || !report()?.actions.includes(action)) return
                checked.set(undefined)
                props.choose(action)
              }}
            />
          )}
        </Each>
      </View>
      <If when={report() === null}>
        <Text class="text-xs text-destructive">{catalog("configUnavailable")}</Text>
      </If>
      <If when={!!report() && !guided()}>
        <Text class="text-xs text-muted-foreground">{report()?.message}</Text>
      </If>
    </View>
  )
}
