/**
 * JIGIT Engine V2 - Reagent-native Pruning Engine
 * Logic: History Pruning, Loop Breaking, Noise Stripping.
 * NO MCP, NO CAPSULES, NO PERSISTENCE.
 */

const path = require('node:path');
const fs = require('node:fs');

let tokenizer = null;
try {
  const candidatePaths = [
    path.join(__dirname, '..', 'context', 'reagent-antigravity.js'),
    path.join(__dirname, 'context', 'reagent-antigravity.js'),
    path.join(__dirname, 'reagent-antigravity.js'),
    'C:\\ProgramData\\geminUp\\context\\reagent-antigravity.js',
  ];

  for (const p of candidatePaths) {
    if (fs.existsSync(p)) {
      const { ReagentAntigravityTokenizer } = require(p);
      if (typeof ReagentAntigravityTokenizer === 'function') {
        tokenizer = new ReagentAntigravityTokenizer({ windowTurns: 25 });
        break;
      }
    }
  }
} catch (e) {
  console.warn(`[JIGIT Engine] Tokenizer init fallback: ${e.message}`);
}

function runJigitPipeline(turnsList, options = {}) {
  if (!tokenizer || typeof tokenizer.processCloudCodeContents !== 'function') {
    return turnsList;
  }
  try {
    const result = tokenizer.processCloudCodeContents(turnsList);
    return result && result.contents ? result.contents : turnsList;
  } catch (e) {
    console.warn(`[JIGIT Engine] Pipeline error, passing raw turns: ${e.message}`);
    return turnsList;
  }
}

function enforceJigitBudget(promptText, maxChars = 38000) {
  if (typeof promptText !== 'string' || promptText.length <= maxChars) return promptText;
  return promptText.slice(0, maxChars) + "\n\n[JIGIT Engine: Budget Enforced]";
}

module.exports = {
  runJigitPipeline,
  enforceJigitBudget
};
