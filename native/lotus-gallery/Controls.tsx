import { signal, Text, View, windowSize } from "nsh"
import {
  Button,
  Card,
  Checkbox,
  Field,
  FieldGroup,
  IconButton,
  Segments,
  SelectField,
  SettingRow,
  TextField,
  Toggle,
  ToggleRow,
  typography,
  type Glyph,
} from "../lotus-kit"

import { Example } from "./Example"

const icons: { value: Glyph; label: string }[] = [
  { value: "send", label: "发送" },
  { value: "plus", label: "添加" },
  { value: "edit", label: "编辑" },
  { value: "pin", label: "置顶" },
  { value: "settings", label: "设置" },
  { value: "refresh", label: "刷新" },
]

export function Controls() {
  const title = signal("保存")
  const icon = signal(icons[0])
  const enabled = signal(true)
  const compact = signal(false)
  const showIcons = signal(true)
  const last = signal("")
  const press = (name: string) => last.set("已点击「" + name + "」")
  const label = () => title().trim() || "主按钮"
  return (
    <View class="gap-5">
      <Example title="按钮预览" components="Button · IconButton">
        <View class="min-h-24 flex-row flex-wrap items-center justify-center gap-3 rounded-xl bg-sidebar px-3 py-5">
          <Button
            id="primary"
            label={label()}
            variant="primary"
            disabled={!enabled()}
            compact={compact()}
            onPress={() => press(label())}
          />
          <Button id="outline" label="取消" disabled={!enabled()} compact={compact()} onPress={() => press("取消")} />
          <Button
            id="danger"
            label="删除"
            variant="danger"
            disabled={!enabled()}
            compact={compact()}
            onPress={() => press("删除")}
          />
          <Button id="disabled" label="已禁用" disabled compact={compact()} onPress={() => {}} />
          <If when={showIcons()}>
            <View class="flex-row items-center gap-2">
              <IconButton
                id="icon-attach"
                icon="clip"
                label="添加附件"
                disabled={!enabled()}
                onPress={() => press("添加附件")}
              />
              <IconButton
                id="icon-action"
                icon={icon().value}
                label={icon().label}
                primary
                disabled={!enabled()}
                onPress={() => press(icon().label)}
              />
            </View>
          </If>
        </View>
        <Text class={typography.muted}>{last() || "点击按钮查看结果，指向图标查看提示。"}</Text>
      </Example>
      <Example title="输入与选择" components="TextField · SelectField">
        <FieldGroup>
          <Field label="主按钮文字">
            <TextField
              testID="button-text"
              accessibilityLabel="主按钮文字"
              placeholder="主按钮"
              value={title()}
              disabled={!enabled()}
              maxLength={10}
              onChange={(event) => title.set(event.value)}
            />
          </Field>
          <Field label="快捷操作">
            <SelectField
              id="action"
              label="快捷操作"
              options={icons}
              searchable
              disabled={!enabled() || !showIcons()}
              value={icon().value}
              onChange={(value) => {
                const next = icons.find((item) => item.value === value)
                if (next) icon.set(next)
              }}
            />
          </Field>
        </FieldGroup>
      </Example>
      <Example title="状态与尺寸" components="Toggle · Checkbox · Segments">
        <View>
          <ToggleRow id="enable" label="启用示例控件" value={enabled()} change={enabled.set} />
          <View class="mt-3 border-t border-border pt-2">
            <Checkbox
              id="show-icons"
              label="显示图标按钮"
              checked={showIcons()}
              disabled={!enabled()}
              onChange={showIcons.set}
            />
          </View>
          <View class="mt-2 flex-row flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
            <Text class={typography.body}>按钮尺寸</Text>
            <Segments
              compact
              id="button-size"
              value={compact() ? "small" : "regular"}
              disabled={!enabled()}
              options={[
                { value: "regular", label: "常规" },
                { value: "small", label: "紧凑" },
              ]}
              change={(value) => compact.set(value === "small")}
            />
          </View>
        </View>
      </Example>
    </View>
  )
}

const groups = [
  { value: "设计", label: "设计" },
  { value: "开发", label: "开发" },
  { value: "测试", label: "测试" },
]

export function Form() {
  const title = signal("")
  const group = signal("设计")
  const note = signal("")
  const notifications = signal(false)
  const pin = signal(false)
  const saved = signal("")
  const description = () =>
    [title().trim(), group(), note().trim(), notifications() ? "提醒已开" : "提醒已关", pin() ? "已置顶" : ""]
      .filter(Boolean)
      .join(" · ")
  return (
    <View class="gap-5">
      <Example title="编辑示例" components="Card · FieldGroup · Field">
        <FieldGroup>
          <Field label="名称">
            <TextField
              testID="form-name"
              accessibilityLabel="名称"
              placeholder="输入名称"
              value={title()}
              onChange={(e) => title.set(e.value)}
            />
          </Field>
          <Field label="分组">
            <SelectField id="form-group" label="分组" options={groups} value={group()} editable onChange={group.set} />
          </Field>
        </FieldGroup>
        <Field label="备注">
          <TextField
            variant="textarea"
            testID="form-note"
            accessibilityLabel="备注"
            placeholder="输入多行备注"
            value={note()}
            onChange={(e) => note.set(e.value)}
          />
        </Field>
      </Example>
      <Card horizontal>
        <SettingRow title="更新提醒" icon="bell" note="仅切换示例状态，不发送通知。">
          <Toggle id="notifications" label="更新提醒" compact value={notifications()} change={notifications.set} />
        </SettingRow>
        <SettingRow title="列表位置" icon="list" divider stacked={windowSize().width < 450}>
          <Checkbox id="pin" label="置顶显示" checked={pin()} onChange={pin.set} />
        </SettingRow>
      </Card>
      <View class="flex-row items-center gap-4">
        <Text class="min-w-0 flex-1 text-sm text-muted-foreground">
          {saved() ? "已保存 · " + saved() : "离开本页后清除示例数据。"}
        </Text>
        <Button
          id="save"
          label="保存示例"
          variant="primary"
          disabled={!title().trim() || saved() === description()}
          onPress={() => saved.set(description())}
        />
      </View>
    </View>
  )
}
