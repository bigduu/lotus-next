import { Icon, IconButton, Menu, Modal, TextField } from "../lotus-kit"
import { text as tr, localize as l } from "./preferences"
import { Clipboard, Text, View, signal, token } from "nsh"
import type { Conversation } from "./conversation"
import { projectClient } from "./ProjectService"
import { loopback } from "./LocalChat"
import { QuickTaskDialog } from "./QuickTaskDialog"
import { SessionList } from "./SessionList"

export function Navigation(props: { chat: Conversation; width?: number; close: () => void; collapse: () => void }) {
  const c = props.chat,
    query = signal(""),
    quick = signal(""),
    guide = signal(false),
    supervisorMenu = signal(false),
    newMenu = signal(false)

  const blocked = () => !c.base() || c.busy() || c.connecting()
  const project = () =>
    c.info()?.projectId || c.projectId() || c.list().find((s) => s.id === c.selected())?.project_id || ""
  function projects(tab = "sessions") {
    props.close()
    c.openProjects(tab)
  }
  function task() {
    if (project() && c.features().includes("sessions.project_category_list.v1")) quick.set(project())
    else projects()
  }
  async function supervisor() {
    if (!c.owner() || c.busy() || c.connecting()) return
    const base = c.base()
    c.busy.set(true)
    try {
      const id = await projectClient(base, () => c.base() === base).manager()
      if (base === c.base()) {
        props.close()
        c.busy.set(false)
        c.select(id)
        void c.refreshList()
      }
    } catch {
      c.notice.set(
        l(
          "无法打开 Supervisor 会话，请刷新后重试",
          "Couldn’t open Supervisor. Refresh and try again.",
          "無法開啟 Supervisor，請重新整理後再試。",
          "Supervisor を開けません。更新して再試行してください。",
          "Impossible d’ouvrir Supervisor. Actualisez et réessayez.",
          "Supervisor नहीं खुला। रीफ़्रेश करके फिर कोशिश करें।",
        ),
      )
    } finally {
      c.busy.set(false)
    }
  }
  return (
    <View
      testID="navigation"
      class="h-full border-r border-border"
      style={{ width: props.width ?? 289, backgroundColor: token("sidebar") }}
    >
      <View class="h-[52px] flex-row items-center gap-2 px-3.5">
        <Icon name="brand" size={28} color={token("foreground")} />
        <Text class="flex-1 text-base font-semibold text-foreground">Bodhi</Text>
        <IconButton
          id="projects"
          label={tr("manage_projects_302f96cf")}
          icon="folder"
          disabled={blocked()}
          onPress={() => projects()}
        />
        <IconButton
          id="project-board"
          label={tr("project_work_choose_board")}
          icon="board"
          disabled={blocked()}
          onPress={() => projects("work")}
        />
        <IconButton
          id="project-trees"
          label={tr("worktrees_title")}
          icon="branch"
          disabled={blocked()}
          onPress={() => projects("trees")}
        />
        <IconButton id="collapse" label={tr("collapse_sidebar_bb0b6e36")} icon="panel" onPress={props.collapse} />
      </View>
      <View class="gap-2 px-3">
        <View class="h-8 flex-row items-center rounded-lg pr-1 hover:bg-accent">
          <View
            testID="supervisor"
            role="button"
            focusable
            accessible
            accessibilityLabel="Supervisor"
            disabled={!c.owner() || c.busy() || c.connecting()}
            class="h-8 flex-1 flex-row items-center gap-2 px-3"
            onPress={() => void supervisor()}
          >
            <Icon name="target" />
            <Text class="flex-1 text-sm text-foreground">Supervisor</Text>
          </View>
          <Menu
            id="actions-bamboo-default-supervisor"
            open={supervisorMenu()}
            setOpen={supervisorMenu.set}
            width={166}
            align="end"
            trigger={
              <View
                testID="more-bamboo-default-supervisor"
                role="button"
                focusable
                accessible
                accessibilityLabel={l(
                  "Supervisor 操作",
                  "Supervisor actions",
                  "Supervisor 操作",
                  "Supervisor の操作",
                  "Actions de Supervisor",
                  "Supervisor के विकल्प",
                )}
                disabled={blocked()}
                class="size-6 items-center justify-center rounded-md hover:bg-card"
              >
                <Icon name="more" />
              </View>
            }
            options={[
              {
                id: "manage",
                label: l(
                  "管理范围与工单",
                  "Manage scope and work items",
                  "管理範圍與工單",
                  "範囲とチケットを管理",
                  "Gérer le périmètre et les tickets",
                  "दायरा और वर्क आइटम प्रबंधित करें",
                ),
                disabled: !c.owner(),
              },
              { id: "copy", label: tr("copy_session_id_7df96a6b") },
            ]}
            choose={(key) => {
              if (key === "manage" && c.owner()) projects("supervisor")
              if (key === "copy")
                void Clipboard.writeText("bamboo-default-supervisor")
                  .then((result) => {
                    if (result === "failed")
                      c.notice.set(
                        l(
                          "复制失败",
                          "Copy failed",
                          "複製失敗",
                          "コピーできません",
                          "Échec de la copie",
                          "कॉपी नहीं हो सका",
                        ),
                      )
                  })
                  .catch(() =>
                    c.notice.set(
                      l(
                        "复制失败",
                        "Copy failed",
                        "複製失敗",
                        "コピーできません",
                        "Échec de la copie",
                        "कॉपी नहीं हो सका",
                      ),
                    ),
                  )
            }}
          />
        </View>
        <View class="h-[38px] flex-row items-center rounded-2xl border border-border bg-background px-1 shadow-sm">
          <View
            testID="new-chat"
            role="button"
            accessible
            focusable
            accessibilityLabel={tr("new_session_58e21b87")}
            disabled={blocked()}
            class="h-8 flex-1 flex-row items-center gap-2 rounded-xl px-2 hover:bg-accent disabled:opacity-50"
            onPress={() => {
              c.select("")
              props.close()
            }}
          >
            <Icon name="new" color={token("foreground")} />
            <Text class="flex-1 text-sm font-medium text-foreground">{tr("new_session_58e21b87")}</Text>
          </View>
          <View class="h-4 w-px bg-border" />
          <Menu
            id="new-options"
            open={newMenu()}
            setOpen={newMenu.set}
            align="end"
            width={184}
            trigger={
              <View
                role="button"
                focusable
                accessible
                accessibilityLabel={tr("discussion_manage_new_actions")}
                testID="new-options-button"
                class="size-8 items-center justify-center rounded-full hover:bg-accent"
              >
                <Icon name="down" size={14} />
              </View>
            }
            options={[
              ...(loopback(c.base())
                ? [
                    {
                      id: "local",
                      label: l(
                        "新建本机快速对话",
                        "New local quick chat",
                        "新增本機快速對話",
                        "ローカルクイックチャットを開始",
                        "Nouvelle discussion rapide locale",
                        "नई लोकल त्वरित चैट",
                      ),
                      disabled: blocked(),
                    },
                  ]
                : []),
              {
                id: "project",
                label: l(
                  "选择项目和目录",
                  "Choose project and folder",
                  "選擇專案與目錄",
                  "プロジェクトとフォルダーを選択",
                  "Choisir un projet et un dossier",
                  "प्रोजेक्ट और फ़ोल्डर चुनें",
                ),
                disabled: blocked(),
              },
              {
                id: "task",
                label: l(
                  "项目快速任务",
                  "Quick project task",
                  "專案快速任務",
                  "プロジェクトのクイックタスク",
                  "Tâche rapide du projet",
                  "प्रोजेक्ट का त्वरित कार्य",
                ),
                disabled: blocked(),
              },
              {
                id: "sections",
                label: l(
                  "管理项目分组",
                  "Manage project groups",
                  "管理專案群組",
                  "プロジェクトグループを管理",
                  "Gérer les groupes du projet",
                  "प्रोजेक्ट समूह प्रबंधित करें",
                ),
                disabled: blocked() || !c.owner(),
              },
              { id: "discussion", label: tr("discussion_title"), disabled: blocked() },
              {
                id: "guest",
                label: l(
                  "以访客身份加入讨论组",
                  "Join a discussion as a guest",
                  "以訪客身分加入討論群組",
                  "ゲストとしてディスカッションに参加",
                  "Rejoindre une discussion en tant qu’invité",
                  "अतिथि के रूप में चर्चा में शामिल हों",
                ),
              },
              {
                id: "refresh",
                label: l(
                  "刷新会话",
                  "Refresh sessions",
                  "重新整理工作階段",
                  "セッションを更新",
                  "Actualiser les sessions",
                  "सत्र रीफ़्रेश करें",
                ),
                disabled: blocked(),
              },
            ]}
            choose={(id) => {
              if (id === "task") task()
              else if (id === "local") {
                c.startLocalChat()
                props.close()
              } else if (id === "project") projects("folders")
              else if (id === "sections") projects("sections")
              else if (id === "refresh") void c.refreshList()
              else {
                props.close()
                c.panel.set(id === "guest" ? "discussionGuest" : "discussions")
              }
            }}
          />
        </View>
        <View
          testID="quick-task"
          role="button"
          accessible
          focusable
          accessibilityLabel={tr("quick_task")}
          disabled={blocked()}
          class="h-9 flex-row items-center gap-2 rounded-lg px-3 hover:bg-accent focus:bg-accent disabled:opacity-50"
          onPress={task}
        >
          <Icon name="list" />
          <Text class="flex-1 text-sm text-foreground">{tr("quick_task")}</Text>
          <Icon name="next" size={14} />
        </View>
        <View class="h-9 flex-row items-center gap-2 rounded-lg px-2 hover:bg-accent">
          <Icon name="search" />
          <TextField
            testID="search-sessions"
            accessibilityLabel={tr("search_sessions_feb95554")}
            value={query()}
            placeholder={tr("search_sessions_feb95554")}
            onChange={(e) => query.set(e.value)}
            variant="plain"
            class="h-8 min-w-0 flex-1"
          />
          <If when={!query()}>
            <View
              role="button"
              accessible
              accessibilityLabel={l(
                "搜索会话和命令",
                "Search sessions and commands",
                "搜尋工作階段與命令",
                "セッションとコマンドを検索",
                "Rechercher des sessions et des commandes",
                "सत्र और कमांड खोजें",
              )}
              focusable
              testID="open-palette"
              onPress={() => {
                props.close()
                c.palette.set(true)
              }}
              class="rounded-lg border border-border px-1.5 py-0.5 hover:bg-accent"
            >
              <Text class="text-xs text-muted-foreground">⌘ K</Text>
            </View>
          </If>
          <If when={Boolean(query())}>
            <IconButton
              id="clear-search"
              icon="close"
              label={tr("clear_search_b6f00afa")}
              onPress={() => {
                query.set("")
              }}
            />
          </If>
        </View>
      </View>
      <SessionList chat={c} query={query()} close={props.close} />

      <View class="h-[52px] flex-row items-center border-t border-border pr-3">
        <View
          testID="settings"
          role="button"
          accessible
          focusable
          accessibilityLabel={tr("system_settings_68ea5dd4")}
          onPress={() => {
            props.close()
            c.openPanel("settings")
          }}
          class="h-full flex-1 flex-row items-center gap-2 px-6 hover:bg-accent"
        >
          <Icon name="settings" color={token("foreground")} />
          <Text class="text-sm font-medium text-foreground">{tr("system_settings_68ea5dd4")}</Text>
        </View>
        <IconButton id="guide" label={tr("first_conversation_guide")} icon="help" onPress={() => guide.set(true)} />
      </View>
      <If when={!!quick()}>
        <QuickTaskDialog chat={c} project={quick()} close={() => quick.set("")} />
      </If>
      <If when={guide()}>
        <Modal
          title={tr("first_conversation_guide")}
          action={
            c.groups().length
              ? tr("new_session_58e21b87")
              : c.base()
                ? l(
                    "设置提供方",
                    "Set up a provider",
                    "設定供應商",
                    "プロバイダーを設定",
                    "Configurer un fournisseur",
                    "प्रदाता सेट करें",
                  )
                : l(
                    "设置服务地址",
                    "Set server address",
                    "設定伺服器位址",
                    "サーバーアドレスを設定",
                    "Définir l’adresse du serveur",
                    "सर्वर का पता सेट करें",
                  )
          }
          cancel={() => guide.set(false)}
          confirm={() => {
            guide.set(false)
            props.close()
            if (!c.base()) c.panel.set("connection")
            else if (!c.groups().length) c.panel.set("providers")
            else c.select("")
          }}
        >
          <Text class="text-sm font-medium text-foreground">
            {l(
              "1　连接 Bamboo",
              "1  Connect to Bamboo",
              "1　連線至 Bamboo",
              "1　Bamboo に接続",
              "1  Se connecter à Bamboo",
              "1  Bamboo से जुड़ें",
            )}
          </Text>
          <Text class="text-sm text-muted-foreground">
            {c.base() ||
              l(
                "在系统设置里输入本机或 HTTPS 服务地址。",
                "Enter a local or HTTPS server address in System Settings.",
                "在系統設定中輸入本機或 HTTPS 伺服器位址。",
                "システム設定でローカルまたは HTTPS のサーバーアドレスを入力してください。",
                "Dans les paramètres système, saisissez une adresse locale ou HTTPS.",
                "सिस्टम सेटिंग में लोकल या HTTPS सर्वर का पता दर्ज करें।",
              )}
          </Text>
          <Text class="text-sm font-medium text-foreground">
            {l(
              "2　设置提供方与默认模型",
              "2  Choose a provider and default model",
              "2　設定供應商與預設模型",
              "2　プロバイダーと既定モデルを選択",
              "2  Choisir le fournisseur et le modèle par défaut",
              "2  प्रदाता और डिफ़ॉल्ट मॉडल चुनें",
            )}
          </Text>
          <Text class="text-sm text-muted-foreground">
            {c.groups().length
              ? l(
                  "已读取模型列表，可以在输入框右下角切换模型。",
                  "Models are ready. Switch models in the lower-right corner of the message box.",
                  "模型清單已載入，可在輸入框右下角切換模型。",
                  "モデルを読み込みました。入力欄の右下で切り替えられます。",
                  "Les modèles sont disponibles en bas à droite de la zone de saisie.",
                  "मॉडल तैयार हैं। संदेश बॉक्स के नीचे दाईं ओर मॉडल बदलें।",
                )
              : l(
                  "在「提供方」中添加服务并选择模型。",
                  "Add a service under Providers and select a model.",
                  "在「供應商」中新增服務並選擇模型。",
                  "「プロバイダー」でサービスを追加し、モデルを選択します。",
                  "Ajoutez un service dans Fournisseurs et sélectionnez un modèle.",
                  "प्रदाता में सेवा जोड़ें और मॉडल चुनें।",
                )}
          </Text>
          <Text class="text-sm font-medium text-foreground">
            {l(
              "3　开始对话",
              "3  Start a conversation",
              "3　開始對話",
              "3　会話を開始",
              "3  Démarrer une conversation",
              "3  बातचीत शुरू करें",
            )}
          </Text>
          <Text class="text-sm text-muted-foreground">
            {l(
              "新建会话，或从项目里选择工作目录。确认权限模式后，输入问题并发送。",
              "Start a session or choose a project folder. Check the permission mode, then type and send your question.",
              "建立工作階段，或從專案中選擇工作目錄。確認權限模式後，輸入問題並傳送。",
              "セッションを開始するか、プロジェクトで作業フォルダーを選択します。権限モードを確認して質問を送信してください。",
              "Ouvrez une session ou choisissez un dossier du projet. Vérifiez les autorisations, puis saisissez et envoyez votre question.",
              "नया सत्र खोलें या प्रोजेक्ट का फ़ोल्डर चुनें। अनुमति मोड जाँचें, फिर अपना सवाल लिखकर भेजें।",
            )}
          </Text>
        </Modal>
      </If>
    </View>
  )
}
