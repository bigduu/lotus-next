import type { Command } from "./evidence"

export type Counts = { passed?: number; failed?: number; skipped?: number; errors?: number }

// Avoid treating log fragments or a command that prints sample output as a
// test run. A draft can only contain one complete, visibly reviewed command.
const runner = /^(?:cargo test|(?:python3? -m )?pytest|node --test|(?:npm|pnpm|yarn|bun) (?:run )?test(?:[:.-][\w.-]+)?|(?:(?:npx|pnpm|yarn|bunx) )?(?:vitest|jest|playwright test))(?: +[a-zA-Z0-9_@./:=+-]+)*$/

const ansiColor = new RegExp(String.fromCharCode(27) + "\\[[0-9;]*m", "g")

export function isTestCommand(command: Command) {
  return command.command.length <= 1024 && runner.test(command.command.trim())
}

function reportedTotals(output: string, command: string): Counts | undefined {
  const totals: Counts = {}
  for (const line of output.split("\n")) {
    if (line.length > 512) continue
    const text = line.replace(ansiColor, "").trim()
    const cargo = text.match(/^test result: (?:ok|FAILED)\. (\d{1,8}) passed; (\d{1,8}) failed; (\d{1,8}) ignored;/)
    if (cargo && command.startsWith("cargo test")) {
      totals.passed = (totals.passed ?? 0) + Number(cargo[1])
      totals.failed = (totals.failed ?? 0) + Number(cargo[2])
      totals.skipped = (totals.skipped ?? 0) + Number(cargo[3])
      continue
    }
    const nodeSummary = text.match(/^(?:#|ℹ) (pass|fail|skipped) (\d{1,8})$/)
    if (nodeSummary && command.startsWith("node --test")) {
      totals[nodeSummary[1] === "pass" ? "passed" : nodeSummary[1] === "fail" ? "failed" : "skipped"] = Number(nodeSummary[2])
      continue
    }
    // Jest/Vitest summary, pytest footer, or an individual Playwright total.
    if (!/^Tests(?:\s+|:\s+)\d/.test(text) &&
        !/^(?:=+ )?\d+ (?:passed|failed|skipped|errors?)\b.* in \d/.test(text) &&
        !/^\d+ (?:passed|failed|skipped)(?: \([\d.hms ]+\))?$/.test(text)) continue
    for (const match of text.matchAll(/\b(\d{1,8}) (passed|failed|skipped|errors?)\b/g)) {
      const kind = match[2]
      if (kind === "passed" || kind === "failed" || kind === "skipped") totals[kind] = Number(match[1])
      else totals.errors = Number(match[1])
    }
  }
  return Object.keys(totals).length ? totals : undefined
}

export function testRuns(commands: Command[]) {
  return commands.filter(isTestCommand).map(command => ({
    command,
    counts: !command.truncated && command.exitCode !== undefined &&
      (command.state === "completed" || command.state === "error")
      ? reportedTotals(command.output, command.command.trim()) : undefined,
  }))
}
