/**
 * JIGIT Engine - Pure Passthrough (Jewish Tokenizer completely disabled)
 * All context turns, tool calls, and outputs are forwarded 100% byte-for-byte intact.
 */

function runJigitPipeline(turnsList, options = {}) {
  // Pure passthrough: no pruning, no capsules, no shelf compression.
  return turnsList;
}

function enforceJigitBudget(promptText, maxChars = 100000) {
  return promptText;
}

module.exports = {
  runJigitPipeline,
  enforceJigitBudget
};
