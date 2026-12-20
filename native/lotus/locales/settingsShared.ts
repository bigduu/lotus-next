import type { LabelKey } from "../preferences"

export const settingsShared = {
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
