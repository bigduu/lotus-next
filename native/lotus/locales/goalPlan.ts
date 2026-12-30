import { localize } from "../preferences"

// Keep the native fallback aligned with the shared project goal keys.
export const planText = {
  goals_ticket_plan: () => localize(
    "待审核的工单计划",
    "Proposed tickets",
    "待審核的工單計畫",
    "チケットの提案",
    "Tickets proposés",
    "प्रस्तावित टिकट",
  ),
  goals_requires: () => localize(
    "依赖 {{items}}",
    "Depends on {{items}}",
    "依賴 {{items}}",
    "前提 {{items}}",
    "Dépend de {{items}}",
    "निर्भरता {{items}}",
  ),
  goals_ticket_hint_approval: () => localize(
    "创建后，项目经理可自动派发就绪工单。执行命令和验收结果仍需你授权。",
    "The manager may dispatch ready tickets after creation. You still approve commands and accept results.",
    "建立後，專案經理可自動指派已就緒的工單。執行指令和驗收結果仍需你授權。",
    "作成後、マネージャーは準備が整ったチケットを自動で割り当てられます。コマンド実行と成果の承認は引き続きあなたが行います。",
    "Après création, le responsable peut attribuer les tickets prêts. Vous gardez la validation des commandes et des résultats.",
    "बनने के बाद मैनेजर तैयार टिकट अपने आप सौंप सकता है। कमांड और नतीजों की मंज़ूरी आपके पास रहेगी।",
  ),
  goals_create_tickets: () => localize(
    "创建 {{total}} 张工单",
    "Create {{total}} tickets",
    "建立 {{total}} 張工單",
    "チケットを {{total}} 件作成",
    "Créer {{total}} tickets",
    "{{total}} टिकट बनाएँ",
  ),
  goals_reject_plan: () => localize(
    "拒绝并暂停",
    "Decline and pause",
    "拒絕並暫停",
    "却下して一時停止",
    "Refuser et suspendre",
    "अस्वीकार करके रोकें",
  ),
  goals_created_tickets: () => localize(
    "已创建的工单",
    "Created tickets",
    "已建立的工單",
    "作成したチケット",
    "Tickets créés",
    "बनाए गए टिकट",
  ),
  goals_open_ticket: () => localize(
    "查看工单 {{index}}",
    "Open ticket {{index}}",
    "查看工單 {{index}}",
    "チケット {{index}} を開く",
    "Ouvrir le ticket {{index}}",
    "टिकट {{index}} खोलें",
  ),
}
