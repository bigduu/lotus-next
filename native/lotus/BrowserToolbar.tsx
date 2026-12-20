import { computed, effect, Scroll, signal, Text, View, type JSX, type ViewRef } from "nsh"
import { Icon, IconButton, Menu, TextField, focusRing, hint } from "../lotus-kit"
import type { BrowserState, BrowserTabSummary } from "../../src/services/browser/types"
import { readBrowserProfileReport } from "../../src/services/browser/profileMode"
import { localize as l, text as tr } from "./preferences"
import { browserText } from "./BrowserLabels"

export type PanelControls = { switcher: JSX.Element; controls: JSX.Element }
type TabActions = {
  pending: boolean
  onActivate: (id: string) => void
  onClose: (id: string) => void
}
function title(page: { title: string; url: string }) {
  const name = page.title || page.url
  return !name || name === "about:blank" ? tr("new_tab_9c5d3416") : name
}
function BrowserTab(p: TabActions & { tab: BrowserTabSummary; active: boolean }) {
  let item: ViewRef | undefined
  const active = computed(() => p.active)
  const reveal = () => item?.reveal({ horizontal: "nearest", animated: false })
  // Polling refreshes the tab objects every few seconds. Only a real
  // activation should bring this tab back into view after a manual scroll.
  effect(() => {
    if (active()) reveal()
  })
  return (
    <View
      ref={(node) => {
        item = node
        if (active()) reveal()
      }}
      class={
        active()
          ? "h-8 flex-row items-center rounded-[10px] bg-background"
          : "h-8 flex-row items-center rounded-[10px] hover:bg-accent"
      }
    >
      <View
        testID={"web-tab-" + p.tab.tab_id}
        role="button"
        accessible
        focusable
        accessibilityLabel={title(p.tab)}
        accessibilityState={{ selected: active() }}
        focusVisibleStyle={focusRing()}
        tooltip={hint(title(p.tab), false, "bottom")}
        class="h-8 max-w-[128px] flex-row items-center gap-1 rounded-lg pl-2"
        onPress={() => {
          if (!active() && !p.pending) p.onActivate(p.tab.tab_id)
        }}
      >
        <Icon name="globe" size={14} />
        <Text class="min-w-0 shrink truncate text-xs text-foreground">{title(p.tab)}</Text>
      </View>
      <IconButton
        id={"close-tab-" + p.tab.tab_id}
        icon="close"
        label={
          l("关闭标签页", "Close tab", "關閉分頁", "タブを閉じる", "Fermer l’onglet", "टैब बंद करें") + " · " + title(p.tab)
        }
        disabled={p.pending}
        onPress={() => p.onClose(p.tab.tab_id)}
      />
    </View>
  )
}

export function BrowserTabs(p: PanelControls & TabActions & { page: BrowserState | null; onAdd: () => void }) {
  return (
    <View testID="browser-tabs" class="h-10 shrink-0 flex-row items-center border-b border-border bg-muted px-2">
      <If
        when={!!p.page?.tabs?.length}
        else={
          <Text class="min-w-0 flex-1 truncate px-2 text-xs font-medium text-foreground">
            {p.page ? title(p.page) : tr("browser_e19c3b9e")}
          </Text>
        }
      >
        <Scroll testID="web-tabs" horizontal class="h-8 min-w-0 flex-1">
          <View class="flex-row items-center gap-1">
            <Each of={p.page?.tabs ?? []} key={(tab) => tab.tab_id}>
              {(tab) => (
                <BrowserTab
                  tab={tab()}
                  pending={p.pending}
                  active={p.page?.active_tab_id ? p.page.active_tab_id === tab().tab_id : tab().active}
                  onActivate={p.onActivate}
                  onClose={p.onClose}
                />
              )}
            </Each>
          </View>
        </Scroll>
      </If>
      {p.switcher}
      <If when={!!p.page}>
        <IconButton
          id="new-web-tab"
          icon="plus"
          label={tr("new_tab_9c5d3416")}
          onPress={p.onAdd}
          disabled={p.pending}
        />
      </If>
      {p.controls}
    </View>
  )
}

function mode(page: BrowserState) {
  const profile = readBrowserProfileReport(page)
  if (profile.kind !== "reported") return browserText("unknown")
  if (profile.mode === "shared") return tr("browser_shared_badge")
  return tr("browser_clean_badge")
}

export function BrowserToolbar(p: {
  page: BrowserState
  width: number
  address: string
  onChange: (address: string) => void
  go: () => void
  history: (direction: "back" | "forward" | "reload") => void
  pending: boolean
  canFit: boolean
  onFit: () => void
  onRefresh: () => void
  onCapture: (kind: "dom" | "screenshot") => void
  onEnd: () => void
  children?: JSX.Element
}) {
  const more = signal(false)
  const blocked = () => p.pending || !!p.page.pending_dialog
  const compact = () => p.width < 430
  const modeLabel = () => tr("browser_profile_current").replace("{{mode}}", mode(p.page))
  function choose(id: string) {
    if (p.pending) return
    if (id === "refresh") p.onRefresh()
    else if (id === "fit" && p.canFit) p.onFit()
    else if ((id === "dom" || id === "screenshot") && !blocked()) p.onCapture(id)
    else if (id === "close") p.onEnd()
  }
  return (
    <View testID="browser-toolbar" class="h-10 shrink-0 flex-row items-center border-b border-border px-1">
      <IconButton
        id="browser-back"
        label={tr("back_2d1d8c1e")}
        icon="back"
        disabled={!p.page.can_go_back || blocked()}
        onPress={() => p.history("back")}
      />
      <IconButton
        id="browser-forward"
        label={tr("forward_d681c6e2")}
        icon="next"
        disabled={!p.page.can_go_forward || blocked()}
        onPress={() => p.history("forward")}
      />
      <IconButton
        id="browser-reload"
        label={tr("startup_reload")}
        icon="refresh"
        disabled={blocked()}
        onPress={() => p.history("reload")}
      />
      <View class="h-8 min-w-0 flex-1 flex-row items-center rounded-full bg-muted">
        <TextField
          testID="browser-url"
          variant="plain"
          class="h-8 min-w-0 flex-1 pl-3"
          accessibilityLabel={l("地址", "Address", "網址", "アドレス", "Adresse", "पता")}
          value={p.address}
          onChange={(e) => p.onChange(e.value)}
          onSubmit={p.go}
        />
        <IconButton id="browser-go" icon="next" label={tr("open_c771248e")} onPress={p.go} disabled={blocked()} />
      </View>
      <View
        testID="browser-profile"
        accessible
        accessibilityLabel={modeLabel()}
        tooltip={hint(modeLabel(), false, "bottom")}
        class="ml-1 h-8 flex-row items-center gap-1 rounded-full bg-muted px-2"
        style={{ maxWidth: compact() ? 60 : 110 }}
      >
        <If when={!compact()}>
          <Icon name="shield" size={14} />
        </If>
        <Text class="min-w-0 shrink truncate text-xs font-medium text-foreground">{mode(p.page)}</Text>
      </View>
      {p.children}
      <Menu
        id="browser"
        trigger={<IconButton id="browser-more" menuOpen={more()} icon="more" label={tr("more_38844b13")} />}
        align="end"
        width={260}
        open={more()}
        setOpen={more.set}
        choose={choose}
        options={[
          {
            id: "fit",
            glyph: <Icon name="monitor" />,
            disabled: !p.canFit,
            label: l(
              "按面板大小调整网页",
              "Fit the page to this panel",
              "將網頁調整為面板大小",
              "パネルに合わせてページを調整",
              "Adapter la page au panneau",
              "पेज को पैनल के आकार में ढालें",
            ),
          },
          { id: "dom", glyph: <Icon name="terminal" />, label: tr("view_dom_9d10b578"), disabled: blocked() },
          {
            id: "screenshot",
            glyph: <Icon name="download" />,
            disabled: blocked(),
            label: l(
              "保存页面截图",
              "Save screenshot",
              "儲存網頁截圖",
              "スクリーンショットを保存",
              "Enregistrer la capture",
              "स्क्रीनशॉट सहेजें",
            ),
          },
          { id: "refresh", glyph: <Icon name="refresh" />, disabled: p.pending, label: tr("browser_profile_refresh") },
          {
            id: "close",
            glyph: <Icon name="close" />,
            disabled: p.pending,
            danger: true,
            label: browserText("closeSession"),
          },
        ]}
      />
    </View>
  )
}
