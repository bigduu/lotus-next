import { Scroll, Text, View, windowSize } from "nsh"
import { Button, Checkbox, DialogFrame, IconButton, SelectField, TextField } from "../lotus-kit"
import { catalogText } from "./CatalogService"
import { createSkillImport, type SkillImportProps } from "./SkillImportFlow"
import { nativeText } from "./locales/native"
import { text as t } from "./preferences"

const label = "text-sm font-medium text-foreground"
const muted = "text-sm leading-5 text-muted-foreground"
const body = "text-sm leading-5 text-foreground"

export function SkillImport(props: SkillImportProps) {
  const form = createSkillImport(props)
  const title = () => t(form.step() === "source" ? "skill_import_title" : form.step() === "app" ? "skill_import_app"
    : form.step() === "edit" ? "skill_import_file" : "import_preview_7f1a08e3")
  const skill = () => form.preview()?.skill
  const actions = () => form.step() === "edit" || form.step() === "preview"
  const error = () => {
    const key = form.error() ?? (form.step() === "edit" && form.large() ? "skill_import_too_large" : undefined)
    return key === "ownerCheckUnavailable" ? nativeText(key) : key ? t(key) : ""
  }
  const tools = () => skill()?.tool_refs ?? []
  return (
    <DialogFrame title={title()} onDismiss={form.close} width={610} guardDismiss backdropId="skill-import-backdrop">
      <View testID="skill-import-dialog" class="min-h-0 gap-3 rounded-xl border border-border bg-background p-4 shadow-xl">
        <View class="flex-row items-center gap-2">
          <Text class="min-w-0 flex-1 text-base font-semibold text-foreground">{title()}</Text>
          <IconButton id="skill-import-close" label={t("cancel_2cd0f3be")} icon="close" onPress={form.close}
            disabled={form.activity() === "install"} />
        </View>
        <Scroll class="min-h-0 shrink" style={{ maxHeight: Math.max(126, Math.floor(windowSize().height * 0.92) - 230) }}>
          <View class="gap-3">
            <Text class={muted}>{t(form.step() === "app" ? "skill_import_app_hint" : "skill_import_scope")}</Text>
            <Text class={label}>{form.base}</Text>
            <If when={form.step() === "source"}>
              <View class="gap-2 rounded-lg bg-muted p-3">
                <Button id="skill-from-app" label={t("skill_import_app")} onPress={() => form.loadApps()} />
                <Text class={muted}>{t("skill_import_app_hint")}</Text>
              </View>
              <View class="gap-2 rounded-lg bg-muted p-3">
                <Button id="skill-from-file" label={t("skill_import_file")} onPress={form.fromFile} />
                <Text class={muted}>{t("skill_import_file_hint")}</Text>
              </View>
            </If>
            <If when={form.step() === "app"}>
              <If when={!!form.apps().length}>
                <Text class={label}>{t("skill_import_connected")}</Text>
                <SelectField id="skill-app" label={t("skill_import_connected")} disabled={form.busy()}
                  value={form.server()?.id ?? ""} onChange={(value) => form.loadApps(value)}
                  width={Math.min(540, windowSize().width - 80)}
                  options={form.apps().map((app) => ({ value: app.id, label: catalogText(app.name) + " · " + catalogText(app.id) }))} />
              </If>
              <Each of={form.tools()} key={(tool) => tool.alias}>
                {(tool, index) => (
                  <View class="gap-1 rounded-lg bg-muted p-2">
                    <Checkbox id={"skill-tool-" + index()} label={catalogText(tool().label)} checked={form.selected().includes(tool())}
                      disabled={form.busy()} onChange={() => form.toggle(tool())} />
                    <Text class={muted}>{catalogText(tool().alias)}</Text>
                  </View>
                )}
              </Each>
              <If when={!form.busy() && !form.tools().length && !form.error()}>
                <Text class={muted}>{t(form.apps().length ? "skill_import_no_tools" : "skill_import_no_apps")}</Text>
              </If>
              <If when={!!props.page.onMcp}>
                <Button id="skill-mcp" label={t("skill_import_connect")} disabled={form.busy()} onPress={form.connect} />
              </If>
            </If>
            <If when={form.step() === "edit"}>
              <Text class={label}>{t("skill_import_id")}</Text>
              <TextField testID="skill-id" accessibilityLabel={t("skill_import_id")} placeholder="my-skill" verbatim
                value={form.id()} disabled={form.busy()} onChange={(event) => form.update("id", event.value)} />
              <Text class={muted}>{t("skill_import_id_hint")}</Text>
              <View class="flex-row flex-wrap items-center gap-2">
                <Text class={label}>{t("skill_import_content")}</Text>
                <If when={!form.sourceApp()}>
                  <Button id="skill-choose" compact label={t("skill_import_choose")} disabled={form.busy()} onPress={form.pick} />
                </If>
              </View>
              <TextField testID="skill-markdown" multiline verbatim class="h-44"
                value={form.markdown()} disabled={form.busy()} accessibilityLabel={t("skill_import_content")}
                onChange={(event) => form.update("markdown", event.value)}
                placeholder={["---", "name: meeting-notes", "description: " + t("skill_import_example_summary"),
                  "---", t("skill_import_example_body")].join("\n")} />
            </If>
            <If when={form.step() === "preview" && !!skill()}>
              <Text class={label}>{skill()?.name + " · " + skill()?.id}</Text>
              <Text class={muted}>{skill()?.description}</Text>
              <Text class={label}>{t("skill_import_tools") + " · " + tools().length}</Text>
              <Each of={tools()}>{(item) => <Text class={body}>{item()}</Text>}</Each>
              <Text class={label}>{t("skill_tab_instructions")}</Text>
              <Text testID="skill-preview-instructions" class={body}>{skill()?.prompt}</Text>
              <Checkbox id="skill-enable" label={t("skill_import_enable")} disabled={form.busy()}
                checked={form.enabled()} onChange={form.enabled.set} />
            </If>
          </View>
        </Scroll>
        <If when={form.busy()}><Text class={muted}>{t("loading_4927a53b")}</Text></If>
        <If when={!!error()}>
          <Text testID="skill-import-error" class="text-sm text-destructive">{error()}</Text>
        </If>
        <View class="flex-row flex-wrap items-center justify-end gap-2">
          <If when={form.step() !== "source"}>
            <Button id="skill-import-back" compact label={t("objectives_back")} disabled={form.busy()} onPress={form.back} />
          </If>
          <Button id="skill-import-cancel" compact label={t("cancel_2cd0f3be")} disabled={form.activity() === "install"}
            onPress={form.close} />
          <If when={form.step() === "app"}>
            <If when={!!error()} else={
              <Button id="skill-app-next" compact variant="primary" disabled={form.busy() || !form.selected().length}
                label={t("first_conversation_next")} onPress={form.fromApp} />
            }>
              <Button id="skill-app-retry" compact label={t("retry_b8784c8d")} onPress={() => form.loadApps()} />
            </If>
          </If>
          <If when={actions()}>
            <Button id={form.step() === "preview" ? "skill-install" : "skill-preview"} compact variant="primary"
              label={t(form.step() === "preview" ? "add_7a8a11ea" : "preview_13d61fea")}
              disabled={!form.canPreview()} onPress={form.submit} />
          </If>
        </View>
      </View>
    </DialogFrame>
  )
}
