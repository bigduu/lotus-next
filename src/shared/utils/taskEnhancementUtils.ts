const TASK_ENHANCEMENT_KEY = "task_enhancement_enabled";
const LEGACY_ENHANCEMENT_KEY = "todo_enhancement_enabled";

const isDisabledValue = (value: string | null): boolean => value === "false";

export const isTaskEnhancementEnabled = (): boolean => {
  let taskValue = localStorage.getItem(TASK_ENHANCEMENT_KEY);
  if (taskValue === null) {
    const legacyValue = localStorage.getItem(LEGACY_ENHANCEMENT_KEY);
    if (legacyValue !== null) {
      taskValue = legacyValue;
      localStorage.setItem(TASK_ENHANCEMENT_KEY, legacyValue);
      localStorage.removeItem(LEGACY_ENHANCEMENT_KEY);
    }
  }
  return !isDisabledValue(taskValue);
};

export const setTaskEnhancementEnabled = (enabled: boolean): void => {
  localStorage.setItem(TASK_ENHANCEMENT_KEY, enabled.toString());
};

// Bamboo decides delegation from the session mode and permissions.
export const getTaskEnhancementPrompt = (): string => {
  return `

## Task Management Rules

Use the Task tool for non-trivial or multi-step tasks.
Task updates are shared across the current root session and all child sessions.
Keep exactly one item in \`in_progress\` state whenever possible.
Update Task immediately when a step starts or completes; do not batch status updates.
When marking a task as completed, always fill in the \`summary\` field with a concise description of what was accomplished.
Do not use Markdown checkbox lists as a substitute for Task.
Skip Task only for simple one-step requests.
`;
};
