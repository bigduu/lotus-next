# Lotus Next

[下载菩提](https://github.com/bigduu/Bodhi-AI/releases/latest) · [Kanban](#kanban) · [交互式回答](#交互式回答) · [跟进任务](#找出任务受阻的原因) · [从源码试用](#从源码试用) · [English](README.md)

Lotus Next 是 [Bamboo](https://github.com/bigduu/Bamboo-agent/blob/dev/README.zh-CN.md) 的交互界面，可以在浏览器里使用，也可以在菩提桌面版里打开。你能直接操作回答中的图表，在同一个会话里跟进任务、查看工具记录和处理审批请求。

**已经安装菩提？** 打开会话即可。如果你在本机运行了内置前端的 Bamboo，访问 [localhost:9562](http://127.0.0.1:9562)。Bamboo 负责运行智能体、调用模型和工具。具体功能取决于界面和服务端版本。

## Kanban

在已有任务的主会话中选择 `/ui`，输入「显示当前会话的进度和 Kanban 看板」。展开受阻的测试卡片，查看它为什么要等构建完成。随着各步骤完成，卡片会在看板上移动，进度从 25% 更新到 100%。

![查看测试卡片的依赖，跟进四项任务直到完成。](docs/demos/kanban-zh.gif)

### 跟进两个子代理

**网站可以上线了吗？** 两个子代理并行检查设计和构建。24 项测试全部通过，点开设计检查的会话，却发现手机页面少了封面图。

![两个子代理先后完成检查，在主会话旁打开设计检查记录。](docs/demos/delegation-zh.gif)

[动手试试](https://bigduu.github.io/Pavilion/tour/?lang=zh) · 分派两个子代理，补上缺失的封面，再决定是否允许执行 `npm test`。交互示例在浏览器本地运行。

**比较团队用量与贡献**。在工作面板打开「子代理」，通过实时树查看委派关系。展开「团队用量与贡献」可对比每位成员的 token 消耗占比和当前有效的看板条目。用量只统计最近 256 条会话指标中匹配的团队成员，缺失记录不计入覆盖人数。点击子代理名称可查看对话。

*录屏来自 Lotus Next 网页界面，使用模拟的 Bamboo 事件。示例结果和动画时长仅用于演示。*

<details>
<summary>切换项目看板和列表，打开移动端布局工单，核对 390 和 768 像素下的验收证据</summary>

![切换项目看板和列表，打开移动端布局工单，核对 390 和 768 像素下的验收证据](docs/demos/project-zh.gif)

</details>

<details>
<summary>查看 npm test 操作请求，仅允许本次执行</summary>

![查看 npm test 操作请求，仅允许本次执行](docs/demos/approval-zh.gif)

</details>

<details>
<summary>并排查看重试次数从 1 改到 3 的差异，展开五项通过的测试</summary>

![并排查看重试次数从 1 改到 3 的差异，展开五项通过的测试](docs/demos/review-zh.gif)

</details>

## 交互式回答

普通聊天默认向模型说明 Lotus 可以显示交互组件。直接询问「周一到周三分别卖了 12、18、15 件，哪天卖得最好？」模型可以选择图表来回答。实际展示取决于模型返回的布局。可在提示词设置的「增强开关」中关闭「自动使用交互式回答」，也可以随时用 `/ui` 明确要求布局。

试试「做一个从 7 开始的计数器，点加一增加 1，点归零变为 0」。[Lotus UI v5](README.md#lotus-ui-v5) 在本地 QuickJS 沙箱中运行交互式 JSX。展开「查看布局」可以检查代码，刷新页面会重置本地选择。修改任务、重试和审批仍使用 Bamboo 原生控件。

咖啡店周六该准备几包杯子？选择 `/ui`，在草稿里补充下面的要求，核对后发送。

> 周五卖了 36 杯浓缩和 44 杯拿铁，周六分别卖了 52 杯和 68 杯，周日是 40 杯和 60 杯。用堆叠条形图选择日期，用滑块把余量设在 0 到 50% 之间。杯子每包 25 个，向上取整算出杯数和整包数。

![选中周六，调高备货余量后，采购量从六包变为七包。](docs/demos/coffee-zh.gif)

周六一共卖了 120 杯。把余量从 10% 调高到 30%，备货量就从 **132 个（6 包）变为 156 个（7 包）**。计算在本机完成。展开「查看布局」可以核对数据和公式。

## 找出任务受阻的原因

在已有任务的根会话里选择 `/ui`，让助手画一张任务依赖图。点选某个步骤，就能看到状态、前置任务和备注。

![顺着网站上线的依赖关系检查文案和图片，发现还缺移动端封面图。](docs/demos/dependencies-zh.gif)

网站为什么还没上线？文案已经确认，点开「准备图片」才发现，缺的是移动端封面图。依赖图会读取会话当前的任务状态，历史回答里的图也会随之更新。

*图表和依赖图均录自网页端，使用示例回答和任务数据，未调用模型或连接真实项目。[相关浏览器测试](e2e/library.spec.ts)*

<details>
<summary>任务审批与重试、数据表和会话管理</summary>

- **在网页对话里比较数据**。选择 `/visual`，在草稿中补充需求和数据后发送。符合 `lotus-ui` 格式的回复可在本地排序，还可按模型提供的字段筛选或查看柱状图。请对照原始数据核实结果。重新打开会话后控件会重置，格式不兼容的回复仍可按 Markdown 阅读。
- **在根会话中查看 Agent 任务**。选择 `/taskview`，补充“先列出受阻数量，再显示进度和任务列表”等要求后发送。模型只需用 `lotus-ui` v2 描述布局，Lotus 从当前会话读取任务。历史回复也会跟随最新数据更新。可按状态筛选、展开查看依赖、阻塞原因和证据。Bamboo 请求授权时，点击「审核操作」可核对操作和资源，按当前策略选择仅本次允许或拒绝。关闭窗口不会提交决定。历史看板也会显示当前会话的待审批操作，审批与单个任务行无关。布局本身不能创建任务或授予权限。子会话和纯文本会话不提供此数据。
- **修改任务或请求重试**。普通根会话空闲时，选择「修改任务」调整待开始或受阻任务的执行方法、优先级和阶段。前置任务已完成的受阻末级任务可选择「重试任务」。点击「查看审批请求」核对 Bamboo 返回的操作，再选择仅本次允许或拒绝。允许修改会直接更新计划，允许重试会启动 Agent，可能重复先前操作。工具调用仍按会话权限策略处理。关闭预览不会提交决定，输入框草稿保持不变。这些操作需要支持任务审批的 Bamboo 版本。
- **实时跟进任务**。查看流式回复、推理过程和工具活动，并回应权限确认或提问对话框。
- **让项目会话井井有条**。切换会话、保留草稿，把会话导出为 Markdown 或 PDF。桌面分栏视图支持第二个可交互的对话窗格。
- **调整工单看板宽度**。看板与聊天并排显示时，拖动看板左侧分隔线即可调整宽度。Lotus 会在本机记住宽度，双击分隔线可恢复自动调整。
- **配置会话背后的工具**。打开 provider、MCP 服务、插件、技能和权限的设置，以及工作流、定时任务等运行时功能（取决于所连接的 Bamboo 版本是否支持）。
- **适配不同屏幕尺寸**。响应式的桌面/移动布局，浅色/深色/跟随系统主题，以及适合受限环境的图形安全模式。

</details>

<details>
<summary>交互式回答的布局格式与控件联动</summary>

- **边生成边操作**。v4 会逐步显示校验过的完整组件，宿主视图等代码块闭合后再显示。数值选择会带到相符的历史消息中，重新加载页面后重置。文本框内容仅保留在当前组件中。小范围单行修改支持按词查看差异，仍可展开完整补丁。
- **组合交互组件**。选择 `/ui`，在草稿里描述需要的图表、表格、任务看板或依赖图。也可以在要求 Agent 修改文件和执行测试时，指定本轮回答包含 Diff 和测试报告。详见[组件示例](src/solid/markdown/library/prompt.ts)。
- **核对组件来源**。会话组件跟随最新任务和待审批操作。本轮记录只读取该次回答里的文件变更、工具图片、命令、测试和用量。模型生成的图表、表单和建议补丁会单独标注，网页预览禁止脚本和外部资源。不要在生成的表单里填写敏感信息。表单结果和命令重跑请求只会加入草稿，请核对后再发送。

### 控件联动示例

下面的 `lotus-ui` 布局用 `cups` 记录选中日期的销量，用 `extra` 记录备货余量，再用 `ceil` 依次算出杯数和整包数。表达式可以引用前面控件或计算结果的标识符。算不出结果时显示横线。

```lotus-ui
{"version":4,"blocks":[
  {"type":"heading","text":"周末咖啡店备货计划"},
  {"type":"bars","id":"cups","label":"每日销量","series":["浓缩","拿铁"],"selected":0,"points":[["周五",36,44],["周六",52,68],["周日",40,60]]},
  {"type":"slider","id":"extra","label":"备货余量","min":0,"max":50,"step":5,"value":10,"unit":"%"},
  {"type":"grid","columns":2,"children":[
    {"type":"value","id":"order","label":"备货数量","expr":["ceil",["/",["*","cups",["+",100,"extra"]],100]],"unit":" 杯"},
    {"type":"value","label":"每包 25 个","expr":["ceil",["/","order",25]],"unit":" 包"}
  ]}
]}
```

v4 布局最多支持 32 个节点、4 层结构和 32,768 个字符。单个表达式最多 64 个节点、8 层结构。无效布局会保留为代码。[渲染入口](src/solid/markdown/library/index.ts) · [浏览器用例](e2e/library.spec.ts)

</details>

<details>
<summary>创建项目并开始会话 · 浏览器演示</summary>

打开「管理项目」，输入项目名，选择 Bamboo 所在电脑上的文件夹。点击「创建」和「在此项目中开始会话」。发送消息前，在输入框上方核对项目目录。

![为 Harbor 项目选择目录、创建项目，在新会话中输入草稿。](docs/demos/project-workspace-zh.gif)

*录制时网页端连接[模拟的项目服务](e2e/project-creation.spec.ts)，最后一条消息保留为草稿，未发送。*

</details>

<details>
<summary>与 Agent 共用浏览器</summary>

在聊天里打开**侧边面板 → 浏览器**。支持 CEF 的 macOS 版 Bodhi 连接本机随附的 Bamboo 时，共享账户和干净会话的标签页都直接显示 Agent 正在操作的同一个 Chromium 页面。标签栏和地址栏由 Lotus 提供。独立网页版和远程服务仍可使用 Bamboo 提供的画面流。

- 打开**浏览器账户模式 → 导入 Cookie…**，选择仅包含当前 HTTPS 主机或本机回环测试站点 Cookie 的 JSON 数组，在 Bodhi 确认框中核对主机。导入可能替换原有登录状态，使用该共享账户的其他聊天和 Agent 也能使用此登录状态。
- 打开**浏览器工具 → 加载已解压的扩展…**，选择来源可信、仅授权指定站点的 Manifest V3 文件夹。点击扩展旁的垃圾桶即可移除。扩展更改在重启 Bodhi 后生效。

这些功能仅在原生共享页面显示。文件选择和确认由 Bodhi 在本机完成，Lotus 只通过桌面接口发送操作名称和标识符。

</details>

<details>
<summary>跟随本机 Magpie 切换模型</summary>

在运行 Bamboo 的电脑上，先用 Magpie 的 Bamboo 插件选择模型，再打开「设置 → 提供方 → 核对 Magpie 选择」，检查网关和协议后应用。若只想保存提供方，不更改聊天默认模型，保持默认选项未勾选即可。

如果界面提供「设为聊天默认供应商，并自动跟随 Magpie 切换模型」，勾选并应用后，在 Magpie 里换到兼容的模型，新会话就会默认使用它。已有会话保留原模型。手动更改聊天默认模型，或在提供方设置中选择「停止跟随 Magpie」即可停止。旧版 Bamboo 仅应用本次选择。

</details>

## 从源码试用

要求：Node.js **22.12+**、npm，以及兼容的 Bamboo 服务。按照 Bamboo 的[安装说明](https://github.com/bigduu/Bamboo-agent#readme)单独启动 Bamboo，让 API 监听 `127.0.0.1:9562`。然后在本目录中运行：

```bash
npm ci
npm run dev -- --host 127.0.0.1
```

打开 **http://127.0.0.1:9563**。如果是全新的后端，请先完成 `bamboo init`；初始设置页会引导你完成后端/桌面配置。如果你的 Bamboo 实例还没有 provider，打开 **设置 → 提供方** 进行配置。先在示例工作区里做一个小任务，然后跟进工具活动和权限确认。

显式指定 host 参数会让开发服务器只监听回环地址；仓库里不带参数的 `npm run dev` 会监听网络。Vite 会把 `/api` 和 `/v2` 代理到 9562 端口的 Bamboo。后端不可用时，无法执行任务，也无法提供依赖服务端的设置。

<details>
<summary>生产构建、组件版本和本地化</summary>

### 生产构建

```bash
npm run build
# 在另一个已安装 Bamboo 的终端中：
bamboo serve --static-dir /absolute/path/to/lotus-next/dist --port 9562
```

Bamboo 就绪后打开 **http://127.0.0.1:9562**。这样使用的就是你刚构建的前端。npm 包提供由 Bamboo 加载的前端资源。

## 源码、npm 包与桌面版本

Bamboo 和菩提默认使用 Lotus Next，并保留旧版 Lotus 前端用于回滚。

源码清单使用 `0.0.0`。已发布的版本与桌面安装包可查 [npm 包](https://www.npmjs.com/package/@bigduu/lotus-next)和 [Bodhi Releases](https://github.com/bigduu/Bodhi-AI/releases)。

## 运行时与本地化

单独托管前端时，用 `VITE_BACKEND_BASE_URL` 配置 Bamboo 地址。
[运行时端点规则](src/runtime/runtimeConfig.ts) · [可用语言](src/shared/i18n/runtime.ts)

</details>

<details>
<summary>macOS 原生预览和组件展厅</summary>

### macOS 原生预览

**Bamboo 桌面版**使用 Lotus Kit 和内置的 Bamboo API 引擎。在 Apple Silicon 上执行 `python3 native/package-macos.py --bamboo --version 2026.12.1 --build 1 /tmp/Bamboo.app`，再用[桌面装配工具](https://github.com/bigduu/Bodhi-AI/tree/dev/native-macos)补齐引擎和浏览器后启动。Bamboo 使用自己的应用标识和数据目录。请保留旧版 Bodhi 及其历史记录。

在本地共享标签页打开 HTTPS 站点或回环测试页，从「浏览器工具」选择当前主机的 Cookie JSON 文件或可信的 Manifest V3 扩展目录。请在系统确认框核对操作。共享账户的其他会话也能使用导入的登录状态。扩展变更在浏览器重启后生效。独立会话和远程服务无法管理本机浏览器资料。

构建时同时指定 `--update-url` 和 `--update-public-key` 可配置 NSH 签名更新。「设置」中可查看更新、下载进度并选择安装时机。客户端会等本地引擎退出后再安装。未配置更新源的预览包需手动更新。

Lotus Native 使用 NSH 0.10.1 和 AppKit。客户端不依赖 Node、npm 包、前端服务器或 WebView。保留仓库中的 `native` 和 `src`，安装 [NSH 和配套的 macOS 运行库](https://github.com/longbridge/nsh/releases/tag/v0.10.1)，在 `native/lotus` 目录运行 `nsh run --target macos`。点「设置服务地址」，连接单独运行的 Bamboo。可使用 localhost、127.0.0.1 或受信任的 HTTPS 服务。登录密码和设备令牌只在内存中使用。

支持流式会话、原生菜单和弹窗、图片附件、已有会话切换 Ultra、工具过程和审批、侧聊、搜索、分屏、项目、工作树、讨论和工作台。项目工单支持看板与列表切换，可查看指定 Sprint 或待规划的工单。支持规划查询的主机可以跨页排序、按优先级和逾期状态筛选。文字搜索和状态下拉框作用于已加载的工单。设置沿用 Lotus 的 7 个分组、18 个入口。修改提供方、权限、MCP、插件或导入配置会影响连接的服务。开启输入预测后，Bamboo 可将草稿与会话上下文发送给 Fast 模型。

在同一目录执行 `nsh check`、`nsh test` 和 `nsh test --target macos` 验证。在仓库根目录执行 `python3 native/package-macos.py "/tmp/Lotus Native.app"`，用新的输出路径生成本地预览包。构建需要 Rust、Cargo、NSH 和 Xcode 命令行工具。包内附带 PDFKit 翻页预览和 Rust Mermaid 渲染器。直接从源码运行时，如未安装这些助手，仍可保存 PDF 和查看图表源代码。加上 `--managed` 可生成 [Bodhi 原生开发包](https://github.com/bigduu/Bodhi-AI/blob/dev/docs/development.zh-CN.md)的装配输入，使用前需装配锁定的引擎。两种方式都不改动已安装的 Bodhi 或其更新渠道。npm 包继续发布网页客户端。

可用功能取决于 Bamboo 和当前权限。讨论组支持房主管理和独立访客加入。从 Supervisor 和项目经理会话进入对应范围的工单、审批、交付和预算。工作台可看任务图、子代理实时消息和文件变更、工作流运行记录，并按会话恢复工具标签。在同一窗口切换会话时可恢复阅读位置。重启后可恢复符合条件的本地文字草稿与讨论组已读进度，附件、敏感消息和远程会话不保证恢复。主动断开连接会清理该服务的本地草稿。远程连接要求身份验证，再次连接仍需登录。插件版本支持预发布与构建后缀，压缩包来源要求 HTTPS 和摘要校验。配置导出默认不包含凭据。包含凭据时，需逐项勾选、设置口令并在核对导出后单独确认复制。删除会话前会重新核实身份和状态，但主机接口无法阻止并发更改。

独立客户端连接支持浏览器的 Bamboo 后，可在浏览器面板选择独立或共享配置。面板默认按比例显示主机画面。点「按面板大小调整网页」会改变主机上的网页尺寸，其他操作同一页面的用户和 Agent 也会看到变化。页面打开后若画面流停在首帧，客户端会尝试补读一次当前页面。浏览器服务可独立依赖 Node 和 Chromium。本地带引擎预览包没有附带这项服务。原生客户端不提供 Cookie 导入或扩展管理。

侧栏、命令面板、项目工单、工作台及 Lotus Kit 通用组件支持简体中文、繁体中文、英语、日语、法语和印地语。个别设置项与旧版错误提示仍会显示中文或英文。

### 原生组件展厅

[Lotus Kit](docs/demos/README.md#lotus-kit) 提供 Lotus Native 使用的公共组件。在 `native/lotus-gallery` 目录运行 `nsh run --target macos`，即可在本地试用组件、切换明暗主题和调整窗口宽度。展厅不需要连接 Bamboo。在同一目录运行 `nsh check` 和 `nsh test` 可验证组件交互。

### Solid 2 组件预览

执行 `npm run dev:solid`，打开 `http://127.0.0.1:9573/solid-preview.html`。
执行 `npm run test:e2e:solid` 可运行 Solid 浏览器用例。侧聊需要 Bamboo 后端声明支持。
[查看侧聊截图](docs/demos/solid-preview-side-chat.png)。

</details>

## 开发与验证

[验证命令](docs/verification.md) · [交付](docs/delivery.md)

## 许可证

项目自有代码和文档采用 [MIT 许可证](./LICENSE)。第三方组件保留各自的许可证和版权声明。
