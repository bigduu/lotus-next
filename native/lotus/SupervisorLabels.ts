import { localize } from "./preferences"

export const supervisorLabels = {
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
}
