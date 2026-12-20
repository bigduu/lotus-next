import type { LabelKey } from "../preferences"

export const settingsShared = {
  retry_max_attempts: ["最大嘗試次數", "最大試行回数", "Nombre maximal de tentatives", "अधिकतम प्रयास"],
  retry_max_attempts_hint: [
    "包含首次在內共 1–12 次。設為 1 即不重試。",
    "初回を含む試行回数（1–12）。1 の場合は再試行しません。",
    "De 1 à 12, première tentative incluse. La valeur 1 désactive les nouvelles tentatives.",
    "पहले प्रयास सहित कुल 1–12 प्रयास। 1 चुनने पर दोबारा प्रयास नहीं होगा।",
  ],
  retry_attempt_timeout: [
    "回應標頭逾時（毫秒）",
    "応答ヘッダーのタイムアウト（ミリ秒）",
    "Délai des en-têtes de réponse (ms)",
    "जवाब के हेडर की समय सीमा (मि.से.)",
  ],
  retry_attempt_timeout_hint: [
    "1000–600000。逾時將重送整個請求本文，請設為遠高於實際首位元組延遲的值。",
    "1000–600000。時間切れでリクエスト本文全体を再送するため、最初のバイトまでの時間より十分に長く設定してください。",
    "1000–600000. À expiration, tout le corps de la requête est renvoyé. Prévoyez un délai bien supérieur au temps de réception du premier octet.",
    "1000–600000। समय बीतने पर पूरा अनुरोध दोबारा भेजा जाता है। पहले बाइट की देरी से काफ़ी अधिक समय रखें।",
  ],
  retry_total_budget: ["總預算（毫秒）", "合計時間（ミリ秒）", "Durée totale (ms)", "कुल समय (मि.से.)"],
  retry_total_budget_hint: [
    "1000–3600000。同一請求的所有嘗試共用。",
    "1000–3600000。同じリクエストの全試行で共有されます。",
    "1000–3600000. Partagée entre les tentatives d’une même requête.",
    "1000–3600000। एक अनुरोध के सभी प्रयासों का साझा समय।",
  ],
  retry_base_delay: ["初始退避（毫秒）", "初回の待機時間（ミリ秒）", "Délai initial (ms)", "प्रारंभिक विलंब (मि.से.)"],
  retry_base_delay_hint: [
    "1–300000。指數退避的首次間隔。",
    "1–300000。指数バックオフの最初の間隔です。",
    "1–300000. Premier intervalle du délai exponentiel.",
    "1–300000। बढ़ते विलंब का पहला अंतराल।",
  ],
  retry_max_delay: ["最大退避（毫秒）", "最大待機時間（ミリ秒）", "Délai maximal (ms)", "अधिकतम विलंब (मि.से.)"],
  retry_max_delay_hint: [
    "1–300000。每次等待時間的上限。",
    "1–300000。1 回の待機時間の上限です。",
    "1–300000. Limite de chaque attente.",
    "1–300000। हर बार प्रतीक्षा की अधिकतम अवधि।",
  ],
  retry_description: [
    "僅重試建立初始回應。已成功的串流不會重播。",
    "最初の応答の確立だけを再試行します。成功したストリームは再送されません。",
    "Seule la réponse initiale est retentée. Un flux déjà établi n’est jamais rejoué.",
    "सिर्फ़ पहला जवाब पाने के लिए फिर से प्रयास होगा। सफल स्ट्रीम दोहराई नहीं जाएगी।",
  ],
  retry_effective_default: [
    "自動重試 · {{v1}} 秒內最多嘗試 {{v0}} 次",
    "自動再試行 · {{v1}} 秒以内に最大 {{v0}} 回",
    "Automatique · {{v0}} tentatives maximum en {{v1}} secondes",
    "स्वचालित · {{v1}} सेकंड में अधिकतम {{v0}} प्रयास",
  ],
  retry_effective_custom: [
    "自訂重試 · {{v1}} 秒內最多嘗試 {{v0}} 次",
    "カスタム再試行 · {{v1}} 秒以内に最大 {{v0}} 回",
    "Personnalisé · {{v0}} tentatives maximum en {{v1}} secondes",
    "कस्टम · {{v1}} सेकंड में अधिकतम {{v0}} प्रयास",
  ],
  retry_effective_unavailable: [
    "目前的 Bamboo 未傳回生效的重試策略。",
    "Bamboo から現在の再試行設定が返されませんでした。",
    "Bamboo n’a pas renvoyé la stratégie de nouvelle tentative active.",
    "Bamboo ने प्रभावी पुनः प्रयास नीति नहीं भेजी।",
  ],

  notification_channels_b2354ceb: ["通知管道", "通知チャンネル", "Canaux de notification", "सूचना चैनल"],
  secret_f67bca8f: ["密鑰", "シークレット", "Secret", "गुप्त कुंजी"],
  tool_5ca6730d: ["工具", "ツール", "Outil", "टूल"],
  memory_7a6335b3: ["記憶", "メモリ", "Mémoire", "मेमोरी"],
  model_c98e118e: ["模型", "モデル", "Modèle", "मॉडल"],
  memory_trend_73d9cf2f: ["記憶趨勢", "メモリの推移", "Évolution de la mémoire", "मेमोरी का रुझान"],
  session_a6328025: ["工作階段", "セッション", "Session", "सत्र"],
  share_providers: ["提供商", "プロバイダー", "Fournisseurs", "प्रदाता"],
  share_subagent: ["子代理模型", "サブエージェントのモデル", "Modèle du sous-agent", "उप-एजेंट मॉडल"],
  default_844b8cc8: ["預設", "既定", "Par défaut", "डिफ़ॉल्ट"],
} as const satisfies Partial<Record<LabelKey, readonly [string, string, string, string]>>
