import { signal, Text, View } from "nsh"
import {
  Button,
  DialogFrame,
  PaneHeading,
  Segments,
  Floating,
  Icon,
  IconButton,
  Menu,
  Modal,
  TextField,
  ToggleRow,
  focusRing,
  hint,
  typography,
} from "../lotus-kit"
import { Example } from "./Example"

function Trigger(props: { id: string; label: string }) {
  return (
    <View
      testID={props.id}
      role="button"
      focusable
      accessible
      accessibilityLabel={props.label}
      focusVisibleStyle={focusRing()}
      class="h-9 flex-row items-center gap-3 rounded-[10px] border border-input px-3 hover:bg-accent"
    >
      <Text class={typography.body}>{props.label}</Text>
      <Icon name="down" size={14} />
    </View>
  )
}

const order = [
  { id: "recent", label: "最近更新" },
  { id: "custom", label: "手动排列", disabled: true },
  { id: "name", label: "按名称" },
  { id: "date", label: "按创建时间" },
]
export function Menus() {
  const menu = signal(false)
  const choice = signal(order[0].id)
  const floating = signal(false)
  const showTime = signal(true)
  const showGroup = signal(false)
  const tip = signal(false)
  return (
    <View class="gap-5">
      <Example title="操作菜单" components="Menu">
        <View class="flex-row flex-wrap items-center gap-3">
          <Menu
            id="sort"
            open={menu()}
            setOpen={menu.set}
            choose={choice.set}
            selected={choice()}
            label="排序方式"
            options={order}
            trigger={<Trigger id="sort-trigger" label="排序方式" />}
          />
          <Text class={typography.body}>{"当前排序 · " + order.find((o) => o.id === choice())?.label}</Text>
        </View>
        <Text class={typography.muted}>用方向键移动，回车选择，Esc 关闭。禁用项会自动跳过。</Text>
      </Example>
      <Example title="浮层" components="Floating">
        <View class="flex-row flex-wrap items-center gap-3">
          <Floating
            open={floating()}
            onOpenChange={floating.set}
            width={240}
            padding={14}
            trigger={<Trigger id="columns" label="显示选项" />}
          >
            <ToggleRow id="show-time" label="时间" value={showTime()} change={showTime.set} />
            <ToggleRow id="show-group" label="分组" value={showGroup()} change={showGroup.set} />
            <Button id="columns-done" label="完成" compact variant="primary" onPress={() => floating.set(false)} />
          </Floating>
          <Text class={typography.body}>
            {["名称", showTime() ? "时间" : "", showGroup() ? "分组" : ""].filter(Boolean).join(" · ")}
          </Text>
        </View>
      </Example>
      <Example title="悬浮提示" components="hint · IconButton">
        <View class="flex-row flex-wrap items-center gap-3">
          <View
            testID="help"
            class="flex-row items-center gap-2 rounded-lg bg-sidebar px-3 py-2"
            tooltip={hint("在控件上方显示")}
          >
            <Icon name="help" />
            <Text class={typography.body}>指向这里</Text>
          </View>
          <IconButton
            id="pin-tip"
            placement="bottom"
            icon="pin"
            label={tip() ? "取消置顶" : "置顶"}
            onPress={() => tip.set(!tip())}
          />
          <Text class={typography.muted}>{tip() ? "已置顶" : "未置顶"}</Text>
        </View>
      </Example>
    </View>
  )
}

function Preview(props: { name: string }) {
  const preview = signal(false)
  const state = signal("ready")
  const dismiss = () => preview.set(false)
  return (
    <Example title="内容预览" components="PaneHeading · DialogFrame">
      <View class="flex-row flex-wrap items-center justify-between gap-3">
        <Segments
          id="preview-state"
          value={state()}
          change={state.set}
          options={[
            { value: "ready", label: "正常" },
            { value: "pending", label: "加载中" },
            { value: "error", label: "出错" },
          ]}
        />
        <Button id="preview-open" label="打开预览" onPress={() => preview.set(true)} />
      </View>
      <If when={preview()}>
        <DialogFrame title="草稿预览" width={456} onDismiss={dismiss}>
          <View class="gap-4 rounded-2xl border border-border bg-background p-5 shadow-xl">
            <PaneHeading
              label={props.name}
              pending={state() === "pending"}
              error={state() === "error" ? "预览加载失败，请点击刷新重试。" : undefined}
              refresh={() => state.set("ready")}
            />
            <If when={state() === "ready"}>
              <Text class={typography.body}>草稿已就绪，可继续修改名称或保存。</Text>
            </If>
            <View class="items-end">
              <Button id="preview-close" label="关闭预览" onPress={dismiss} />
            </View>
          </View>
        </DialogFrame>
      </If>
    </Example>
  )
}

export function Dialogs() {
  const open = signal<"confirm" | "edit" | "delete" | null>(null)
  const name = signal("示例草稿")
  const draft = signal("")
  const message = signal("")
  const cancel = () => open.set(null)
  return (
    <View class="gap-5">
      <Example title="确认操作" components="Modal">
        <Text class={typography.body}>{"当前名称 · " + name()}</Text>
        <View class="flex-row flex-wrap gap-2">
          <Button id="dialog-standard" variant="primary" label="保存" onPress={() => open.set("confirm")} />
          <Button
            id="dialog-edit"
            label="重命名"
            onPress={() => {
              draft.set(name())
              open.set("edit")
            }}
          />
          <Button id="dialog-danger" label="删除" variant="danger" onPress={() => open.set("delete")} />
        </View>
        <Text class={typography.muted}>{message() || "操作只影响本页示例。"}</Text>
      </Example>
      <Preview name={name()} />
      <If when={open() === "confirm"}>
        <Modal
          title="保存草稿？"
          description={name()}
          cancel={cancel}
          action="保存"
          confirm={() => {
            message.set("已保存「" + name() + "」")
            cancel()
          }}
        />
      </If>
      <If when={open() === "edit"}>
        <Modal
          title="重命名"
          compact
          width={384}
          cancel={cancel}
          action="确认"
          disabled={!draft().trim() || draft().trim() === name()}
          confirm={() => {
            name.set(draft().trim())
            message.set("名称已更新")
            cancel()
          }}
        >
          <TextField
            testID="rename"
            accessibilityLabel="新名称"
            value={draft()}
            onChange={(e) => draft.set(e.value)}
            autoFocus
          />
        </Modal>
      </If>
      <If when={open() === "delete"}>
        <Modal
          title="删除草稿？"
          subject={name()}
          description="删除后会恢复示例的默认名称。"
          danger
          alertIcon
          action="删除"
          cancel={cancel}
          confirm={() => {
            message.set("已删除「" + name() + "」")
            name.set("示例草稿")
            cancel()
          }}
        />
      </If>
    </View>
  )
}
