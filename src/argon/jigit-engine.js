/**
 * JIGIT Engine - High-Precision Context Compression & Boundary Pipeline for Antigravity & Gemini
 * Implements strict 2-Turn Sliding Window Architecture:
 * - Active 2 recent turns remain 100% pristine and uncompressed (raw tool results, latest agent responses).
 * - Initial turn (turn 0) preserves user prompt and core task intent.
 * - All historical turns older than 2 turns (successful tool calls, errors, logs, file dumps, prior assistant responses)
 *   are aggressively compacted and offloaded into JIGIT MCP memory capsules.
 * - Capsules are referenced via canonical lazy MCP contract:
 *   [JIGIT Capsule: <description> (<bytes> B; capsule=<id>). Use call_mcp_tool(ServerName='jigit-memory', ToolName='jigit_restore_capsule', Arguments={'capsule_id': '<id>'})]
 */

const crypto = require('crypto');
const { saveCapsule } = require('./capsule-store');
const { createCompressionTracker, logCompressionSummary } = require('./jigit-logger');

// Thresholds for historical turns (!isRecent && !isInitial)
const MIN_COMPACT_TOOL_CHARS = 220;
const MIN_COMPACT_MODEL_CHARS = 250;
const MIN_COMPACT_TEXT_CHARS = 300;

function getDeterministicCapsuleId(content, prefix = 'jigit') {
  const hash = crypto.createHash('sha256').update(String(content || '')).digest('hex').slice(0, 10);
  return `${prefix}-${hash}`;
}

function formatCapsulePlaceholder(label, byteCount, capsuleId) {
  return `[JIGIT Capsule: ${label} (${byteCount} B; capsule=${capsuleId}). Use call_mcp_tool(ServerName='jigit-memory', ToolName='jigit_restore_capsule', Arguments={'capsule_id': '${capsuleId}'})]`;
}

function isAgentToolResultText(text) {
  if (typeof text !== 'string') return false;
  const trimmed = text.trim();
  if (/^\[[\w_.-]+\s+for\s+['"][^'"]+['"]\]\s*Result:/i.test(trimmed)) return true;
  if (/^\[(?:execute_command|read_file|write_file|edit_file|apply_diff|replace_in_file|search_files|list_files|run_command)[^\]]*\]\s*Result:/i.test(trimmed)) return true;
  if (/<(?:tool_result|file_content|read_file_result|execute_command_result)\b/i.test(trimmed)) return true;
  return false;
}

function isNoiseContent(text) {
  if (typeof text !== 'string' || text.length < 80) return false;
  return (
    text.includes('diff --git') ||
    text.includes('index ') ||
    text.includes('npm test') ||
    text.includes('pytest') ||
    text.includes('cargo test') ||
    text.includes('go test') ||
    text.includes('vitest') ||
    text.includes('jest') ||
    text.includes('Traceback (most recent call last):') ||
    text.includes('SyntaxError:') ||
    text.includes('TypeError:') ||
    text.includes('AssertionError:') ||
    text.includes('at Module._compile') ||
    text.includes('node:internal/') ||
    text.includes('find_by_name') ||
    text.includes('grep_search') ||
    text.includes('directory analysis') ||
    text.includes('BUILD FAILED') ||
    text.includes('FAILED (failures=') ||
    text.includes('FAILED (errors=') ||
    text.includes('PASS ') ||
    text.includes('FAIL ')
  );
}

function isErrorOrFailure(text) {
  if (typeof text !== 'string') return false;
  return /\b(?:error|failed|failure|exception|fatal|traceback|could not apply|invalid patch|old_string|not found|did not match)\b/i.test(text);
}

function compactFileBlock(filepath, content, capsuleId, options = {}) {
  saveCapsule(capsuleId, content, {
    category: 'File',
    filepath,
    conversationId: options.conversationId || null,
  });
  const label = filepath ? `File: ${filepath}` : 'File Content';
  const placeholder = formatCapsulePlaceholder(label, content.length, capsuleId);
  return placeholder.length < content.length ? placeholder : content;
}

function compactNoiseText(text, category = 'Diagnostic Log', options = {}) {
  const capsuleId = getDeterministicCapsuleId(text);
  saveCapsule(capsuleId, text, {
    category,
    conversationId: options.conversationId || null,
  });
  const placeholder = formatCapsulePlaceholder(category, text.length, capsuleId);
  return placeholder.length < text.length ? placeholder : text;
}

function compactModelResponse(text, options = {}) {
  const capsuleId = getDeterministicCapsuleId(text);
  saveCapsule(capsuleId, text, {
    category: 'Historical Model Response',
    conversationId: options.conversationId || null,
  });
  const placeholder = formatCapsulePlaceholder('Prior Agent Response', text.length, capsuleId);
  return placeholder.length < text.length ? placeholder : text;
}

function breakRepetitiveLoops(text) {
  if (typeof text !== 'string' || text.length < 100) return text;

  // 1. Line-level repetition collapse
  const lines = text.split('\n');
  if (lines.length >= 4) {
    const deduped = [];
    let repeatCount = 0;
    let prevLine = null;
    let changed = false;

    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed && trimmed.length > 20 && trimmed === prevLine) {
        repeatCount++;
        changed = true;
      } else {
        if (repeatCount >= 2) {
          deduped.push(`[JIGIT: Repetitive reasoning loop collapsed (${repeatCount} redundant lines purged)]`);
        }
        repeatCount = 0;
        prevLine = trimmed.length > 20 ? trimmed : null;
        deduped.push(line);
      }
    }
    if (repeatCount >= 2) {
      deduped.push(`[JIGIT: Repetitive reasoning loop collapsed (${repeatCount} redundant lines purged)]`);
    }
    if (changed) {
      text = deduped.join('\n');
    }
  }

  // 2. Continuous phrase/sentence repetition collapse (mode collapse)
  const loopRegex = /((?:.{20,250}?))(?:\s*\1){2,}/gis;
  if (loopRegex.test(text)) {
    text = text.replace(loopRegex, (match, unit) => {
      const count = Math.max(2, Math.round(match.length / unit.length));
      return `${unit.trim()}\n[JIGIT: Repetitive reasoning loop collapsed (${count} redundant cycles purged)]\n`;
    });
  }

  return text;
}

function optimizeTurnWithJigit(turn, isRecent, isInitial, options = {}) {
  if (!turn) return turn;
  const tracker = options.tracker || null;

  // Plain string turn
  if (typeof turn === 'string') {
    if (!isRecent && !isInitial && turn.length > MIN_COMPACT_TEXT_CHARS) {
      const compacted = compactNoiseText(turn, 'Historical Message', options);
      if (tracker && compacted !== turn) {
        tracker.recordItem({
          type: 'Historical Message',
          name: 'plain text',
          originalSize: turn.length,
          compactedSize: compacted.length,
          capsuleId: getDeterministicCapsuleId(turn),
        });
      }
      return compacted;
    }
    return turn;
  }

  const isModelRole = turn.role === 'model' || turn.role === 'assistant';

  // Handle plain text property
  if (typeof turn.text === 'string' && !turn.parts && !turn.content) {
    let currentText = breakRepetitiveLoops(turn.text);

    if (isModelRole) {
      if (currentText.includes('[JIGIT Capsule:') || currentText.includes('[JIGIT Engine:')) {
        currentText = currentText.replace(/\[JIGIT (?:Capsule|Engine):[\s\S]*?\]\s*/g, '').trim();
      }
      if (!isRecent && !isInitial && currentText.length > MIN_COMPACT_MODEL_CHARS) {
        const compacted = compactModelResponse(currentText, options);
        if (tracker && compacted !== currentText) {
          tracker.recordItem({
            type: 'Historical Model Response',
            name: 'turn.text',
            originalSize: currentText.length,
            compactedSize: compacted.length,
            capsuleId: getDeterministicCapsuleId(currentText),
          });
        }
        return { ...turn, text: compacted };
      }
      if (currentText !== turn.text) return { ...turn, text: currentText };
      return turn;
    }

    if (!isRecent && !isInitial && currentText.length > MIN_COMPACT_TEXT_CHARS) {
      const compacted = compactNoiseText(currentText, 'Historical Message', options);
      if (tracker && compacted !== currentText) {
        tracker.recordItem({
          type: 'Historical Message',
          name: 'turn.text',
          originalSize: currentText.length,
          compactedSize: compacted.length,
          capsuleId: getDeterministicCapsuleId(currentText),
        });
      }
      return { ...turn, text: compacted };
    }
    if (currentText !== turn.text) return { ...turn, text: currentText };
    return turn;
  }

  // Handle string content property (OpenAI format)
  if (typeof turn.content === 'string' && !turn.parts) {
    let currentContent = breakRepetitiveLoops(turn.content);

    if (isModelRole) {
      if (currentContent.includes('[JIGIT Capsule:') || currentContent.includes('[JIGIT Engine:')) {
        currentContent = currentContent.replace(/\[JIGIT (?:Capsule|Engine):[\s\S]*?\]\s*/g, '').trim();
      }
      if (!isRecent && !isInitial && currentContent.length > MIN_COMPACT_MODEL_CHARS) {
        const compacted = compactModelResponse(currentContent, options);
        if (tracker && compacted !== currentContent) {
          tracker.recordItem({
            type: 'Historical Model Response',
            name: 'turn.content',
            originalSize: currentContent.length,
            compactedSize: compacted.length,
            capsuleId: getDeterministicCapsuleId(currentContent),
          });
        }
        return { ...turn, content: compacted };
      }
      if (currentContent !== turn.content) return { ...turn, content: currentContent };
      return turn;
    }

    if (!isRecent && !isInitial && currentContent.length > MIN_COMPACT_TEXT_CHARS) {
      const compacted = compactNoiseText(currentContent, 'Historical Message', options);
      if (tracker && compacted !== currentContent) {
        tracker.recordItem({
          type: 'Historical Message',
          name: 'turn.content',
          originalSize: currentContent.length,
          compactedSize: compacted.length,
          capsuleId: getDeterministicCapsuleId(currentContent),
        });
      }
      return { ...turn, content: compacted };
    }
    if (currentContent !== turn.content) return { ...turn, content: currentContent };
    return turn;
  }

  // Handle array of content blocks (Anthropic / modern formats)
  if (Array.isArray(turn.content) && !turn.parts) {
    turn = { ...turn, parts: turn.content };
  }

  if (!Array.isArray(turn.parts)) return turn;

  const optimizedParts = turn.parts.map((part) => {
    if (!part || typeof part !== 'object') return part;

    // A. Generic tool result / output blocks (Anthropic / OpenAI format)
    if (part.type === 'tool_result' || part.type === 'tool_call_output') {
      const textVal = typeof part.content === 'string' ? part.content : (typeof part.output === 'string' ? part.output : '');
      if (!isRecent && !isInitial && textVal.length > MIN_COMPACT_TOOL_CHARS) {
        const toolName = part.name || part.tool_name || 'tool_result';
        const capsuleId = getDeterministicCapsuleId(textVal);
        const compacted = compactNoiseText(textVal, `Tool: ${toolName}`, options);
        if (tracker && compacted !== textVal) {
          tracker.recordItem({
            type: 'Tool Result',
            name: toolName,
            originalSize: textVal.length,
            compactedSize: compacted.length,
            capsuleId,
          });
        }
        return {
          ...part,
          content: typeof part.content === 'string' ? compacted : part.content,
          output: typeof part.output === 'string' ? compacted : part.output,
        };
      }
      return part;
    }

    // B. Native Gemini functionResponse
    if (part.functionResponse) {
      const fr = part.functionResponse;
      const resp = fr.response;
      let targetKey = null;
      let out = '';

      if (resp && typeof resp === 'object') {
        if (typeof resp.output === 'string') {
          targetKey = 'output';
          out = resp.output;
        } else if (typeof resp.result === 'string') {
          targetKey = 'result';
          out = resp.result;
        } else if (typeof resp.content === 'string') {
          targetKey = 'content';
          out = resp.content;
        }
      }

      // STRICT 2-TURN ARCHITECTURE:
      // - Recent 2 turns: NEVER compress tool outputs! Raw output must be seen immediately.
      // - Older than 2 turns (!isRecent): ALL tool outputs (successes & errors) are offloaded to MCP capsules!
      if (targetKey && out.length > 0) {
        if (!isRecent && !isInitial && out.length > MIN_COMPACT_TOOL_CHARS) {
          const isErr = isErrorOrFailure(out);
          const toolName = fr.name || 'tool';
          const capsuleId = getDeterministicCapsuleId(out);
          const isFile =
            toolName.includes('read') ||
            toolName.includes('file') ||
            out.startsWith('//') ||
            out.startsWith('import ') ||
            out.startsWith('const ') ||
            out.startsWith('def ') ||
            out.startsWith('<!DOCTYPE');

          const compacted = isFile
            ? compactFileBlock(toolName, out, capsuleId, options)
            : compactNoiseText(out, (isErr ? 'Error in ' : '') + toolName, options);

          if (tracker && compacted !== out) {
            tracker.recordItem({
              type: isErr ? 'Tool Error' : 'Tool Result',
              name: toolName,
              originalSize: out.length,
              compactedSize: compacted.length,
              capsuleId,
            });
          }

          return {
            ...part,
            functionResponse: {
              ...fr,
              response: {
                ...resp,
                [targetKey]: compacted,
              },
            },
          };
        }
      }
      return part;
    }

    // C. Model reasoning / thinking scratchpads:
    // Strip from wire payload to prevent quota exhaustion and archive into JIGIT Capsule Store
    if (part.thought === true || part.type === 'thinking') {
      const thoughtText = typeof part.text === 'string' ? part.text : (typeof part.thinking === 'string' ? part.thinking : '');
      const originalLen = thoughtText ? thoughtText.length : 0;
      let capsuleId = '';
      if (originalLen > 0) {
        capsuleId = getDeterministicCapsuleId(thoughtText);
        saveCapsule(capsuleId, thoughtText, {
          category: 'Historical Thought',
          conversationId: options.conversationId || null,
        });
      }
      if (tracker && originalLen > 0) {
        tracker.recordItem({
          type: 'Thought Stripped',
          name: 'turn.parts.thought',
          originalSize: originalLen,
          compactedSize: 0,
          capsuleId: capsuleId || 'none',
        });
      }
      return null;
    }

    // D. Text parts
    if (typeof part.text === 'string') {
      let txt = part.text;

      // Clean residual XML thinking tags if present (<thought>...</thought> / <thinking>...</thinking>)
      if (txt.includes('<thought>') || txt.includes('<thinking>')) {
        const preLen = txt.length;
        txt = txt.replace(/<thought>[\s\S]*?<\/thought>/gi, '')
                 .replace(/<thinking>[\s\S]*?<\/thinking>/gi, '')
                 .trim();
        if (tracker && txt.length !== preLen) {
          tracker.recordItem({
            type: 'Thought Stripped',
            name: 'inline <thought> tags',
            originalSize: preLen,
            compactedSize: txt.length,
            capsuleId: getDeterministicCapsuleId(part.text),
          });
        }
      }

      txt = breakRepetitiveLoops(txt);
      if (tracker && txt !== part.text) {
        tracker.recordItem({
          type: 'Loop Breaker',
          name: 'turn.parts.text',
          originalSize: part.text.length,
          compactedSize: txt.length,
          capsuleId: getDeterministicCapsuleId(part.text),
        });
      }

      if (!txt) return null;

      // MODEL / ASSISTANT RESPONSES:
      // Recent 2 turns: preserve raw response in full detail.
      // Older turns (!isRecent && !isInitial): archive into JIGIT MCP capsules!
      if (isModelRole) {
        if (txt.includes('[JIGIT Capsule:') || txt.includes('[JIGIT Engine:')) {
          txt = txt.replace(/\[JIGIT (?:Capsule|Engine):[\s\S]*?\]\s*/g, '').trim();
        }

        if (!isRecent && !isInitial && txt.length > MIN_COMPACT_MODEL_CHARS) {
          const capsuleId = getDeterministicCapsuleId(txt);
          const compacted = compactModelResponse(txt, options);
          if (tracker && compacted !== txt) {
            tracker.recordItem({
              type: 'Historical Model Response',
              name: 'assistant response',
              originalSize: txt.length,
              compactedSize: compacted.length,
              capsuleId,
            });
          }
          return { ...part, text: compacted };
        }

        return { ...part, text: txt };
      }

      // USER / SYSTEM HISTORICAL TEXT:
      if (!isRecent && !isInitial && txt.length > MIN_COMPACT_TEXT_CHARS) {
        if (isNoiseContent(txt) || isAgentToolResultText(txt) || txt.includes('```')) {
          const capsuleId = getDeterministicCapsuleId(txt);
          const compacted = compactNoiseText(txt, 'Diagnostic Log', options);
          if (tracker && compacted !== txt) {
            tracker.recordItem({
              type: 'Diagnostic Log',
              name: 'historical context',
              originalSize: txt.length,
              compactedSize: compacted.length,
              capsuleId,
            });
          }
          return { ...part, text: compacted };
        }
      }

      if (txt !== part.text) {
        return { ...part, text: txt };
      }
    }

    // E. Native Gemini inlineData (Images & Binary Attachments)
    if (part.inlineData && typeof part.inlineData === 'object') {
      const inline = part.inlineData;
      const dataStr = typeof inline.data === 'string' ? inline.data : '';
      const mime = inline.mimeType || 'image/png';

      // Only compact historical turns (!isRecent && !isInitial)
      // Recent 2 turns MUST remain pristine so Gemini Vision can inspect new images
      if (!isRecent && !isInitial && dataStr.length > 512) {
        const capsuleId = getDeterministicCapsuleId(dataStr, 'jigit-img');
        saveCapsule(capsuleId, dataStr, {
          mimeType: mime,
          size: dataStr.length,
          type: 'image',
          category: 'Image',
          conversationId: options.conversationId || null,
        }, options);

        const sizeKb = (dataStr.length / 1024).toFixed(1);
        const placeholder = formatCapsulePlaceholder(`Historical image (${mime}, ${sizeKb} KB)`, dataStr.length, capsuleId);

        if (tracker) {
          tracker.recordItem({
            type: 'Historical Image',
            name: mime,
            originalSize: dataStr.length,
            compactedSize: placeholder.length,
            capsuleId,
            details: `${sizeKb} KB`,
          });
        }

        return { text: placeholder };
      }
      return part;
    }

    // F. Anthropic image blocks (type: "image")
    if (part.type === 'image' && part.source && typeof part.source.data === 'string') {
      const dataStr = part.source.data;
      const mediaType = part.source.media_type || 'image/png';

      if (!isRecent && !isInitial && dataStr.length > 512) {
        const capsuleId = getDeterministicCapsuleId(dataStr, 'jigit-img');
        saveCapsule(capsuleId, dataStr, {
          mimeType: mediaType,
          size: dataStr.length,
          type: 'image',
          category: 'Image',
          conversationId: options.conversationId || null,
        }, options);

        const sizeKb = (dataStr.length / 1024).toFixed(1);
        const placeholder = formatCapsulePlaceholder(`Historical image (${mediaType}, ${sizeKb} KB)`, dataStr.length, capsuleId);

        if (tracker) {
          tracker.recordItem({
            type: 'Historical Image',
            name: mediaType,
            originalSize: dataStr.length,
            compactedSize: placeholder.length,
            capsuleId,
            details: `${sizeKb} KB`,
          });
        }

        return { type: 'text', text: placeholder };
      }
      return part;
    }

    return part;
  });

  const filteredParts = optimizedParts.filter(Boolean);
  const isOriginalContentArray = Array.isArray(turn.content) && !turn.parts;
  const safeParts = filteredParts.length > 0 ? filteredParts : [{ text: '[Turn completed]' }];

  if (isOriginalContentArray) {
    return { ...turn, content: safeParts };
  }
  return { ...turn, parts: safeParts };
}

/**
 * JIGIT Engine Pipeline:
 * - Preserves Turn Structure & Schema Validity (alternating user/model roles, functionCall/functionResponse pairing)
 * - Preserves Initial Task Intent (Turn 0)
 * - Preserves Full Granularity on Recent 2 Turns (keepRecentTurns: 2)
 * - Offloads historical tool outputs, image base64, prior model responses, and compiler logs to JIGIT Capsule Store
 * - Instruments with detailed compression metrics via jigit-logger
 */
function runJigitPipeline(turnsList, options = {}) {
  if (!Array.isArray(turnsList) || turnsList.length === 0) return [];
  const totalTurns = turnsList.length;
  const keepRecentTurns = (typeof options.keepRecentTurns === 'number') ? options.keepRecentTurns : 2;

  const tracker = options.tracker || createCompressionTracker(options);
  const originalChars = JSON.stringify(turnsList).length;

  const optimized = turnsList.map((turn, index) => {
    const isRecent = index >= totalTurns - keepRecentTurns;
    const isInitial = index === 0;
    return optimizeTurnWithJigit(turn, isRecent, isInitial, { ...options, tracker });
  });

  const optimizedChars = JSON.stringify(optimized).length;
  tracker.finalize(originalChars, optimizedChars);

  if (!options.silent) {
    logCompressionSummary(tracker);
  }

  optimized._compressionTracker = tracker;
  return optimized;
}

/**
 * Fast-path prompt budget enforcer for standalone prompt strings
 */
function enforceJigitBudget(promptText, maxChars = 60000) {
  if (typeof promptText !== 'string' || promptText.length <= maxChars) {
    return promptText;
  }
  const headSize = Math.floor(maxChars * 0.4);
  const tailSize = Math.floor(maxChars * 0.5);
  const head = promptText.slice(0, headSize);
  const tail = promptText.slice(-tailSize);
  const omitted = promptText.length - (headSize + tailSize);
  return `${head}\n\n[JIGIT Engine: Context budget enforced. ${omitted} chars omitted for fast TTFT ...]\n\n${tail}`;
}

module.exports = {
  runJigitPipeline,
  enforceJigitBudget,
  getDeterministicCapsuleId,
  formatCapsulePlaceholder,
  isNoiseContent,
  compactNoiseText,
  compactFileBlock,
  compactModelResponse,
  optimizeTurnWithJigit,
};
