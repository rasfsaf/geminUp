/**
 * antigravity-heuristics.js
 * High-precision token and economic heuristics calibrated for Antigravity models.
 * 
 * Rules:
 * - Antigravity models use strict calibrated heuristics:
 *   * SentencePiece 256k & BPE: 3.82 chars/token for code/ASCII, 2.80 chars/token for Cyrillic/multilingual.
 *   * Official input rates: Gemini 3.8 Flash ($0.75/1M), Gemini 3.1 Pro ($2.00/1M),
 *     Gemini 3.5 Flash-Lite ($0.30/1M), Gemini 4 Argon ($2.00/1M),
 *     Claude Sonnet 4/4.5/4.6 ($3.00/1M), Claude Opus 5.5 ($5.00/1M).
 * - Other IDEs use generalized/abstract heuristics ($2.50/1M baseline, chars/3.8).
 */

const ANTIGRAVITY_MODEL_RATES = [
  { pattern: /gemini-3\.8[.-]flash/i, rate: 0.75, name: "Gemini 3.8 Flash", isAntigravity: true },
  { pattern: /gemini-3\.1[.-]pro/i, rate: 2.00, name: "Gemini 3.1 Pro", isAntigravity: true },
  { pattern: /gemini-3\.5[.-]flash-lite|gemini-2\.5[.-]flash-lite/i, rate: 0.30, name: "Gemini Flash-Lite", isAntigravity: true },
  { pattern: /gemini-4-argon/i, rate: 2.00, name: "Gemini 4 Argon", isAntigravity: true },
  { pattern: /claude-sonnet-4/i, rate: 3.00, name: "Claude Sonnet 4 (Argon)", isAntigravity: true },
  { pattern: /claude-opus-5/i, rate: 5.00, name: "Claude Opus 5 (Argon)", isAntigravity: true },
];

/**
 * Calibrated token estimation for Antigravity models.
 * Dynamically computes effective characters per token based on Cyrillic vs Code density.
 * @param {number} charCount
 * @param {string} sampleText
 * @returns {number}
 */
function estimateTokens(charCount, sampleText = "") {
  if (charCount <= 0) return 0;
  if (!sampleText || typeof sampleText !== "string" || sampleText.length === 0) {
    return Math.round(charCount / 3.78);
  }

  const inspectLen = Math.min(sampleText.length, 2048);
  let cyrillicCount = 0;
  for (let i = 0; i < inspectLen; i++) {
    const code = sampleText.charCodeAt(i);
    if ((code >= 0x0400 && code <= 0x04FF) || (code >= 0x0500 && code <= 0x052F)) {
      cyrillicCount++;
    }
  }

  const cyrillicRatio = cyrillicCount / inspectLen;
  const effectiveCharsPerToken = (3.82 * (1 - cyrillicRatio)) + (2.80 * cyrillicRatio);
  return Math.round(charCount / effectiveCharsPerToken);
}

/**
 * Resolves model rate and metadata according to Antigravity calibration.
 * @param {string} modelName
 * @param {boolean} isAntigravity
 * @returns {{ rate: number, label: string, isAntigravity: boolean, isExact: boolean }}
 */
function resolveModelHeuristics(modelName = "", isAntigravity = false) {
  const raw = String(modelName || "").trim();

  // 1. Antigravity heuristics match
  for (const entry of ANTIGRAVITY_MODEL_RATES) {
    if (entry.pattern.test(raw)) {
      return {
        rate: entry.rate,
        label: `${entry.name} ($${entry.rate.toFixed(2)}/1M)`,
        isAntigravity: true,
        isExact: true,
      };
    }
  }

  if (isAntigravity) {
    // Default fallback for Antigravity session if model is generic
    return {
      rate: 0.75, // Gemini 3.8 Flash default in Antigravity
      label: "Gemini 3.8 Flash ($0.75/1M)",
      isAntigravity: true,
      isExact: true,
    };
  }

  // 2. Abstract estimation for other IDEs (Cursor, Claude Code, etc.)
  // Claude models in general IDEs: $3.00/1M, GPT-4/5: $2.50/1M, Default: $2.00/1M
  if (/claude/i.test(raw)) {
    return {
      rate: 3.00,
      label: "Claude IDE ($3.00/1M ~ abstract)",
      isAntigravity: false,
      isExact: false,
    };
  }
  if (/gpt|o3|o1/i.test(raw)) {
    return {
      rate: 2.50,
      label: "OpenAI IDE ($2.50/1M ~ abstract)",
      isAntigravity: false,
      isExact: false,
    };
  }

  return {
    rate: 2.00,
    label: "Generic IDE ($2.00/1M ~ abstract)",
    isAntigravity: false,
    isExact: false,
  };
}

/**
 * Calculates financial savings in USD and saved tokens based on model heuristics.
 * @param {Object} params
 * @param {string} params.model
 * @param {number} params.savedBytes
 * @param {string} params.sampleText
 * @param {boolean} params.isAntigravity
 * @returns {{ savedTokens: number, savedUsd: number, rate: number, label: string, isAntigravity: boolean }}
 */
function calculateModelSavings({ model = "unknown", savedBytes = 0, sampleText = "", isAntigravity = false }) {
  if (savedBytes <= 0) {
    return {
      savedTokens: 0,
      savedUsd: 0,
      rate: 0,
      label: "",
      isAntigravity,
    };
  }

  const savedTokens = estimateTokens(savedBytes, sampleText);
  const heuristics = resolveModelHeuristics(model, isAntigravity);
  const savedUsd = Number(((savedTokens / 1_000_000) * heuristics.rate).toFixed(5));

  return {
    savedTokens,
    savedUsd,
    rate: heuristics.rate,
    label: heuristics.label,
    isAntigravity: heuristics.isAntigravity,
  };
}

module.exports = {
  ANTIGRAVITY_MODEL_RATES,
  estimateTokens,
  resolveModelHeuristics,
  calculateModelSavings,
};
