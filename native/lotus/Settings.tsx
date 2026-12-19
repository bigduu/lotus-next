import { cleanup, effect, signal, Storage, Text, token, View, Scroll, windowSize, type InputRef } from "nsh"
import { Input } from "nsh/base"
import { settingsScopes, canOpenSettingsTab, type SettingsTab } from "../../src/solid/shell/settingsSections"
import { ADVANCED_ONLY_SETTINGS_TABS } from "../../src/shared/store/experienceTabs"
import { Icon, IconButton } from "./Icons"
import { text } from "./preferences"
import { checkOwner, groups, glyph, title, filterGroups, hintFor } from "./settingsCatalog"
import { focusRing } from "./theme"
import { Button, Modal } from "./ui"
import { SelectField } from "./SelectField"
import { card, GeneralSettings } from "./GeneralSettings"
import { ProviderSettings } from "./ProviderSettings"
import { CatalogSettings } from "./CatalogSettings"
import { RuntimeSettings } from "./RuntimeSettings"
import type { Conversation } from "./conversation"

const runtime = ["system", "notifications", "env", "clusters", "metrics", "config-share"]
const provider = ["providers", "model-limits", "retry"]
const foldedKey = "lotus.settings.folded-groups.v1"
const desktop = () => windowSize().width >= 768

function ConnectionSettings(props: {
  chat: Conversation
  check: () => void
  owner: boolean
  writing: boolean
  secondary?: Conversation
}) {
  const c = props.chat
  const remote = signal(!!c.base() && !/^https?:\/\/(127\.0\.0\.1|localhost)(:|$)/.test(c.base()))
  const method = signal<"password" | "device">("password"),
    secret = signal("")
  const locked = () => props.writing || c.busy() || c.connecting() || c.peerLocked()
  const leaving = signal<"connect" | "disconnect" | null>(null)
  function change(action: "connect" | "disconnect") {
    if (locked()) return
    if (c.base() && leaving() !== action) {
      leaving.set(action)
      return
    }
    const input = { remote: remote(), method: method(), secret: secret() }
    secret.set("")
    leaving.set(null)
    if (c.base()) {
      props.secondary?.disconnect()
      c.disconnect()
    }
    if (action === "connect") void c.connect(c.address(), undefined, input)
  }
  const connect = () => change("connect")
  return (
    <View class={card}>
      <View class="gap-3 py-5">
        <Text class="text-sm font-medium text-foreground">后端连接</Text>
        <View class="flex-row items-center gap-2">
          <SelectField
            id="connection-mode"
            value={remote() ? "remote" : "local"}
            width={154}
            label="连接方式"
            disabled={c.connecting()}
            options={[
              { value: "local", label: "本机 Bamboo" },
              { value: "remote", label: "远程 HTTPS" },
            ]}
            onChange={(v) => {
              secret.set("")
              remote.set(v === "remote")
            }}
          />
          <Text class="min-w-0 flex-1 text-xs text-muted-foreground">
            {remote() ? "仅连接你信任的 HTTPS 服务器，凭据不写入磁盘。" : "localhost 或 127.0.0.1"}
          </Text>
        </View>
        <View class="flex-row items-center gap-2">
          <Input
            testID="backend-url"
            accessibilityLabel="Bamboo 服务地址"
            value={c.address()}
            placeholder="http://127.0.0.1:9562"
            disabled={c.connecting()}
            onChange={(e) => {
              secret.set("")
              c.address.set(e.value)
            }}
            onSubmit={connect}
            focusStyle={focusRing()}
            class="h-10 min-w-0 flex-1 rounded-[10px] border border-input px-3 text-sm text-foreground"
          />
          <Button
            variant="primary"
            id="connect"
            label={c.connecting() ? "连接中…" : "连接"}
            disabled={locked()}
            onPress={connect}
          />
        </View>
        <View class="flex-row items-center gap-2">
          <SelectField
            id="auth-method"
            value={method()}
            width={132}
            label="验证方式"
            disabled={c.connecting()}
            options={[
              { value: "password", label: "访问密码" },
              { value: "device", label: "设备令牌" },
            ]}
            onChange={(v) => {
              secret.set("")
              method.set(v === "device" ? "device" : "password")
            }}
          />
          <Input
            testID="auth-value"
            masked
            autoComplete="off"
            value={secret()}
            accessibilityLabel="连接凭据"
            placeholder={remote() ? "仅在本次连接使用" : "若未开启验证可留空"}
            onChange={(e) => secret.set(e.value)}
            disabled={c.connecting()}
            onSubmit={connect}
            class="h-10 min-w-0 flex-1 rounded-[10px] border border-input px-3 text-sm text-foreground"
          />
        </View>
        <If when={!!leaving()}>
          <Modal
            title={leaving() === "connect" ? "重新连接 Bamboo？" : "断开 Bamboo 连接？"}
            description="这会关闭分屏，清除两栏尚未发送的草稿、图片和当前连接凭据。已发送的会话保留在服务端。"
            action={leaving() === "connect" ? "断开并重新连接" : "确认断开"}
            danger
            disabled={locked()}
            cancel={() => leaving.set(null)}
            confirm={() => {
              const action = leaving()
              if (action) change(action)
            }}
          />
        </If>
        <If when={Boolean(c.notice())}>
          <Text class="text-sm text-destructive">{c.notice()}</Text>
        </If>
        <If when={Boolean(c.base())}>
          <View class="flex-row items-center gap-2">
            <Text class="flex-1 text-sm text-muted-foreground">{c.base()}</Text>
            <Button id="disconnect" label="断开" disabled={locked()} onPress={() => change("disconnect")} compact />
            <If when={!props.owner}>
              <Button id="check-settings-access" label="重新检查权限" onPress={props.check} />
            </If>
          </View>
        </If>
      </View>
    </View>
  )
}

export function Settings(props: { chat: Conversation; secondary?: Conversation; initial: SettingsTab }) {
  const c = props.chat
  const tab = signal<SettingsTab>(props.initial),
    query = signal(""),
    folded = signal<string[]>([])
  const access = signal<"loading" | "owner" | "device" | "error">("device")
  const writing = signal(false),
    dirty = signal(false),
    leave = signal<{ tab: SettingsTab | null } | null>(null)
  const owner = () => access() === "owner"
  const advanced = () => c.preferences.prefs().advanced
  const matches = () => filterGroups(query().trim(), advanced())
  const allFolded = () => matches().every((g) => folded().includes(g.id))
  let search: InputRef | undefined,
    gone = false,
    requestId = 0,
    changed = false,
    composing = false
  cleanup(() => {
    gone = true
  })
  async function verify(base: string) {
    const seq = ++requestId
    access.set(base ? "loading" : "device")
    if (!base) return
    try {
      const ok = await checkOwner(base)
      if (!gone && seq === requestId && base === c.base()) access.set(ok ? "owner" : "device")
    } catch {
      if (!gone && seq === requestId && base === c.base()) access.set("error")
    }
  }
  effect(() => void verify(c.base()))
  void Storage.getItem(foldedKey)
    .then((v) => {
      if (gone || changed || !v) return
      const raw = JSON.parse(v)
      if (Array.isArray(raw)) folded.set(groups.filter((g) => raw.includes(g.id)).map((g) => g.id))
    })
    .catch(() => {})
  function fold(next: string[]) {
    changed = true
    folded.set(next)
    void Storage.setItem(foldedKey, JSON.stringify(next)).catch(() => {})
  }
  function activate(id: SettingsTab | null) {
    dirty.set(false)
    leave.set(null)
    if (id === null) {
      c.panel.set(null)
      return
    }
    if (!advanced() && ADVANCED_ONLY_SETTINGS_TABS.has(id)) c.preferences.change({ advanced: true })
    const group = groups.find((g) => g.tabs.includes(id))
    if (group && folded().includes(group.id)) fold(folded().filter((key) => key !== group.id))
    tab.set(id)
    query.set("")
  }
  function choose(id: SettingsTab | null) {
    if (writing()) return
    if (dirty() && id !== tab()) leave.set({ tab: id })
    else if (id === tab()) query.set("")
    else activate(id)
  }
  const check = () => void verify(c.base())
  const ask = () =>
    !c.base()
      ? "请先连接 Bamboo 服务。"
      : access() === "loading"
        ? "正在检查设置权限…"
        : access() === "error"
          ? "无法核实服务器的设置权限。"
          : "当前连接无权管理服务器设置。"
  const clear = () => {
    query.set("")
    search?.focus()
  }
  return (
    <View testID="settings-page" class="h-full w-full flex-1 bg-background">
      <View
        class={
          desktop()
            ? "h-16 flex-row items-center gap-5 border-b border-border px-7"
            : "h-12 flex-row items-center gap-3 border-b border-border px-3"
        }
      >
        <View
          testID="settings-back"
          disabled={writing()}
          role="button"
          accessible
          focusable
          accessibilityLabel={text("back_to_chat_5b8ac6b1")}
          class="h-9 flex-row items-center gap-1.5 rounded-lg px-1 hover:bg-accent"
          onPress={() => choose(null)}
        >
          <Icon name="arrowLeft" color={token("foreground")} />
          <If when={windowSize().width > 430}>
            <Text class="text-sm text-foreground">{text("back_to_chat_5b8ac6b1")}</Text>
          </If>
        </View>
        <View class="h-5 border-l border-border" />
        <Text class="min-w-0 flex-1 truncate text-base font-semibold text-foreground">
          {text("system_settings_68ea5dd4")}
        </Text>
        <If when={writing()}>
          <Text class="text-sm text-muted-foreground">正在保存…</Text>
        </If>
        <If when={!owner() && tab() !== "system"}>
          <Button
            id="open-backend"
            compact
            label={c.base() ? "连接设置" : "连接 Bamboo"}
            onPress={() => choose("system")}
          />
        </If>
      </View>
      <If when={Boolean(c.preferences.error())}>
        <Text class="px-4 py-2 text-sm text-destructive">{c.preferences.error()}</Text>
      </If>
      <View class={desktop() ? "min-h-0 flex-1 flex-row" : "min-h-0 flex-1"}>
        <If
          when={desktop()}
          else={
            <View class="border-b border-border bg-sidebar px-3 py-2">
              <SelectField
                id="settings-category"
                disabled={writing()}
                label={text("system_settings_68ea5dd4")}
                searchable
                value={tab()}
                options={filterGroups("", advanced()).flatMap((g) =>
                  g.tabs.map((id) => ({ value: id, label: title(id), group: text(g.id) })),
                )}
                onChange={(id) => choose(id as SettingsTab)}
              />
            </View>
          }
        >
          <View testID="settings-nav" class="w-[236px] border-r border-border bg-sidebar">
            <View
              class="mx-3 mb-2 mt-4 h-9 flex-row items-center gap-2 rounded-[10px] border border-border bg-background pl-2.5 pr-1"
              focusWithinStyle={focusRing()}
            >
              <Icon name="search" size={15} />
              <Input
                testID="settings-search"
                ref={(node) => {
                  search = node
                }}
                accessibilityLabel={text("settings_search")}
                value={query()}
                placeholder={text("settings_search")}
                class="h-full min-w-0 flex-1 text-sm text-foreground"
                onChange={(e) => query.set(e.value)}
                onCompositionChange={(e) => {
                  composing = e.composing
                }}
                onKeyDown={(e) => {
                  if (!composing && e.key === "Escape") clear()
                }}
                onSubmit={() => {
                  const id = matches()[0]?.tabs[0]
                  if (id && !composing && query().trim()) choose(id)
                }}
              />
              <If
                when={!!query()}
                else={
                  <IconButton
                    id="settings-fold"
                    icon="fade"
                    label={text(allFolded() ? "settings_unfold_groups" : "settings_fold_groups")}
                    onPress={() => fold(allFolded() ? [] : matches().map((g) => g.id))}
                  />
                }
              >
                <IconButton
                  id="clear-settings-search"
                  icon="close"
                  label={text("clear_search_b6f00afa")}
                  onPress={clear}
                />
              </If>
            </View>
            <Scroll class="min-h-0 flex-1">
              <View class="gap-3 px-4 pb-6 pt-0.5">
                <If when={!matches().length}>
                  <Text class="p-3 text-sm text-muted-foreground">{text("no_matching_options_e4a57cc0")}</Text>
                </If>
                <Each of={matches()} key={(group) => group.id}>
                  {(group) => (
                    <View>
                      <View
                        role="button"
                        accessible
                        focusable
                        accessibilityLabel={text(group().id)}
                        testID={"fold-" + group().id}
                        disabled={!!query().trim()}
                        class="h-10 flex-row items-center gap-2 px-3"
                        onPress={() =>
                          fold(
                            folded().includes(group().id)
                              ? folded().filter((key) => key !== group().id)
                              : [...folded(), group().id],
                          )
                        }
                      >
                        <Text class="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground">
                          {text(group().id)}
                        </Text>
                        <Icon name={!query().trim() && folded().includes(group().id) ? "next" : "down"} size={13} />
                      </View>
                      <If when={!!query().trim() || !folded().includes(group().id)}>
                        <Each of={group().tabs} key={(id) => id}>
                          {(item) => (
                            <View
                              testID={"tab-" + item()}
                              disabled={writing()}
                              role="button"
                              accessible
                              focusable
                              accessibilityLabel={title(item())}
                              accessibilityState={{ selected: tab() === item() }}
                              class="h-9 flex-row items-center gap-2.5 rounded-[10px] px-3 hover:bg-accent"
                              style={{
                                borderLeftWidth: 3,
                                borderColor: tab() === item() ? token("primary") : "transparent",
                                backgroundColor: tab() === item() ? token("accent") : undefined,
                              }}
                              onPress={() => choose(item())}
                            >
                              <Icon
                                name={glyph(item())}
                                color={token(tab() === item() ? "accent-foreground" : "muted-foreground")}
                              />
                              <Text
                                class={
                                  tab() === item()
                                    ? "min-w-0 flex-1 truncate text-sm font-medium text-accent-foreground"
                                    : "min-w-0 flex-1 truncate text-sm text-muted-foreground"
                                }
                              >
                                {title(item())}
                              </Text>
                              <If when={!advanced() && ADVANCED_ONLY_SETTINGS_TABS.has(item())}>
                                <Text class="text-xs text-muted-foreground">{text("advanced_d6e61888")}</Text>
                              </If>
                            </View>
                          )}
                        </Each>
                      </If>
                    </View>
                  )}
                </Each>
              </View>
            </Scroll>
          </View>
        </If>
        <Each of={[tab()]} key={(id) => id}>
          {(current) => (
            <Scroll testID="settings-scroll" class="min-h-0 min-w-0 flex-1 bg-muted/38">
              <View
                class={
                  desktop()
                    ? current() === "providers"
                      ? "mx-auto w-full max-w-[848px] gap-5 px-14 pb-12 pt-11"
                      : "mx-auto w-full max-w-[944px] gap-5 px-14 pb-12 pt-11"
                    : "mx-auto w-full gap-4 px-3 pb-8 pt-4"
                }
              >
                <View class="gap-2">
                  <Text testID="settings-title" class="text-2xl font-semibold text-foreground">
                    {title(current())}
                  </Text>
                  <Text class="text-sm leading-5 text-muted-foreground">{hintFor(current())}</Text>
                </View>
                <If when={current() === "general"}>
                  <GeneralSettings chat={c} choose={choose} owner={owner()} />
                </If>
                <If when={current() === "system"}>
                  <ConnectionSettings
                    writing={writing()}
                    secondary={props.secondary}
                    chat={c}
                    owner={owner()}
                    check={check}
                  />
                </If>
                <If
                  when={canOpenSettingsTab(current(), owner())}
                  else={
                    <View class="items-start gap-4 rounded-2xl border border-border bg-background p-6">
                      <Text class="text-sm text-foreground">{ask()}</Text>
                      <If when={access() !== "loading"}>
                        <Button id="connect-from-tab" label="设置服务地址" onPress={() => choose("system")} />
                      </If>
                    </View>
                  }
                >
                  <If when={provider.includes(current())}>
                    <ProviderSettings
                      magpie={c.capabilities().includes("magpie.handoff.v1")}
                      tab={current()}
                      base={c.base()}
                      onSaved={c.refreshDefaults}
                      onWriting={writing.set}
                      onDirty={dirty.set}
                    />
                  </If>
                  <If when={runtime.includes(current())}>
                    <RuntimeSettings
                      chat={c}
                      advanced={advanced()}
                      onSessionsChanged={async (ids) => {
                        const origin = c.base()
                        if (!origin) return
                        await Promise.all(
                          [c, props.secondary].map(async (pane) => {
                            if (!pane || pane.base() !== origin) return
                            pane.afterCleanup(ids)
                            await pane.refreshList()
                          }),
                        )
                      }}
                      onInvalidate={c.invalidateRouting}
                      onSaved={c.reloadSettings}
                      onWriting={writing.set}
                      supportsStateFirst={c.supportsStateFirst()}
                      tab={current()}
                      base={c.base()}
                      owner={owner()}
                      onDirty={dirty.set}
                    />
                  </If>
                  <If
                    when={
                      settingsScopes[current()] === "server" &&
                      !provider.includes(current()) &&
                      !runtime.includes(current())
                    }
                  >
                    <CatalogSettings
                      sessionId={c.selected()}
                      tab={current()}
                      base={c.base()}
                      onSaved={c.applyPermissionDefault}
                      onPolicyUnknown={() => c.applyPermissionDefault("default")}
                      onWriting={writing.set}
                      onDirty={dirty.set}
                    />
                  </If>
                </If>
              </View>
            </Scroll>
          )}
        </Each>
      </View>
      <If when={!!leave()}>
        <Modal
          title="放弃尚未保存的更改？"
          description={title(tab())}
          danger
          action={text("provider_discard_confirm")}
          cancel={() => leave.set(null)}
          confirm={() => activate(leave()?.tab ?? null)}
        />
      </If>
    </View>
  )
}
