/**
 * JIGIT Engine V2 - Reagent-native Pruning Engine
 * Logic: History Pruning, Loop Breaking, Noise Stripping.
 * NO MCP, NO CAPSULES, NO PERSISTENCE.
 */

const { ReagentAntigravityTokenizer } = require('../context/reagent-antigravity');

const tokenizer = new ReagentAntigravityTokenizer({ windowTurns: 25 });

function runJigitPipeline(turnsList, options = {}) {
  // Pruning pipeline:
  // 1. Prune finished iterations (Scratchpad Pruning)
  // 2. Enforce strict alternation
  // 3. Keep active window raw
  const result = tokenizer.processCloudCodeContents(turnsList);
  return result.contents;
}

function enforceJigitBudget(promptText, maxChars = 38000) {
  if (typeof promptText !== 'string' || promptText.length <= maxChars) return promptText;
  return promptText.slice(0, maxChars) + "\n\n[JIGIT Engine: Budget Enforced]";
}

module.exports = {
  runJigitPipeline,
  enforceJigitBudget
};
