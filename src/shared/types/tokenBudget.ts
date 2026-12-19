import { uiLanguage } from "@shared/i18n/text"
export * from "./tokenUsage"

/**
 * Format token count with commas for readability.
 */
export function formatTokenCount(count: number): string {
  return count.toLocaleString(uiLanguage());
}

/**
 * Format token counts in a compact K/M/B style for dense UI surfaces.
 * Uses fixed English suffixes regardless of locale to keep labels stable.
 */
export function formatCompactTokenCount(count: number): string {
  const abs = Math.abs(count);

  const trimTrailingZero = (value: string): string => value.replace(/\.0$/, "");

  if (abs >= 1_000_000_000) {
    const digits = abs >= 10_000_000_000 ? 0 : 1;
    return `${trimTrailingZero((count / 1_000_000_000).toFixed(digits))}B`;
  }

  if (abs >= 1_000_000) {
    const digits = abs >= 10_000_000 ? 0 : 1;
    return `${trimTrailingZero((count / 1_000_000).toFixed(digits))}M`;
  }

  if (abs >= 1_000) {
    const digits = abs >= 10_000 ? 0 : 1;
    return `${trimTrailingZero((count / 1_000).toFixed(digits))}K`;
  }

  return `${count}`;
}

/**
 * Heuristic token counter - estimates tokens based on character count.
 * Mirrors the Rust HeuristicTokenCounter (chars/4 + 10% margin).
 */
export function estimateTokens(text: string): number {
  const charCount = text.length;
  const baseTokens = charCount / 4;
  const adjustedTokens = baseTokens * 1.1; // 10% safety margin
  return Math.ceil(adjustedTokens);
}

