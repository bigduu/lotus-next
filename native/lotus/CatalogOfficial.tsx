import { catalog } from "./locales/catalog"
import { Button } from "../lotus-kit"
import { Text, View, Clipboard, signal, cleanup } from "nsh"
import { parseJianduSetup, parseNovaAppSetup } from "../../src/services/plugin/setupValidation"
import { compareStableTarget, officialSource } from "../../src/lib/settings/officialPlugins"
import { ensure, conflict, unconfirmed } from "./ProviderAPI"
import { get, loadCatalog, original, pathId } from "./CatalogService"
import { fresh, post, same, type Action, type Context } from "./CatalogActions"
import { versionPattern } from "./CatalogPlugins"

type Report = { message: string; actions: Action[] }
const jiandu = async (base: string) => parseJianduSetup(await get(base, "plugins/jiandu/setup"))
const nova = async (base: string) => parseNovaAppSetup(await get(base, "plugins/nova/app"))
const path = "plugins/official/"
async function release(base: string, id: string) {
  const result = await get(base, path + id + "/release")
  ensure(result.id === id && typeof result.version === "string" && versionPattern.test(result.version))
  return result.version
}
export async function officialActions(ctx: Context, id: string): Promise<Report> {
  const { base, tab } = ctx
  const actions: Action[] = []
  const add = (key: string, title: string, warning: string, run: (active: () => boolean) => Promise<string>) => {
    actions.push({
      id: key,
      title,
      fields: [],
      danger: key !== "copy",
      action: title,
      review: () => warning,
      apply: async (_, active) => {
        const notice = await run(active)
        ensure(active(), unconfirmed)
        return { page: await loadCatalog(base, tab), notice }
      },
    })
  }
  if (id === "jiandu") {
    const report = await jiandu(base)
    const trust = report.trust_action
    if (trust?.available)
      add(
        "trust",
        "信任发布者",
        "将允许此发布者签名的插件在 Bamboo 上安装。请核对发布者 " +
          trust.publisher.label +
          " 和 Ed25519 公钥。\n" +
          trust.publisher.public_key,
        async (active) => {
          const latest = await jiandu(base)
          ensure(active() && same(latest.trust_action, trust), conflict)
          await post(base, path + "jiandu/trust", "POST", {
            expected_revision: trust.expected_revision,
            expected_public_key: trust.publisher.public_key,
          })
          ensure(active(), unconfirmed)
          const fresh = await jiandu(base)
          ensure(fresh.trust.trusted, unconfirmed)
          return "已确认发布者信任设置，请重新检查安装条件。"
        },
      )
    if (report.install.available && report.release) {
      const version = report.release.version
      add(
        "install",
        "安装 Jiandu",
        "将通过 Bamboo 安装官方 Jiandu " + version + " 并注册记忆服务。",
        async (active) => {
          const latest = await jiandu(base)
          ensure(active() && latest.install.available && same(latest.release, report.release), conflict)
          await post(base, path + "jiandu/install", "POST", { version }, 180000)
          ensure(active(), unconfirmed)
          const confirmed = await jiandu(base)
          ensure(confirmed.installed.state === "ready" && confirmed.installed.version === version, unconfirmed)
          return "Jiandu 已安装并通过检查。"
        },
      )
    }
    if (report.installed.state === "ready" && report.external_client)
      add("copy", "复制 MCP 配置", "将 Bamboo 主机的 Jiandu 启动命令和数据目录复制到系统剪贴板。", async (active) => {
        const fresh = await jiandu(base)
        ensure(
          active() &&
            fresh.installed.state === "ready" &&
            fresh.external_client &&
            same(fresh.external_client, report.external_client),
          conflict,
        )
        const result = await Clipboard.writeText(
          JSON.stringify({ mcpServers: { jiandu: fresh.external_client } }, null, 2),
        )
        ensure(result !== "failed", "未能复制配置。")
        return result === "written" ? "已复制 MCP 配置" : "已请求复制 MCP 配置"
      })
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
  const report = signal<Report | null>(null),
    pending = signal(false),
    error = signal(false)
  let live = true
  cleanup(() => {
    live = false
  })
  async function load() {
    if (props.busy || pending()) return
    pending.set(true)
    error.set(false)
    report.set(null)
    const { context, id } = props
    try {
      const result = await officialActions(context, id)
      if (live && context.page === props.context.page) report.set(result)
    } catch {
      if (live) error.set(true)
    } finally {
      if (live) pending.set(false)
    }
  }
  return (
    <View class="gap-2">
      <View class="flex-row flex-wrap gap-2">
        <Button
          compact
          label={
            pending()
              ? catalog("checking")
              : catalog("checkConfig").replace("{{name}}", props.id === "nova" ? "Nova" : "Jiandu")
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
                report.set(null)
                props.choose(action)
              }}
            />
          )}
        </Each>
      </View>
      <If when={error()}>
        <Text class="text-xs text-destructive">{catalog("configUnavailable")}</Text>
      </If>
      <If when={!!report()}>
        <Text class="text-xs text-muted-foreground">{report()?.message}</Text>
      </If>
    </View>
  )
}
