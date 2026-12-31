import { localize } from "./preferences"

export function ticketState(state: string) {
  switch (state) {
    case "draft":
      return supervisorLabels.draft
    case "ready":
      return supervisorLabels.ready
    case "active":
      return supervisorLabels.active
    case "submitted":
      return supervisorLabels.submitted
    case "accepted":
      return supervisorLabels.accepted
    case "blocked":
      return supervisorLabels.blocked
    case "cancelled":
      return supervisorLabels.cancelled
    default:
      return state
  }
}

// Resolve at render time so an open inspector follows the app language.
export const supervisorLabels = {
  get submitted() {
    return localize("待验收", "Awaiting acceptance", "待驗收", "検収待ち", "En attente de validation", "स्वीकृति बाकी")
  },
  get allTickets() {
    return localize("全部工单", "All tickets", "全部工單", "すべてのチケット", "Tous les tickets", "सभी टिकट")
  },
  get confirm() {
    return localize("确认", "Confirm", "確認", "確認", "Confirmer", "पुष्टि करें")
  },
  get submission() {
    return localize("提交", "Submission", "提交", "提出内容", "Soumission", "सबमिशन")
  },
  get archived() {
    return localize("已归档", "Archived", "已封存", "アーカイブ済み", "Archivé", "संग्रहित")
  },
  get refresh() {
    return localize("刷新", "Refresh", "重新整理", "更新", "Actualiser", "रीफ़्रेश करें")
  },
  get confirmed() {
    return localize("已确认", "Confirmed", "已確認", "確認済み", "Confirmé", "पुष्टि हुई")
  },
  get workdir() {
    return localize(
      "工作目录",
      "Working directory",
      "工作目錄",
      "作業ディレクトリ",
      "Répertoire de travail",
      "कार्य निर्देशिका",
    )
  },
  get unknown() {
    return localize("未知", "Unknown", "未知", "不明", "Inconnu", "अज्ञात")
  },
  get board() {
    return localize("打开看板", "Open board", "開啟看板", "ボードを開く", "Ouvrir le tableau", "बोर्ड खोलें")
  },
  get active() {
    return localize("进行中", "In progress", "進行中", "進行中", "En cours", "जारी")
  },
  get blocked() {
    return localize("阻塞", "Blocked", "受阻", "ブロック中", "Bloqué", "अवरुद्ध")
  },
  get draft() {
    return localize("草稿", "Draft", "草稿", "下書き", "Brouillon", "ड्राफ़्ट")
  },
  get ready() {
    return localize("待派发", "Ready to dispatch", "待派發", "割り当て待ち", "Prêt à être assigné", "सौंपने के लिए तैयार")
  },
  get accepted() {
    return localize("已验收", "Accepted", "已驗收", "検収済み", "Accepté", "स्वीकृत")
  },
  get cancelled() {
    return localize("已取消", "Cancelled", "已取消", "キャンセル済み", "Annulé", "रद्द")
  },
  get processed() {
    return localize(
      "已处理工单",
      "Ticket processed",
      "已處理工單",
      "処理済みのチケット",
      "Ticket traité",
      "टिकट पर कार्रवाई हुई",
    )
  },
  get sequence() {
    return localize("提交序号", "Submission number", "提交序號", "提出番号", "Numéro de soumission", "सबमिशन क्रमांक")
  },
  get ignored() {
    return localize(
      "已忽略此消息",
      "Message dismissed",
      "已忽略此訊息",
      "メッセージを無視しました",
      "Message ignoré",
      "संदेश अनदेखा किया गया",
    )
  },
  get refreshTickets() {
    return localize(
      "刷新工单",
      "Refresh tickets",
      "重新整理工單",
      "チケットを更新",
      "Actualiser les tickets",
      "टिकट रीफ़्रेश करें",
    )
  },
  get budget() {
    return localize("令牌预算", "Token budget", "權杖預算", "トークン予算", "Budget de jetons", "टोकन बजट")
  },
  get checking() {
    return localize(
      "正在核对工单范围…",
      "Checking ticket scope…",
      "正在核對工單範圍…",
      "チケットの対象範囲を確認しています…",
      "Vérification du périmètre des tickets…",
      "टिकटों का दायरा जाँचा जा रहा है…",
    )
  },
  get unclassified() {
    return localize(
      "整个看板的待分类消息",
      "Unclassified messages across the board",
      "整個看板的待分類訊息",
      "ボード全体の未分類メッセージ",
      "Messages à classer sur tout le tableau",
      "पूरे बोर्ड के बिना श्रेणी वाले संदेश",
    )
  },
  get previewOnly() {
    return localize(
      "预览后消息会留在队列中，可以稍后处理。",
      "Previewing leaves the message in the queue for later.",
      "預覽後訊息會留在佇列中，可以稍後處理。",
      "プレビューしてもメッセージはキューに残り、後で処理できます。",
      "Après l’aperçu, le message reste dans la file pour être traité plus tard.",
      "पूर्वावलोकन के बाद संदेश कतार में रहेगा। आप इसे बाद में संभाल सकते हैं।",
    )
  },
  get decision() {
    return localize("等你决定", "Your decision", "等你決定", "判断待ち", "À vous de décider", "आपका निर्णय")
  },
  get decisionChanged() {
    return localize(
      "未能确认当前待办，请刷新后再查看。",
      "Could not verify the pending decision. Refresh to check again.",
      "無法確認當前待辦，請重新整理後再查看。",
      "判断待ちの内容を確認できません。更新して再度確認してください。",
      "Impossible de vérifier la décision en attente. Actualisez pour réessayer.",
      "लंबित निर्णय की पुष्टि नहीं हो सकी। रीफ़्रेश करके फिर से जाँचें।",
    )
  },
  get settled() {
    return localize(
      "此工单已验收，无需你做决定。",
      "This ticket has been accepted. No decision is needed.",
      "此工單已驗收，無需你做決定。",
      "このチケットは検収済みです。判断は不要です。",
      "Ce ticket a été accepté. Aucune décision n’est nécessaire.",
      "यह टिकट स्वीकार हो चुका है। किसी निर्णय की ज़रूरत नहीं है।",
    )
  },
  get oldest() {
    return localize(
      "查看最早一条",
      "View oldest message",
      "檢視最早一則",
      "最も古いメッセージを表示",
      "Afficher le plus ancien message",
      "सबसे पुराना संदेश देखें",
    )
  },
  get proposalSaved() {
    return localize(
      "已有保存的提案，不能忽略。",
      "This message has a saved proposal and cannot be dismissed.",
      "已有儲存的提案，無法忽略。",
      "提案が保存されているため、このメッセージは無視できません。",
      "Une proposition a été enregistrée. Ce message ne peut plus être ignoré.",
      "इस संदेश का प्रस्ताव सहेजा जा चुका है। इसे अनदेखा नहीं किया जा सकता।",
    )
  },
  get readOnly() {
    return localize(
      "此范围只读。",
      "You have read-only access to this scope.",
      "此範圍僅供檢視。",
      "この範囲は読み取り専用です。",
      "Ce périmètre est en lecture seule.",
      "इस दायरे में आप केवल देख सकते हैं।",
    )
  },
  get dismiss() {
    return localize(
      "忽略这条消息",
      "Dismiss message",
      "忽略這則訊息",
      "このメッセージを無視",
      "Ignorer ce message",
      "यह संदेश अनदेखा करें",
    )
  },
  get dismissTitle() {
    return localize(
      "忽略待分类消息",
      "Dismiss unclassified message",
      "忽略待分類訊息",
      "未分類のメッセージを無視",
      "Ignorer le message à classer",
      "बिना श्रेणी का संदेश अनदेखा करें",
    )
  },
  get dismissConfirm() {
    return localize("确认忽略", "Confirm dismissal", "確認忽略", "無視する", "Confirmer", "अनदेखा करने की पुष्टि करें")
  },
  get partial() {
    return localize(
      "当前仅显示部分工单，已停用请求答复。请刷新后核对。",
      "Only some tickets are visible. Replies are disabled. Refresh and check the list.",
      "目前僅顯示部分工單，已停用請求回覆。請重新整理後核對。",
      "一部のチケットのみ表示されているため、リクエストに返信できません。更新してご確認ください。",
      "La liste des tickets est incomplète. Les réponses sont désactivées. Actualisez la liste et vérifiez-la.",
      "केवल कुछ टिकट दिख रहे हैं। अनुरोधों का जवाब फ़िलहाल बंद है। सूची रीफ़्रेश करके जाँचें।",
    )
  },
  get search() {
    return localize("搜索工单", "Search tickets", "搜尋工單", "チケットを検索", "Rechercher des tickets", "टिकट खोजें")
  },
  get query() {
    return localize(
      "搜索标题、目标或编号",
      "Search by title, objective or ID",
      "搜尋標題、目標或編號",
      "タイトル、目標、ID で検索",
      "Rechercher par titre, objectif ou identifiant",
      "शीर्षक, लक्ष्य या आईडी से खोजें",
    )
  },
  get filter() {
    return localize(
      "工单筛选",
      "Filter tickets",
      "篩選工單",
      "チケットを絞り込む",
      "Filtrer les tickets",
      "टिकट फ़िल्टर करें",
    )
  },
  get pending() {
    return localize(
      "待答复和审批",
      "Awaiting reply or approval",
      "待回覆與審批",
      "返信・承認待ち",
      "En attente de réponse ou d’approbation",
      "जवाब या मंज़ूरी बाकी",
    )
  },
  get noResults() {
    return localize(
      "没有匹配的工单",
      "No matching tickets",
      "沒有符合的工單",
      "一致するチケットはありません",
      "Aucun ticket correspondant",
      "कोई मेल खाता टिकट नहीं मिला",
    )
  },
  get criteria() {
    return localize(
      "验收标准",
      "Acceptance criteria",
      "驗收標準",
      "受け入れ基準",
      "Critères d’acceptation",
      "स्वीकृति के मानदंड",
    )
  },
  get focus() {
    return localize(
      "仅查看此工单",
      "Show only this ticket",
      "僅檢視此工單",
      "このチケットのみ表示",
      "Afficher uniquement ce ticket",
      "सिर्फ़ यह टिकट दिखाएँ",
    )
  },
  get accept() {
    return localize(
      "验收提交",
      "Accept submission",
      "驗收提交",
      "提出内容を承認",
      "Accepter la soumission",
      "सबमिशन स्वीकार करें",
    )
  },
  get revise() {
    return localize(
      "退回修改",
      "Request changes",
      "退回修改",
      "修正を依頼",
      "Demander des modifications",
      "बदलाव का अनुरोध करें",
    )
  },
  get reason() {
    return localize("退回理由", "Reason for return", "退回理由", "差し戻し理由", "Motif du retour", "वापस भेजने का कारण")
  },
  get reasonHint() {
    return localize(
      "退回理由（最多 512 字）",
      "Reason for return (up to 512 characters)",
      "退回理由（最多 512 字）",
      "差し戻し理由（512 文字以内）",
      "Motif du retour (512 caractères maximum)",
      "वापस भेजने का कारण (अधिकतम 512 वर्ण)",
    )
  },
  get checkingScope() {
    return localize(
      "正在确认工单范围…",
      "Confirming ticket scope…",
      "正在確認工單範圍…",
      "チケットの対象範囲を確認しています…",
      "Confirmation du périmètre des tickets…",
      "टिकटों के दायरे की पुष्टि हो रही है…",
    )
  },
  get overview() {
    return localize("工单概览", "Ticket overview", "工單概覽", "チケット概要", "Aperçu des tickets", "टिकटों का सारांश")
  },
  get manager() {
    return localize(
      "项目经理 · 项目工单",
      "Project manager · Project tickets",
      "專案經理 · 專案工單",
      "プロジェクトマネージャー · プロジェクトのチケット",
      "Chef de projet · Tickets du projet",
      "प्रोजेक्ट मैनेजर · प्रोजेक्ट टिकट",
    )
  },
  get workers() {
    return localize(
      "执行会话",
      "Worker sessions",
      "執行工作階段",
      "実行セッション",
      "Sessions d’exécution",
      "निष्पादन सत्र",
    )
  },
  get moreSessions() {
    return localize("更多会话", "More sessions", "更多工作階段", "他のセッション", "Plus de sessions", "और सत्र")
  },
  get allowOnce() {
    return localize("允许一次", "Allow once", "允許一次", "今回のみ許可", "Autoriser une fois", "एक बार अनुमति दें")
  },
  get denyOnce() {
    return localize("拒绝一次", "Deny once", "拒絕一次", "今回のみ拒否", "Refuser une fois", "एक बार अस्वीकार करें")
  },
  get allowSession() {
    return localize(
      "本会话允许此资源",
      "Allow this resource for this session",
      "此工作階段允許使用此資源",
      "このセッションでこのリソースを許可",
      "Autoriser cette ressource pour cette session",
      "इस सत्र में इस संसाधन की अनुमति दें",
    )
  },
  get approvalError() {
    return localize(
      "无法核对待审批操作，请刷新。",
      "Could not verify pending approvals. Refresh and try again.",
      "無法核對待審批的操作，請重新整理。",
      "承認待ちの操作を確認できません。更新してください。",
      "Impossible de vérifier les approbations en attente. Actualisez la liste.",
      "लंबित मंज़ूरियों की जाँच नहीं हो सकी। रीफ़्रेश करें।",
    )
  },
  get changed() {
    return localize(
      "原会话已变更，请刷新。",
      "The original session has changed. Refresh and try again.",
      "原工作階段已變更，請重新整理。",
      "元のセッションが変更されました。更新してください。",
      "La session d’origine a changé. Actualisez la liste.",
      "मूल सत्र बदल गया है। रीफ़्रेश करें।",
    )
  },
  get recorded() {
    return localize(
      "已记录，继续状态待核实",
      "Decision recorded. Resumption is unconfirmed.",
      "已記錄，是否繼續執行仍待核對",
      "決定は記録されました。再開は未確認です",
      "Décision enregistrée. Reprise à vérifier.",
      "निर्णय दर्ज हुआ। सत्र फिर शुरू होने की पुष्टि बाकी है।",
    )
  },
  get unconfirmed() {
    return localize(
      "审批未确认，请刷新并核对请求及会话状态。",
      "Decision unconfirmed. Refresh and check the request and session status.",
      "審批未確認，請重新整理並核對請求及工作階段狀態。",
      "承認結果は未確認です。更新してリクエストとセッションの状態をご確認ください。",
      "Décision non confirmée. Actualisez la liste et vérifiez la demande et l’état de la session.",
      "निर्णय की पुष्टि नहीं हुई। रीफ़्रेश करके अनुरोध और सत्र की स्थिति जाँचें।",
    )
  },
  get inbox() {
    return localize("集中审批", "Approval inbox", "集中審批", "承認一覧", "Demandes d’approbation", "मंज़ूरी के अनुरोध")
  },
  get request() {
    return localize("请求", "Request", "請求", "リクエスト", "Demande", "अनुरोध")
  },
  get viewSession() {
    return localize("查看会话", "View session", "檢視工作階段", "セッションを表示", "Voir la session", "सत्र देखें")
  },
  get resource() {
    return localize(
      "授权资源",
      "Resource to authorize",
      "授權資源",
      "許可対象のリソース",
      "Ressource à autoriser",
      "अनुमति का संसाधन",
    )
  },
  get openSession() {
    return localize("打开会话", "Open session", "開啟工作階段", "セッションを開く", "Ouvrir la session", "सत्र खोलें")
  },
  get confirmDecision() {
    return localize(
      "确认决定",
      "Confirm decision",
      "確認決定",
      "決定を確定",
      "Confirmer la décision",
      "निर्णय की पुष्टि करें",
    )
  },
  get budgetVerified() {
    return localize(
      "已核对令牌预算",
      "Token budget verified",
      "已核對權杖預算",
      "トークン予算を確認しました",
      "Budget de jetons vérifié",
      "टोकन बजट की पुष्टि हुई",
    )
  },
  get revision() {
    return localize("版本", "Revision", "版本", "リビジョン", "Version", "संस्करण")
  },
  get budgetTitle() {
    return localize(
      "工单令牌预算",
      "Ticket token budget",
      "工單權杖預算",
      "チケットのトークン予算",
      "Budget de jetons des tickets",
      "टिकटों का टोकन बजट",
    )
  },
  get loadingBudget() {
    return localize(
      "正在读取预算…",
      "Loading budget…",
      "正在讀取預算…",
      "予算を読み込んでいます…",
      "Chargement du budget…",
      "बजट लोड हो रहा है…",
    )
  },
  get enforced() {
    return localize("已执行限额", "Limits enforced", "已套用限額", "上限を適用中", "Plafonds appliqués", "सीमाएँ लागू")
  },
  get unset() {
    return localize("未设置限额", "No limits set", "未設定限額", "上限未設定", "Aucun plafond défini", "सीमाएँ तय नहीं हैं")
  },
  get charged() {
    return localize("已计费", "Charged", "已計費", "計上済み", "Facturés", "शुल्क दर्ज")
  },
  get today() {
    return localize("当日", "Today", "當日", "当日", "Aujourd’hui", "आज")
  },
  get reserved() {
    return localize("预留", "Reserved", "預留", "予約済み", "Réservés", "आरक्षित")
  },
  get unsettled() {
    return localize("待结算", "Pending settlement", "待結算", "精算待ち", "En attente de règlement", "निपटान बाकी")
  },
  get overCap() {
    return localize("超额", "Over limit", "超額", "上限超過", "Dépassement", "सीमा से अधिक")
  },
  get halted() {
    return localize(
      "计量已暂停",
      "Metering paused",
      "計量已暫停",
      "使用量の計測を一時停止中",
      "Mesure de la consommation suspendue",
      "उपयोग की गणना रुकी है",
    )
  },
  get dailyUTC() {
    return localize(
      "每日上限（UTC）",
      "Daily limit (UTC)",
      "每日上限（UTC）",
      "1 日の上限（UTC）",
      "Plafond quotidien (UTC)",
      "दैनिक सीमा (UTC)",
    )
  },
  get daily() {
    return localize("每日上限", "Daily limit", "每日上限", "1 日の上限", "Plafond quotidien", "दैनिक सीमा")
  },
  get total() {
    return localize("总上限", "Total limit", "總上限", "合計上限", "Plafond total", "कुल सीमा")
  },
  get hint() {
    return localize(
      "为 1 至 64 个工单设置上限，留空会移除该项。每个上限须为 1 至 10¹² 的整数。",
      "Set limits for 1 to 64 tickets. Leave a field blank to remove its limit. Use whole numbers from 1 to 10¹².",
      "為 1 至 64 個工單設定上限，留空會移除該項。每個上限須為 1 至 10¹² 的整數。",
      "1～64 件のチケットに上限を設定します。空欄にすると上限が解除されます。1～10¹² の整数を入力してください。",
      "Définissez des plafonds pour 1 à 64 tickets. Laissez un champ vide pour retirer son plafond. Saisissez des entiers de 1 à 10¹².",
      "1 से 64 टिकटों की सीमा तय करें। सीमा हटाने के लिए फ़ील्ड खाली छोड़ें। हर सीमा 1 से 10¹² तक का पूर्णांक होनी चाहिए।",
    )
  },
  get ticketLimit() {
    return localize("工单上限", "Ticket limit", "工單上限", "チケットの上限", "Plafond du ticket", "टिकट सीमा")
  },
  get saveBudget() {
    return localize("保存预算", "Save budget", "儲存預算", "予算を保存", "Enregistrer le budget", "बजट सहेजें")
  },
  get saveTitle() {
    return localize(
      "保存工单预算",
      "Save ticket budget",
      "儲存工單預算",
      "チケット予算を保存",
      "Enregistrer le budget des tickets",
      "टिकट बजट सहेजें",
    )
  },
  get confirmSave() {
    return localize(
      "确认保存",
      "Confirm save",
      "確認儲存",
      "保存を確定",
      "Confirmer l’enregistrement",
      "सहेजने की पुष्टि करें",
    )
  },
  handoff(at: string) {
    return localize(
      `${at} 起可交给 Supervisor 处理`,
      `Supervisor can take over from ${at}`,
      `${at} 起可交由 Supervisor 處理`,
      `${at} 以降は Supervisor に引き継げます`,
      `Le Supervisor peut prendre le relais à partir du ${at}`,
      `${at} से Supervisor को सौंप सकते हैं`,
    )
  },
  replaceBudget(daily: string, total: string, count: number) {
    return localize(
      `将替换当前范围的预算。每日上限 ${daily}，总上限 ${total}，共 ${count} 个工单限额。`,
      `This replaces the budget for the current scope. Daily limit ${daily} · Total limit ${total} · Ticket limits ${count}`,
      `將取代目前範圍的預算。每日上限 ${daily}，總上限 ${total}，共 ${count} 個工單限額。`,
      `現在の範囲の予算を置き換えます。1 日の上限 ${daily}、合計上限 ${total}、個別上限のあるチケット ${count} 件。`,
      `Le budget de ce périmètre sera remplacé. Plafond quotidien ${daily} · Plafond total ${total} · Nombre de tickets plafonnés ${count}`,
      `इस दायरे का बजट बदल जाएगा। दैनिक सीमा ${daily} · कुल सीमा ${total} · अलग सीमा वाले टिकट ${count}`,
    )
  },
}
