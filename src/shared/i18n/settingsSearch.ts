// Static search vocabulary only. Searching in either language must not require
// loading another UI catalog, a settings editor or the user's configuration.
export const settingsSearchTerms = {
  general: ["general", "language", "appearance", "theme", "accent", "bubble", "chat", "通用", "语言", "外观", "主题", "强调色", "气泡"],
  notifications: ["notifications", "alerts", "通知", "提醒"],
  providers: ["providers", "model", "models", "apikey", "api密钥", "api密鑰", "api秘钥", "模型", "提供方", "提供商", "供应商", "供應商", "服务商"],
  "config-share": ["configuration sharing", "import", "export", "配置分享", "导入", "导出"],
  "model-limits": ["model limits", "context", "tokens", "模型限额", "模型限制", "模型", "上下文", "回复长度", "对话容量", "预留空间", "单次回复", "最大输出", "安全余量"],
  retry: ["network retry", "网络重试"],
  mcp: ["mcp"],
  clusters: ["clusters", "nodes", "集群", "节点"],
  plugins: ["apps", "应用管理", "Nova", "Jiandu", "plugins", "extensions", "local models", "MiniLM", "插件", "扩展", "本地模型"],
  skills: ["skills", "技能"],
  prompts: ["prompts", "提示词"],
  schedules: ["scheduled tasks", "schedules", "定时任务", "计划任务"],
  jiandu: ["jiandu memory", "记忆", "简牍"],
  permissions: ["permissions", "approval", "权限", "审批"],
  masking: ["keyword masking", "privacy", "redaction", "regex", "关键词掩码", "脱敏", "隐私", "正则"],
  env: ["environment variables", "环境变量"],
  metrics: ["metrics", "statistics", "指标", "统计"],
  system: ["system", "系统"],
  advancedSystem: ["semantic recovery", "adaptive retrieval window", "语义恢复", "自适应检索窗口"],
}
