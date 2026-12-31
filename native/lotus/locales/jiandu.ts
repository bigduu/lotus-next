import { localize } from "../preferences"

const labels = {
  access_denied: [
    "无权查看记忆概览。", "You don’t have access to the memory overview.", "無權查看記憶概覽。",
    "メモリの概要を表示する権限がありません。", "Vous n’avez pas accès à l’aperçu de la mémoire.",
    "आपको मेमोरी का सारांश देखने की अनुमति नहीं है।",
  ],
  malformed_response: [
    "无法核对记忆统计，请刷新重试。", "Couldn’t verify the memory statistics. Refresh and try again.",
    "無法核對記憶統計，請重新整理後再試。", "メモリの統計を確認できません。更新して再試行してください。",
    "Impossible de vérifier les statistiques de mémoire. Actualisez la page et réessayez.",
    "मेमोरी के आँकड़ों की पुष्टि नहीं हो सकी। रीफ़्रेश करके फिर कोशिश करें।",
  ],
  unavailable: [
    "暂时无法加载记忆概览。", "The memory overview is temporarily unavailable.", "暫時無法載入記憶概覽。",
    "現在メモリの概要を読み込めません。", "L’aperçu de la mémoire est momentanément indisponible.",
    "अभी मेमोरी का सारांश उपलब्ध नहीं है।",
  ],
  unknown: [
    "无法确认记忆统计失败的原因，请重试。", "The check could not explain the missing statistics. Try again.",
    "無法確認記憶統計失敗的原因，請再試一次。", "統計を取得できない原因を特定できません。再試行してください。",
    "La vérification n’explique pas l’absence de statistiques. Réessayez.",
    "आँकड़े न मिलने का कारण पता नहीं चला। फिर कोशिश करें।",
  ],
  network: [
    "检查时，Bamboo 可能向 GitHub 和 npm 源查询公开版本信息。",
    "Bamboo may check GitHub and npm registries for public release information.",
    "檢查時，Bamboo 可能向 GitHub 和 npm 來源查詢公開版本資訊。",
    "確認時に Bamboo が GitHub と npm レジストリに公開リリース情報を問い合わせる場合があります。",
    "Bamboo peut consulter les versions publiques sur GitHub et les registres npm.",
    "जाँच के दौरान Bamboo, GitHub और npm रजिस्ट्री से सार्वजनिक रिलीज़ की जानकारी माँग सकता है।",
  ],
  check: [
    "检查 Jiandu 接入和版本", "Check Jiandu setup and version", "檢查 Jiandu 整合和版本",
    "Jiandu 連携とバージョンを確認", "Vérifier l’intégration et la version de Jiandu", "Jiandu कनेक्शन और संस्करण जाँचें",
  ],
  changed: [
    "Jiandu 版本已变化，请重新检查并确认。", "The Jiandu version changed. Check again and review the new version.",
    "Jiandu 版本已變更，請重新檢查並確認。", "Jiandu のバージョンが変わりました。再度確認してください。",
    "La version de Jiandu a changé. Vérifiez et confirmez la nouvelle version.",
    "Jiandu का संस्करण बदल गया है। फिर जाँचें और नए संस्करण की पुष्टि करें।",
  ],
  retry: [
    "重新加载概览", "Reload overview", "重新載入概覽",
    "概要を再読み込み", "Recharger l’aperçu", "सारांश फिर लोड करें",
  ],
  missing: [
    "Bamboo 尚未接入 Jiandu。使用共享记忆无需安装 Jiandu.app。",
    "Bamboo needs the Jiandu integration for shared memory. Jiandu.app is optional.",
    "Bamboo 尚未整合 Jiandu。使用共用記憶不需安裝 Jiandu.app。",
    "共有メモリには Bamboo の Jiandu 連携が必要です。Jiandu.app は任意です。",
    "La mémoire partagée nécessite l’intégration Jiandu dans Bamboo. Jiandu.app est facultative.",
    "साझा मेमोरी के लिए Bamboo में Jiandu कनेक्शन चाहिए। Jiandu.app वैकल्पिक है।",
  ],
  installing: [
    "Jiandu 接入尚未完成。请在运行 Bamboo 的电脑上检查安装状态，然后重新加载概览。",
    "Jiandu setup is incomplete. Check the installation on the Bamboo host, then reload the overview.",
    "Jiandu 整合尚未完成。請在執行 Bamboo 的電腦上檢查安裝狀態，再重新載入概覽。",
    "Jiandu 連携の設定が未完了です。Bamboo ホストでインストール状況を確認し、概要を再読み込みしてください。",
    "L’intégration Jiandu est incomplète. Vérifiez l’installation sur l’hôte Bamboo, puis rechargez l’aperçu.",
    "Jiandu कनेक्शन अधूरा है। Bamboo होस्ट पर इंस्टॉलेशन जाँचें और सारांश फिर लोड करें।",
  ],
  disabled: [
    "此 Bamboo 服务暂未提供安装操作。", "This Bamboo server is not offering installation.", "此 Bamboo 服務暫未提供安裝操作。",
    "この Bamboo サーバーでは現在インストールできません。", "Ce serveur Bamboo ne propose pas l’installation actuellement.",
    "इस Bamboo सर्वर पर अभी इंस्टॉल करने का विकल्प उपलब्ध नहीं है।",
  ],
  trusted: [
    "发布者信任已确认，请重新检查接入条件。", "Publisher trust confirmed. Check the integration again.",
    "已確認信任發行者，請重新檢查整合條件。", "発行元の信頼を確認しました。連携を再確認してください。",
    "La confiance accordée à l’éditeur est confirmée. Vérifiez à nouveau l’intégration.",
    "प्रकाशक पर भरोसे की पुष्टि हो गई है। कनेक्शन फिर जाँचें।",
  ],
  installed: [
    "Jiandu 已安装并通过检查。", "Jiandu was installed and verified.", "已安裝 Jiandu 並通過檢查。",
    "Jiandu のインストールと確認が完了しました。", "Jiandu a été installé et vérifié.", "Jiandu इंस्टॉल हो गया है और जाँच पूरी हुई।",
  ],
} as const satisfies Record<string, readonly [string, string, string, string, string, string]>

export function jianduText(key: keyof typeof labels) {
  const row: readonly [string, string, string, string, string, string] = labels[key]
  return localize(...row)
}
