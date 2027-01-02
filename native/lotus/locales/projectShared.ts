import type { LabelKey } from "../preferences"

// Project labels missing from the traditional Chinese, Japanese, French and Hindi Lotus dictionaries.
export const projectShared = {
  patrol_status_denied: ["無權讀取巡檢狀態", "巡回状態を読み取る権限がありません", "Accès à la surveillance refusé", "निगरानी की स्थिति पढ़ने की अनुमति नहीं है"],
  patrol_status_corrupt: ["檢查點驗證失敗", "チェックポイントの検証に失敗", "Échec de validation du point de contrôle", "चेकपॉइंट का सत्यापन विफल हुआ"],
  status_approval_required: ["待審核", "承認待ち", "Approbation attendue", "अनुमोदन बाकी"],
  edit_project_577feeef: ["編輯專案", "プロジェクトを編集", "Modifier le projet", "प्रोजेक्ट बदलें"],
  restore_project_52a1d56b: ["還原專案", "プロジェクトを復元", "Restaurer le projet", "प्रोजेक्ट बहाल करें"],
  worktrees_repository: ["來源儲存庫", "元のリポジトリ", "Dépôt source", "स्रोत रिपॉज़िटरी"],
  project_name_867698fb: ["專案名稱", "プロジェクト名", "Nom du projet", "प्रोजेक्ट का नाम"],
  primary_project_directory_0852e851: [
    "專案主目錄",
    "プロジェクトのメインディレクトリ",
    "Dossier principal du projet",
    "मुख्य प्रोजेक्ट फ़ोल्डर",
  ],
  org_plan_group: ["分組", "グループ", "Groupe", "समूह"],
  attach_directory_66c84cb7: ["綁定目錄", "ディレクトリを関連付け", "Associer un dossier", "फ़ोल्डर जोड़ें"],
  worktrees_folder_home: ["主目錄", "ホームディレクトリ", "Dossier personnel", "होम फ़ोल्डर"],
  worktrees_detached: ["分離的 HEAD", "分離された HEAD", "HEAD détachée", "अलग HEAD"],
  worktrees_clean: ["乾淨", "変更なし", "Propre", "कोई बदलाव नहीं"],
  project_dream_run: ["執行 Project Dream", "Project Dream を実行", "Lancer Project Dream", "Project Dream चलाएँ"],
  project_dream_running: [
    "正在執行 Project Dream…",
    "Project Dream を実行中…",
    "Exécution de Project Dream…",
    "Project Dream चल रहा है…",
  ],
  project_dream_updated: [
    "Project Dream 已更新",
    "Project Dream を更新しました",
    "Project Dream mis à jour",
    "Project Dream अपडेट हुआ",
  ],
  project_dream_unchanged: [
    "無需更新 Project Dream",
    "Project Dream の更新は不要です",
    "Aucune mise à jour de Project Dream nécessaire",
    "Project Dream अपडेट करने की ज़रूरत नहीं थी",
  ],
  project_dream_failed: [
    "執行 Project Dream 失敗",
    "Project Dream の実行に失敗しました",
    "Échec de Project Dream",
    "Project Dream चलाने में विफल",
  ],
} as const satisfies Partial<Record<LabelKey, readonly [tw: string, ja: string, fr: string, hi: string]>>
