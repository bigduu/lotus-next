import { localize as l } from "../preferences"

export const guidance = {
  title: () => l(
    "最大、Ultra 与委派",
    "Max, Ultra and delegation",
    "最大、Ultra 與委派",
    "最大、Ultra、タスクの委任",
    "Max, Ultra et délégation",
    "अधिकतम, Ultra और कार्य सौंपना",
  ),
  modes: () => l(
    "“最大”向模型请求 max 推理强度。Ultra 是聊天模式，会请求模型支持的最高推理档，并主动寻找可独立委派的工作。",
    "Max requests the model’s max reasoning effort. Ultra is a Chat mode that requests the highest supported effort and looks for independent work to delegate.",
    "「最大」會向模型要求 max 推理強度。Ultra 是聊天模式，會要求模型支援的最高推理等級，並主動尋找可獨立委派的工作。",
    "「最大」はモデルに max の推論強度を要求します。Ultra は対応する最高の推論強度を求め、個別に委任できる作業を探すチャットモードです。",
    "Max demande au modèle le niveau de raisonnement max. Ultra est un mode de discussion qui demande le niveau maximal pris en charge et cherche des tâches indépendantes à déléguer.",
    "अधिकतम मॉडल से max तर्क स्तर का अनुरोध करता है। Ultra एक चैट मोड है जो मॉडल में उपलब्ध सबसे ऊँचा स्तर माँगता है और अलग से सौंपे जा सकने वाले कार्य खोजता है।",
  ),
  priority: () => l(
    "新子代理优先使用匹配角色的模型和推理档，否则使用子代理默认值。",
    "For new subagents, a matching role mapping takes precedence over the default model and effort.",
    "新子代理優先使用符合角色的模型和推理等級，否則使用子代理預設值。",
    "新しいサブエージェントには、一致する役割のモデルと推論強度が既定値より優先されます。",
    "Pour un nouveau sous-agent, le réglage du modèle et du niveau de raisonnement de son rôle est prioritaire sur le réglage par défaut.",
    "नए उप-एजेंट के लिए मेल खाने वाली भूमिका के मॉडल और तर्क स्तर को डिफ़ॉल्ट पर प्राथमिकता मिलती है।",
  ),
  configure: () => l(
    "在“子代理”行选择提供方、模型和推理强度并保存，设置通用默认值。要为新角色单独配置，请在主机的 defaults.subagent_models 中加入对应映射，再重新加载。",
    "To set the default, choose a provider, model and effort in the Sub-agent row and save. For a new role, add its mapping to defaults.subagent_models on the host, then reload.",
    "在「子代理」列選擇提供方、模型和推理強度並儲存，即可設定預設值。要單獨設定新角色，請在主機的 defaults.subagent_models 新增對應，再重新載入。",
    "既定値を設定するには、サブエージェントの行でプロバイダー、モデル、推論強度を選び、保存します。新しい役割はホストの defaults.subagent_models に設定を追加し、再読み込みしてください。",
    "Pour définir les valeurs par défaut, choisissez un fournisseur, un modèle et un niveau à la ligne Sous-agent, puis enregistrez. Pour un nouveau rôle, ajoutez sa correspondance dans defaults.subagent_models sur l’hôte, puis rechargez.",
    "डिफ़ॉल्ट तय करने के लिए उप-एजेंट की पंक्ति में प्रदाता, मॉडल और तर्क स्तर चुनकर सहेजें। नई भूमिका के लिए होस्ट पर defaults.subagent_models में मैपिंग जोड़ें और फिर से लोड करें।",
  ),
  rules: () => l(
    "任何档位都可按需委派，前提是任务明确允许、工作适合拆分，且角色、权限、深度、名额和预算都允许。叶子角色不能委派。改档不改变聊天模式或授权，最大和 Ultra 都不保证委派。",
    "At any effort, the assignment must explicitly allow delegation and the work must warrant it. Role, permissions, depth, capacity and budget must all allow it. Leaf roles cannot delegate. Effort changes leave Chat mode and permissions intact. Neither Max nor Ultra guarantees delegation.",
    "任何等級都可按需委派，前提是任務明確允許、工作適合拆分，且角色、權限、深度、名額和預算都允許。葉節點角色無法委派。調整等級不會改變聊天模式或權限，最大與 Ultra 都不保證委派。",
    "どの推論強度でも、作業を分ける必要があり、委任が明示的に許可されたタスクだけが対象です。役割、権限、深さ、空き枠、予算の条件も必要です。末端の役割は委任できません。強度を変えてもチャットモードと権限は変わらず、最大でも Ultra でも委任は保証されません。",
    "Quel que soit le niveau, la mission doit explicitement autoriser la délégation et le travail doit la justifier. Le rôle, les droits, la profondeur, la capacité et le budget doivent le permettre. Un rôle terminal ne peut pas déléguer. Le niveau ne change ni le mode de discussion ni les droits. Ni Max ni Ultra ne garantissent la délégation.",
    "किसी भी स्तर पर काम सौंपने के लिए कार्य में स्पष्ट अनुमति और उसे बाँटने की ज़रूरत होनी चाहिए। भूमिका, अधिकार, गहराई, क्षमता और बजट भी इसकी अनुमति दें। अंतिम स्तर की भूमिकाएँ काम नहीं सौंप सकतीं। तर्क स्तर बदलने से चैट मोड और अधिकार नहीं बदलते। अधिकतम या Ultra से भी काम सौंपने की गारंटी नहीं मिलती।",
  ),
  depth: () => l(
    "每条分支都从根会话的深度 0 算起。子代理总数和并发数另有限制。",
    "Each branch counts from the root at depth 0. Total agents and concurrent agents have separate limits.",
    "每個分支都從根對話的深度 0 算起。子代理總數和並行數另有限制。",
    "各分岐はルートの深さ 0 から数えます。総数と同時実行数には別の上限があります。",
    "Chaque branche part de la racine à la profondeur 0. Le nombre total d’agents et le nombre d’agents simultanés ont des limites distinctes.",
    "हर शाखा की गिनती मूल सत्र की गहराई 0 से होती है। एजेंट की कुल संख्या और एक साथ सक्रिय एजेंट की संख्या की सीमाएँ अलग हैं।",
  ),
  unknown: () => l(
    "未能确认此主机的深度上限。", "The host’s depth limit is unconfirmed.", "無法確認此主機的深度上限。",
    "ホストの深さの上限を確認できません。", "La limite de profondeur de l’hôte reste à confirmer.", "होस्ट की गहराई सीमा की पुष्टि नहीं हुई।",
  ),
  example: () => l(
    "以默认四层为例，满足条件时允许 3 → 4。第 4 层可完成自己的工作，但不能再创建子代理（4 → 5）。",
    "With the default four levels, eligible agents can go from 3 → 4. At depth 4 they can finish their own work, but 4 → 5 is blocked.",
    "以預設四層為例，符合條件時允許 3 → 4。第 4 層可完成自己的工作，但禁止 4 → 5。",
    "既定の 4 階層では、条件を満たせば 3 → 4 が可能です。深さ 4 で自分の作業は完了できますが、4 → 5 には進めません。",
    "Avec les quatre niveaux par défaut, le passage 3 → 4 est possible sous conditions. Au niveau 4, un agent peut finir sa tâche, mais le passage 4 → 5 est bloqué.",
    "डिफ़ॉल्ट चार स्तरों के उदाहरण में शर्तें पूरी होने पर 3 → 4 संभव है। स्तर 4 पर एजेंट अपना काम पूरा कर सकता है, लेकिन 4 → 5 की अनुमति नहीं है।",
  ),
  limit: (n: number) => l(
    `此主机的深度上限为 ${n}。`, `The host’s configured limit is ${n}.`, `此主機的深度上限為 ${n}。`,
    `ホストの深さの上限は ${n} です。`, `La limite configurée sur l’hôte est de ${n}.`, `होस्ट पर तय गहराई सीमा ${n} है।`,
  ),
  zero: () => l(
    "主机禁止创建子代理。", "This host blocks subagent creation.", "主機禁止建立子代理。",
    "このホストではサブエージェントを作成できません。", "Cet hôte interdit la création de sous-agents.", "इस होस्ट पर उप-एजेंट नहीं बनाए जा सकते।",
  ),
}
