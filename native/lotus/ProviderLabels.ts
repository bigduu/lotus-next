import { localize, text, type LabelKey } from "./preferences"

// Some Lotus resources still inherit Chinese or English for these controls.
function shared(key: LabelKey, tw: string, ja: string, fr: string, hi: string) {
  const value = text(key)
  return localize(value, value, tw, ja, fr, hi)
}

export const providerLabels = {
  none: () => localize("未指定", "Not set", "未指定", "未指定", "Non défini", "निर्दिष्ट नहीं"),
  keepKey: () =>
    localize(
      "保留当前密钥",
      "Keep current key",
      "保留目前金鑰",
      "現在のキーを保持",
      "Conserver la clé",
      "मौजूदा कुंजी रखें",
    ),
  replaceKey: () =>
    localize(
      "更换 API Key",
      "Replace API key",
      "更換 API 金鑰",
      "API キーを変更",
      "Remplacer la clé API",
      "API कुंजी बदलें",
    ),
  removeKey: () => localize("移除密钥", "Remove key", "移除金鑰", "キーを削除", "Supprimer la clé", "कुंजी हटाएँ"),
  fast: () => localize("快速模型", "Fast model", "快速模型", "高速モデル", "Modèle rapide", "तेज़ मॉडल"),
  enterKey: () =>
    localize(
      "请输入新的 API Key。",
      "Enter a new API key.",
      "請輸入新的 API 金鑰。",
      "新しい API キーを入力してください。",
      "Saisissez une nouvelle clé API.",
      "नई API कुंजी दर्ज करें।",
    ),
  checkProvider: () =>
    localize(
      "请检查提供方设置。",
      "Check the provider settings.",
      "請檢查提供方設定。",
      "プロバイダー設定を確認してください。",
      "Vérifiez les paramètres du fournisseur.",
      "प्रदाता की सेटिंग जाँचें।",
    ),
  verified: () =>
    localize(
      "模型验证通过",
      "Model verified",
      "模型驗證通過",
      "モデルを検証しました",
      "Modèle vérifié",
      "मॉडल सत्यापित हुआ",
    ),
  found: (value: number) =>
    localize(
      "发现 {{value}} 个候选模型，请在下方选择要启用的模型。",
      "Models found · {{value}}. Choose which to enable below.",
      "找到 {{value}} 個候選模型，請在下方選擇要啟用的模型。",
      "候補が {{value}} 件あります。下で有効にするモデルを選択してください。",
      "Modèles détectés · {{value}}. Choisissez ceux à activer ci-dessous.",
      "{{value}} मॉडल मिले। नीचे वे मॉडल चुनें जिन्हें चालू करना है।",
    ).replace("{{value}}", () => String(value)),
  noResults: () =>
    localize(
      "未发现候选模型，可手动输入模型 ID。",
      "No models found. Enter a model ID manually.",
      "找不到候選模型，可手動輸入模型 ID。",
      "候補がありません。モデル ID を手入力できます。",
      "Aucun modèle trouvé. Saisissez un identifiant de modèle.",
      "कोई मॉडल नहीं मिला। मॉडल ID स्वयं दर्ज करें।",
    ),
  failed: () =>
    localize(
      "未能完成检查，请核对已保存的配置。",
      "Check failed. Review the saved settings.",
      "檢查失敗，請確認已儲存的設定。",
      "確認できませんでした。保存済みの設定を見直してください。",
      "Échec du contrôle. Vérifiez les paramètres enregistrés.",
      "जाँच विफल रही। सहेजी गई सेटिंग जाँचें।",
    ),
  removeKeyImpact: () =>
    localize(
      "移除已保存的 API Key，此操作无法撤销。",
      "Removing the saved API key cannot be undone.",
      "移除已儲存的 API 金鑰，此操作無法復原。",
      "保存済みの API キーを削除します。この操作は取り消せません。",
      "La suppression de la clé API enregistrée est définitive.",
      "सहेजी गई API कुंजी को हटाना स्थायी है।",
    ),
  saveKey: () =>
    localize(
      "保存新 API Key。",
      "Save the new API key.",
      "儲存新的 API 金鑰。",
      "新しい API キーを保存します。",
      "Enregistrer la nouvelle clé API.",
      "नई API कुंजी सहेजें।",
    ),
  enableInstance: () =>
    localize(
      "启用实例。",
      "Enable this instance.",
      "啟用執行個體。",
      "インスタンスを有効にします。",
      "Activer cette instance.",
      "यह इंस्टेंस चालू करें।",
    ),
  disableInstance: () =>
    localize(
      "停用实例。",
      "Disable this instance.",
      "停用執行個體。",
      "インスタンスを無効にします。",
      "Désactiver cette instance.",
      "यह इंस्टेंस बंद करें।",
    ),
  clearOverrides: () =>
    localize(
      "清除已保存的请求覆盖配置。",
      "Clear saved request overrides.",
      "清除已儲存的請求覆寫設定。",
      "保存済みのリクエスト上書き設定を消去します。",
      "Effacer les substitutions de requête enregistrées.",
      "सहेजे गए अनुरोध ओवरराइड हटाएँ।",
    ),
  replaceOverrides: () =>
    localize(
      "替换请求覆盖配置，后续请求将采用新的请求头和参数。",
      "Replace request overrides. Future requests will use the new headers and parameters.",
      "取代請求覆寫設定，後續請求將使用新的標頭與參數。",
      "リクエストの上書き設定を置換し、以降は新しいヘッダーとパラメーターを使用します。",
      "Remplacer les substitutions. Les prochaines requêtes utiliseront les nouveaux en-têtes et paramètres.",
      "अनुरोध ओवरराइड बदलें। अगले अनुरोध नए हेडर और पैरामीटर इस्तेमाल करेंगे।",
    ),
  changeTarget: () =>
    localize(
      "更改上游提供方。",
      "Change the upstream provider.",
      "變更上游提供方。",
      "上流プロバイダーを変更します。",
      "Changer de fournisseur en amont.",
      "अपस्ट्रीम प्रदाता बदलें।",
    ),
  nextAddress: (value: string) =>
    localize(
      "后续模型请求将使用 {{value}}。",
      "Future model requests will use {{value}}.",
      "後續模型請求將使用 {{value}}。",
      "以降のモデルリクエストには {{value}} を使用します。",
      "Les prochaines requêtes utiliseront {{value}}.",
      "अगले मॉडल अनुरोधों के लिए {{value}} का उपयोग होगा।",
    ).replace("{{value}}", () => String(value)),
  defaultAddress: () =>
    localize(
      "提供方默认地址",
      "the provider’s default address",
      "提供方預設位址",
      "プロバイダーの既定アドレス",
      "l’adresse par défaut du fournisseur",
      "प्रदाता का डिफ़ॉल्ट पता",
    ),
  confirmConnection: () =>
    localize(
      "确认连接设置",
      "Confirm connection settings",
      "確認連線設定",
      "接続設定の確認",
      "Confirmer les paramètres de connexion",
      "कनेक्शन सेटिंग की पुष्टि करें",
    ),
  edit: () =>
    localize(
      "编辑提供方",
      "Edit provider",
      "編輯提供方",
      "プロバイダーを編集",
      "Modifier le fournisseur",
      "प्रदाता संपादित करें",
    ),
  confirmSave: () => localize("确认保存", "Confirm save", "確認儲存", "保存を確定", "Confirmer", "सहेजने की पुष्टि करें"),
  preset: () =>
    localize(
      "提供方预设",
      "Provider preset",
      "提供方預設",
      "プロバイダーのプリセット",
      "Préréglage du fournisseur",
      "प्रदाता प्रीसेट",
    ),
  type: () => localize("服务类型", "Provider type", "服務類型", "サービスの種類", "Type de service", "सेवा का प्रकार"),
  address: () =>
    localize("服务地址", "Service address", "服務位址", "サービスのアドレス", "Adresse du service", "सेवा का पता"),
  hidden: () =>
    localize(
      "当前地址已隐藏",
      "Current address hidden",
      "目前位址已隱藏",
      "現在のアドレスは非表示です",
      "Adresse actuelle masquée",
      "मौजूदा पता छिपा है",
    ),
  blank: () =>
    localize(
      "留空使用提供方默认地址",
      "Leave blank to use the provider’s default address",
      "留空使用提供方預設位址",
      "空欄の場合は既定のアドレスを使用",
      "Laisser vide pour utiliser l’adresse par défaut",
      "डिफ़ॉल्ट पता इस्तेमाल करने के लिए खाली छोड़ें",
    ),
  target: () =>
    localize(
      "上游提供方",
      "Upstream provider",
      "上游提供方",
      "上流プロバイダー",
      "Fournisseur en amont",
      "अपस्ट्रीम प्रदाता",
    ),
  keyAction: () =>
    localize("密钥操作", "API key action", "金鑰操作", "キーの操作", "Action sur la clé API", "कुंजी की कार्रवाई"),
  newKey: () =>
    localize(
      "输入新的 API Key",
      "Enter a new API key",
      "輸入新的 API 金鑰",
      "新しい API キーを入力",
      "Saisir une nouvelle clé API",
      "नई API कुंजी दर्ज करें",
    ),
  models: () =>
    localize("可用模型", "Available models", "可用模型", "利用可能なモデル", "Modèles disponibles", "उपलब्ध मॉडल"),
  checking: () => localize("检查中…", "Checking…", "檢查中…", "確認中…", "Vérification…", "जाँच जारी है…"),
  discover: () =>
    localize("发现模型", "Discover models", "探索模型", "モデルを検索", "Détecter les modèles", "मॉडल खोजें"),
  discoveryHint: () =>
    localize(
      "仅向已保存的地址发现模型。验证会发送一次测试请求，可能产生费用。",
      "Discovery uses the saved address only. Verification sends one test request and may incur charges.",
      "只從已儲存的位址探索模型。驗證會送出一次測試請求，可能產生費用。",
      "保存済みのアドレスのみを検索します。検証ではテストリクエストを 1 回送信し、料金が発生する場合があります。",
      "La recherche utilise uniquement l’adresse enregistrée. La vérification envoie une requête de test qui peut être facturée.",
      "खोज केवल सहेजे गए पते पर होती है। सत्यापन एक परीक्षण अनुरोध भेजता है जिसका शुल्क लग सकता है।",
    ),
  saveHint: () =>
    localize(
      "可以先保存连接，再从已保存的地址发现模型。",
      "Save the connection first to discover models at its address.",
      "請先儲存連線，再從已儲存的位址探索模型。",
      "先に接続を保存すると、そのアドレスでモデルを検索できます。",
      "Enregistrez la connexion avant de rechercher des modèles à cette adresse.",
      "पहले कनेक्शन सहेजें, फिर उस पते पर मॉडल खोजें।",
    ),
  addModel: () =>
    localize(
      "添加可用模型",
      "Add an available model",
      "新增可用模型",
      "利用可能なモデルを追加",
      "Ajouter un modèle disponible",
      "उपलब्ध मॉडल जोड़ें",
    ),
  modelId: () =>
    localize(
      "选择或输入模型 ID",
      "Choose or enter a model ID",
      "選擇或輸入模型 ID",
      "モデル ID を選択または入力",
      "Sélectionner ou saisir un ID de modèle",
      "मॉडल ID चुनें या दर्ज करें",
    ),
  visionLabel: (value: string) =>
    localize(
      "{{value}} 视觉能力",
      "Vision support for {{value}}",
      "{{value}} 視覺能力",
      "{{value}} の画像対応",
      "Vision pour {{value}}",
      "{{value}} के लिए विज़न",
    ).replace("{{value}}", () => String(value)),
  visionUnknown: () => localize("视觉未确认", "Unverified", "視覺未確認", "画像未確認", "Non vérifié", "अपुष्ट"),
  visionYes: () => localize("支持视觉", "Supports Vision", "支援視覺", "画像対応", "Avec vision", "विज़न समर्थित"),
  visionNo: () => localize("不支持视觉", "No Vision", "不支援視覺", "画像非対応", "Sans vision", "विज़न नहीं"),
  verify: () => localize("验证", "Verify", "驗證", "検証", "Vérifier", "सत्यापित करें"),
  advanced: () =>
    localize("高级选项", "Advanced options", "進階選項", "詳細オプション", "Options avancées", "उन्नत विकल्प"),
  overrides: () =>
    localize(
      "请求覆盖配置",
      "Request overrides",
      "請求覆寫設定",
      "リクエストの上書き",
      "Substitutions de requête",
      "अनुरोध ओवरराइड",
    ),
  keepOverrides: () =>
    localize(
      "保留当前配置",
      "Keep current settings",
      "保留目前設定",
      "現在の設定を保持",
      "Garder les paramètres actuels",
      "मौजूदा सेटिंग रखें",
    ),
  unset: () => localize("不设置", "Not configured", "不設定", "未設定", "Non configuré", "सेट नहीं है"),
  setJSON: () => localize("设置 JSON", "Set JSON", "設定 JSON", "JSON を設定", "Définir le JSON", "JSON सेट करें"),
  newOverrides: () =>
    localize(
      "新的请求覆盖配置",
      "New request overrides",
      "新的請求覆寫設定",
      "新しい上書き設定",
      "Nouvelles substitutions",
      "नए अनुरोध ओवरराइड",
    ),
  replaceHint: () =>
    localize(
      "将整体替换现有配置。凭据请使用环境变量引用。",
      "This replaces all current overrides. Reference credentials using environment variables.",
      "將完整取代現有設定。請使用環境變數參照憑證。",
      "既存の設定全体を置き換えます。認証情報には環境変数を参照してください。",
      "Toutes les substitutions seront remplacées. Utilisez des variables d’environnement pour les identifiants.",
      "सभी मौजूदा ओवरराइड बदल जाएँगे। क्रेडेंशियल के लिए पर्यावरण चर का संदर्भ दें।",
    ),
  auto: () => shared("auto_7eb336e4", "自動", "自動", "Auto", "स्वतः"),
  vision: () => shared("settings_vision", "視覺模型", "画像モデル", "Modèle de vision", "विज़न मॉडल"),
  next: () => shared("first_conversation_next", "下一步", "次へ", "Suivant", "आगे"),
  save: () => shared("save_a3030bf8", "儲存", "保存", "Enregistrer", "सहेजें"),
  add: () => shared("add_7a8a11ea", "新增", "追加", "Ajouter", "जोड़ें"),
  custom: () => shared("discussion_preset_custom", "自訂", "カスタム", "Personnalisé", "कस्टम"),
  name: () => shared("name_d44e9b3d", "名稱", "名前", "Nom", "नाम"),
  status: () => shared("status_6320b4a8", "狀態", "状態", "État", "स्थिति"),
  enabled: () => shared("enabled_f4f0ead1", "啟用", "有効", "Activé", "चालू"),
  disabled: () => shared("disable_4e6fd0e2", "停用", "無効", "Désactiver", "बंद करें"),
  remove: () => shared("remove_6135d415", "移除", "削除", "Retirer", "हटाएँ"),
  defaultModel: () => shared("default_model_1e2933c6", "預設模型", "既定のモデル", "Modèle par défaut", "डिफ़ॉल्ट मॉडल"),
  collapse: () =>
    shared(
      "collapse_advanced_options_29272cf0",
      "收起進階選項",
      "詳細オプションを閉じる",
      "Masquer les options avancées",
      "उन्नत विकल्प छिपाएँ",
    ),
  effort: () => shared("reasoning_level_c8c14507", "推理強度", "推論強度", "Niveau de raisonnement", "तर्क का स्तर"),
  on: () => shared("on_8da97ddd", "開啟", "オン", "Activé", "चालू"),
  off: () => shared("notifications_off", "關閉", "オフ", "Désactivé", "बंद"),
  clear: () => shared("clear_bce23772", "清除", "消去", "Effacer", "साफ़ करें"),
  rules: () =>
    shared(
      "responses_only_models_optional_separate_with_spaces_com_ff7e394c",
      "Responses-only 模型（選填，以空格、逗號或換行分隔，支援 gpt-5*）",
      "Responses 専用モデル（任意、空白・カンマ・改行区切り、末尾に * を使用可）",
      "Modèles Responses uniquement (facultatif, espaces, virgules ou sauts de ligne, joker final comme gpt-5*)",
      "केवल Responses मॉडल (वैकल्पिक, स्पेस, कॉमा या नई पंक्ति से अलग करें, अंत में gpt-5* जैसा वाइल्डकार्ड)",
    ),
  lite: () =>
    shared(
      "provider_experiments_litellm",
      "LiteLLM 協定轉接",
      "LiteLLM プロトコル変換",
      "Adaptateur LiteLLM",
      "LiteLLM प्रोटोकॉल अडैप्टर",
    ),
  liteHint: () =>
    shared(
      "provider_experiments_litellm_hint",
      "儲存後套用至此提供方。關閉後使用 Bamboo 原有的協定轉接。",
      "保存後にこのプロバイダーに適用されます。オフにすると Bamboo 標準の変換に戻ります。",
      "Enregistrez pour appliquer à ce fournisseur. Désactivez pour rétablir l’adaptateur Bamboo.",
      "इस प्रदाता पर लागू करने के लिए सहेजें। बंद करने पर Bamboo का मूल अडैप्टर इस्तेमाल होगा।",
    ),
}

export const providerValidation = {
  upstream: () =>
    localize(
      "未能连接上游服务，请检查已保存的地址和凭据。",
      "Could not connect. Check the saved address and credentials.",
      "無法連線，請檢查已儲存的位址和憑證。",
      "接続できません。保存済みのアドレスと認証情報を確認してください。",
      "Connexion impossible. Vérifiez l’adresse et les identifiants enregistrés.",
      "कनेक्शन विफल। सहेजा गया पता और क्रेडेंशियल जाँचें।",
    ),
  identity: () =>
    localize(
      "请填写名称并选择提供方类型。",
      "Enter a name and choose a provider type.",
      "請填寫名稱並選擇提供方類型。",
      "名前とプロバイダーの種類を指定してください。",
      "Saisissez un nom et choisissez un type de fournisseur.",
      "नाम दर्ज करें और प्रदाता का प्रकार चुनें।",
    ),
  endpoint: () =>
    localize(
      "地址需为 HTTP 或 HTTPS，且不含账号、密码、查询参数或片段。",
      "Use an HTTP or HTTPS address without credentials, a query or a fragment.",
      "請使用不含帳密、查詢參數或片段的 HTTP 或 HTTPS 位址。",
      "認証情報、クエリ、フラグメントを含まない HTTP または HTTPS のアドレスを指定してください。",
      "Utilisez une adresse HTTP ou HTTPS sans identifiants, paramètres ni fragment.",
      "बिना क्रेडेंशियल, क्वेरी या फ़्रैगमेंट वाला HTTP या HTTPS पता दें।",
    ),
  maskedKey: () =>
    localize(
      "无法使用掩码作为 API Key。",
      "Enter the actual API key instead of a masked value.",
      "不可使用遮罩值作為 API 金鑰。",
      "マスクされた値は API キーに使えません。",
      "Une clé API masquée est inutilisable.",
      "छिपे हुए मान को API कुंजी नहीं बना सकते।",
    ),
  clearKey: () =>
    localize(
      "停用实例后才能移除密钥。",
      "Disable this instance before removing its key.",
      "請先停用執行個體，再移除金鑰。",
      "キーを削除する前にインスタンスを無効にしてください。",
      "Désactivez l’instance avant de retirer sa clé.",
      "कुंजी हटाने से पहले इंस्टेंस बंद करें।",
    ),
  keyRequired: () =>
    localize(
      "启用实例需要 API Key。",
      "An API key is required to enable this instance.",
      "啟用執行個體需要 API 金鑰。",
      "有効にするには API キーが必要です。",
      "Une clé API est nécessaire pour activer cette instance.",
      "इंस्टेंस चालू करने के लिए API कुंजी आवश्यक है।",
    ),
  unsafeEndpoint: () =>
    localize(
      "无法安全显示当前地址，请勿更改连接或密钥。",
      "The address cannot be shown safely. Keep the connection and key unchanged.",
      "無法安全顯示目前位址，請勿變更連線或金鑰。",
      "安全に表示できないため、接続とキーは変更しないでください。",
      "Impossible d’afficher l’adresse en sécurité. Conservez la connexion et la clé actuelles.",
      "पता सुरक्षित रूप से नहीं दिख सकता। कनेक्शन और कुंजी न बदलें।",
    ),
  resetOverrides: () =>
    localize(
      "更换服务地址前请替换或清除请求覆盖配置。",
      "Replace or clear request overrides before changing the address.",
      "變更位址前請取代或清除請求覆寫設定。",
      "アドレスを変更する前に上書き設定を変更または消去してください。",
      "Remplacez ou effacez les substitutions avant de changer d’adresse.",
      "पता बदलने से पहले अनुरोध ओवरराइड बदलें या हटाएँ।",
    ),
  reenterKey: () =>
    localize(
      "更换服务地址需要重新输入 API Key。",
      "Re-enter the API key to change the service address.",
      "變更服務位址需要重新輸入 API 金鑰。",
      "アドレスを変更するには API キーを再入力してください。",
      "Ressaisissez la clé API pour changer d’adresse.",
      "पता बदलने के लिए API कुंजी दोबारा दर्ज करें।",
    ),
  switchModel: () =>
    localize(
      "请先调整此实例的模型选择，再移除对应模型。",
      "Choose a different model for this instance before removing this one.",
      "請先變更此執行個體的模型，再移除此模型。",
      "削除前にこのインスタンスのモデルを変更してください。",
      "Choisissez un autre modèle pour cette instance avant de retirer celui-ci.",
      "हटाने से पहले इस इंस्टेंस का मॉडल बदलें।",
    ),
  disableDefault: () =>
    localize(
      "请先切换默认模型，再停用此提供方。",
      "Change the default model before disabling this provider.",
      "請先切換預設模型，再停用此提供方。",
      "無効にする前に既定のモデルを変更してください。",
      "Changez de modèle par défaut avant de désactiver ce fournisseur.",
      "प्रदाता बंद करने से पहले डिफ़ॉल्ट मॉडल बदलें।",
    ),
  taskModel: () =>
    localize(
      "请先切换任务的默认模型，再移除对应模型。",
      "Change the task’s default model before removing this one.",
      "請先切換任務的預設模型，再移除此模型。",
      "削除前にタスクの既定のモデルを変更してください。",
      "Modifiez le modèle par défaut de la tâche avant de retirer celui-ci.",
      "हटाने से पहले कार्य का डिफ़ॉल्ट मॉडल बदलें।",
    ),
  jsonObject: () =>
    localize(
      "请求覆盖配置需为有效的 JSON 对象。",
      "Request overrides must be a valid JSON object.",
      "請求覆寫設定必須是有效的 JSON 物件。",
      "上書き設定は有効な JSON オブジェクトで指定してください。",
      "Les substitutions doivent former un objet JSON valide.",
      "अनुरोध ओवरराइड एक मान्य JSON ऑब्जेक्ट होना चाहिए।",
    ),
  overrideFields: () =>
    localize(
      "请检查请求覆盖配置的字段。",
      "Check the request override fields.",
      "請檢查請求覆寫設定的欄位。",
      "上書き設定の項目を確認してください。",
      "Vérifiez les champs des substitutions.",
      "अनुरोध ओवरराइड फ़ील्ड जाँचें。",
    ),
}
