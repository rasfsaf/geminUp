const { REAGENT_200K_POLICY, tokensForPayloadBytes } = require("./token-budget");
const { collectCodeEvents, codeSnapshotId, sameCodePath } = require("./code-freshness");
const { MemoryStore, MEMO_RECALL_TOOL } = require("./memory-store");
const {
  getDeterministicCapsuleId,
  compactFileBlock,
  compactNoiseText,
  tryCompactNoise,
  isAgentToolResultText,
  isPseudoUserMessage,
  isNoiseContent,
  isCompressibleContent,
  compactSystemBlocks,
  compactClineAssistantToolCalls,
} = require("./content-detector");
const {
  isToolCall,
  isRealUserPrompt,
  isProtectedInstruction,
  isToolOutput,
  getToolCallId,
  getToolName,
  getToolOutputText,
  getDiagnosticCategories,
  getToolRetentionTurns,
  isSuccessfulVerification,
  classifyToolOutput,
  findActiveTurnStartIndex,
  getToolNameMap,
  getLaterExecutionTurns,
  getCompressionProtection,
} = require("./turn-boundary");

function estimateRequestBytes(payload = {}) {
  const messages = payload.messages || [];
  const input = payload.input || null;
  const tools = payload.tools || [];
  return Buffer.byteLength(JSON.stringify({ messages, input, tools }), "utf8");
}

function compactImagePart(part, sessionId, memoryStore) {
  if (!part || typeof part !== "object") return null;
  const isImage = part.type === "image_url" || part.type === "image" || Boolean(part.image_url);
  if (!isImage) return null;

  let imgPayload = "";
  if (typeof part.image_url === "string") {
    imgPayload = part.image_url;
  } else if (part.image_url && typeof part.image_url.url === "string") {
    imgPayload = part.image_url.url;
  } else if (part.source && typeof part.source.data === "string") {
    imgPayload = part.source.data;
  } else {
    imgPayload = JSON.stringify(part);
  }

  const isExternalUrl = /^https?:\/\//i.test(imgPayload);
  if (isExternalUrl) return null;
  const exactSavedContent = JSON.stringify(part);
  const byteLength = Buffer.byteLength(exactSavedContent, "utf8");
  if (byteLength < 512) return null;

  const capsuleId = getDeterministicCapsuleId(exactSavedContent);
  memoryStore.saveClassifiedCapsule({
    sessionId, capsuleId, summary: `Screenshot/Image compacted (${byteLength} bytes)`,
    exactContent: exactSavedContent, category: "image", status: "archived", archivedAt: Date.now(),
  });

  const compactedText = `[Media item (${byteLength} bytes archived)]`;
  const savedBytes = byteLength - Buffer.byteLength(compactedText, "utf8");

  return {
    compactedPart: { type: "text", text: compactedText },
    savedBytes: Math.max(0, savedBytes)
  };
}

function compactClassifiedText(text, category, status, capsuleId, toolName = "") {
  const preview = text.split("\n")[0].slice(0, 60).trim();
  return `[Reagent Compacted ${category} ${Buffer.byteLength(text, "utf8")} bytes; status=${status}; tool=${toolName || "unknown"}; capsule=${capsuleId}. Summary: ${preview}...]`;
}

function tryCompactClassified(text, { sessionId, memoryStore, category = "tool_output", status = "archived", sourceId = null, toolName = "", turnIndex = null, metadata = null, resolvedBy = null, codeRead = null } = {}) {
  if (typeof text !== "string") return null;
  const capsuleId = codeRead ? codeSnapshotId(sessionId, codeRead.path, codeRead.id, text) : getDeterministicCapsuleId(text);
  const compacted = compactClassifiedText(text, category, status, capsuleId, toolName);
  const origBytes = Buffer.byteLength(text, "utf8");
  const compBytes = Buffer.byteLength(compacted, "utf8");
  if (compBytes >= origBytes) return null;
  memoryStore.saveClassifiedCapsule({
    sessionId, capsuleId, summary: `${category} output compacted`, exactContent: text, category, status,
    sourceId: codeRead ? `read:${codeRead.id}:${codeRead.path}:${getDeterministicCapsuleId(text)}` : sourceId,
    toolName, turnIndex, archivedAt: Date.now(), resolvedAt: status === "resolved" ? Date.now() : null,
    resolvedBy, metadata, codePath: codeRead?.path || null,
    freshnessState: codeRead?.stale ? "stale" : codeRead ? "observed_current" : "unknown",
    staleEventId: codeRead?.staleEventId || null,
  });
  return { compacted, savedBytes: origBytes - compBytes, capsuleId, category, status };
}

function compactHistoricalToolOutput(item, index, items, sessionId, memoryStore, toolNames, resolvedErrors = new Map(), codeReads = new Map(), retentionOptions = {}) {
  if (!isToolOutput(item)) return null;

  // Case 1: item.content is Array (Anthropic Messages API tool_result blocks)
  if (Array.isArray(item.content)) {
    let anyCompacted = false;
    let totalSavedBytes = 0;
    const updatedContent = item.content.map((part) => {
      if (!part || typeof part !== "object") return part;
      const isResult = part.type === "tool_result" || part.type === "tool_call_output" || part.type === "function_output";
      if (!isResult) return part;

      const callId = part.tool_use_id || part.tool_call_id;
      const codeRead = callId ? codeReads.get(callId) : null;
      const toolName = (callId ? toolNames.get(callId) : "") || "";
      const classification = codeRead
        ? { category: "code_snapshot", categories: [], retentionTurns: 0, isError: false }
        : classifyToolOutput(part, toolName);
      const laterTurns = getLaterExecutionTurns(items, index);
      if (laterTurns < classification.retentionTurns) return part;

      const resolution = callId ? resolvedErrors.get(callId) : null;
      const status = classification.isError ? (resolution ? "resolved" : "open") : "archived";

      if (typeof part.content === "string") {
        if (part.content.includes("[Reagent Compacted")) return part;
        const compacted = tryCompactClassified(part.content, {
          sessionId, memoryStore, category: classification.category, status,
          sourceId: callId || `output:${index}:${getDeterministicCapsuleId(part.content)}`, toolName, turnIndex: index,
          resolvedBy: resolution?.verificationCallId || null,
          metadata: { categories: classification.categories, laterTurns, resolution },
          codeRead,
        });
        if (compacted) {
          anyCompacted = true;
          totalSavedBytes += compacted.savedBytes;
          return { ...part, content: compacted.compacted };
        }
      } else if (Array.isArray(part.content)) {
        let partModified = false;
        const updatedParts = part.content.map((p) => {
          if (!p || typeof p !== "object" || typeof p.text !== "string" || p.text.includes("[Reagent Compacted")) return p;
          const compacted = tryCompactClassified(p.text, {
            sessionId, memoryStore, category: classification.category, status,
            sourceId: callId || `output:${index}:${getDeterministicCapsuleId(p.text)}`, toolName, turnIndex: index,
            resolvedBy: resolution?.verificationCallId || null,
            metadata: { categories: classification.categories, laterTurns, resolution },
            codeRead,
          });
          if (compacted) {
            anyCompacted = true;
            partModified = true;
            totalSavedBytes += compacted.savedBytes;
            return { ...p, text: compacted.compacted };
          }
          return p;
        });
        if (partModified) return { ...part, content: updatedParts };
      }
      return part;
    });

    if (anyCompacted) {
      return { item: { ...item, content: updatedContent }, savedBytes: totalSavedBytes };
    }
    return null;
  }

  // Case 2: standard string output / content (OpenAI / Codex)
  const rawValue = item.output ?? item.content;
  if (typeof rawValue !== "string") return null;
  const text = rawValue;
  if (!text) return null;
  const callId = getToolCallId(item);
  const codeRead = callId ? codeReads.get(callId) : null;
  const toolName = getToolName(item) || (callId ? toolNames.get(callId) || "" : "");
  const classification = codeRead
    ? { category: "code_snapshot", categories: [], retentionTurns: 0, isError: false }
    : classifyToolOutput(item, toolName, retentionOptions);
  const laterTurns = getLaterExecutionTurns(items, index);
  if (laterTurns < classification.retentionTurns) return null;
  const resolution = callId ? resolvedErrors.get(callId) : null;
  const status = classification.isError ? (resolution ? "resolved" : "open") : "archived";
  const compacted = tryCompactClassified(text, {
    sessionId, memoryStore, category: classification.category, status,
    sourceId: callId || `output:${index}:${getDeterministicCapsuleId(text)}`, toolName, turnIndex: index,
    resolvedBy: resolution?.verificationCallId || null,
    metadata: { categories: classification.categories, laterTurns, resolution },
    codeRead,
  });
  if (!compacted) return null;
  if (Object.prototype.hasOwnProperty.call(item, "output")) return { item: { ...item, output: compacted.compacted }, ...compacted };
  return { item: { ...item, content: compacted.compacted }, ...compacted };
}

function getResolvedErrors(items) {
  const toolNames = getToolNameMap(items);
  const resolved = new Map();
  for (let errorIndex = 0; errorIndex < items.length; errorIndex++) {
    const errorItem = items[errorIndex];
    if (!isToolOutput(errorItem)) continue;
    const errorCallId = getToolCallId(errorItem);
    const errorTool = getToolName(errorItem) || (errorCallId ? toolNames.get(errorCallId) || "" : "");
    if (!classifyToolOutput(errorItem, errorTool).isError || !errorCallId) continue;
    let fixSeen = false;
    let fixCallId = null;
    for (let cursor = errorIndex + 1; cursor < items.length; cursor++) {
      const candidate = items[cursor];
      if (isToolCall(candidate)) {
        const name = getToolName(candidate);
        if (/\b(?:patch|edit|write|replace|apply)\b/i.test(name)) {
          fixSeen = true;
          fixCallId = getToolCallId(candidate);
        }
      }
      if (fixSeen && isSuccessfulVerification(candidate)) {
        resolved.set(errorCallId, {
          fixCallId, verificationCallId: getToolCallId(candidate), verificationIndex: cursor, method: "fix_then_verification",
        });
        break;
      }
    }
  }
  return resolved;
}

function compactToolCallPayload(call, sessionId, memoryStore, turnIndex) {
  if (!call || typeof call !== "object") return null;

  const toolName = String(getToolName(call) || call.name || "").toLowerCase();
  // NEVER mutate or compact inputs for file editing, patching, writing, or reading tools
  // Mutating old_string/new_string/file_path/content breaks Claude Code schemas and causes 'error editing file'
  const isProtectedTool =
    /\b(?:edit|write|patch|replace|str_replace|notebookeditcell|create_file|read|view)\b/i.test(toolName);
  if (isProtectedTool) {
    return null;
  }

  // Anthropic tool_use with object input
  if (call.type === "tool_use" && call.input && typeof call.input === "object") {
    const rawInput = JSON.stringify(call.input);
    const origBytes = Buffer.byteLength(rawInput, "utf8");
    if (origBytes < 10) return null;
    const callId = call.id || getToolCallId(call);
    const exactContent = JSON.stringify(call);
    const capsuleId = getDeterministicCapsuleId(exactContent);
    const markerInput = {
      ...call.input,
      _reagent_capsule: capsuleId,
      _reagent_compacted: true,
    };
    for (const key of Object.keys(markerInput)) {
      // Do not touch file paths or keys containing path/file/name
      if (/path|file|name|command/i.test(key)) continue;
      if (typeof markerInput[key] === "string" && markerInput[key].trim().length > 0) {
        markerInput[key] = `[Reagent Compacted tool call payload; capsule=${capsuleId}]`;
      }
    }
    const compBytes = Buffer.byteLength(JSON.stringify(markerInput), "utf8");
    if (compBytes >= origBytes) return null;
    memoryStore.saveClassifiedCapsule({
      sessionId, capsuleId, summary: "Historical tool call compacted", exactContent, category: "tool_call",
      status: "archived", sourceId: callId ? `call:${callId}` : null, toolName,
      turnIndex, archivedAt: Date.now(),
    });
    return { call: { ...call, input: markerInput }, savedBytes: origBytes - compBytes };
  }

  const field = typeof call.arguments === "string" ? "arguments" : typeof call.input === "string" ? "input" : null;
  if (!field || Buffer.byteLength(call[field], "utf8") < 10) return null;
  const callId = getToolCallId(call);
  const exactContent = JSON.stringify(call);
  const capsuleId = getDeterministicCapsuleId(exactContent);
  const markerObject = { reagent_capsule: capsuleId, compacted: true };
  const marker = field === "arguments" ? JSON.stringify(markerObject) : `[Reagent Compacted tool call; capsule=${capsuleId}]`;
  memoryStore.saveClassifiedCapsule({
    sessionId, capsuleId, summary: "Historical tool call compacted", exactContent, category: "tool_call",
    status: "archived", sourceId: callId ? `call:${callId}` : null, toolName: getToolName(call),
    turnIndex, archivedAt: Date.now(),
  });
  return { call: { ...call, [field]: marker }, savedBytes: Buffer.byteLength(call[field], "utf8") - Buffer.byteLength(marker, "utf8") };
}

function compactHistoricalToolCalls(item, sessionId, memoryStore, turnIndex) {
  let savedBytes = 0;
  let updated = item;
  if (item && typeof item === "object" && (item.type === "function_call" || item.type === "custom_tool_call" || item.type === "tool_use")) {
    const result = compactToolCallPayload(item, sessionId, memoryStore, turnIndex);
    if (result) return { item: result.call, savedBytes: Math.max(0, result.savedBytes), count: 1 };
  }
  if (Array.isArray(item?.tool_calls)) {
    let changed = false;
    const toolCalls = item.tool_calls.map((call) => {
      const result = compactToolCallPayload(call, sessionId, memoryStore, turnIndex);
      if (!result) return call;
      changed = true;
      savedBytes += Math.max(0, result.savedBytes);
      return result.call;
    });
    if (changed) updated = { ...item, tool_calls: toolCalls };
  }
  if (Array.isArray(item?.content)) {
    let changed = false;
    const content = item.content.map((part) => {
      if (part && typeof part === "object" && part.type === "tool_use") {
        const result = compactToolCallPayload(part, sessionId, memoryStore, turnIndex);
        if (result) {
          changed = true;
          savedBytes += Math.max(0, result.savedBytes);
          return result.call;
        }
      }
      return part;
    });
    if (changed) updated = { ...item, content };
  }
  return { item: updated, savedBytes, count: savedBytes > 0 ? 1 : 0 };
}

function compactHistoricalChatText(items, { targetBytes, currentBytes, sessionId, memoryStore, retentionOptions }) {
  if (!Array.isArray(items) || currentBytes <= targetBytes) {
    return { items, savedBytes: 0, itemCount: 0 };
  }

  const safeProtection = getSafeProtection(items, retentionOptions);
  const protectedStartIndex = safeProtection.protection.workflowStartIndex;
  let remainingBytes = Math.max(0, currentBytes - targetBytes);
  let savedBytes = 0;
  let itemCount = 0;

  const compactText = (text, label) => {
    if (typeof text !== "string" || text.length < 1024 || text.includes("[Reagent Compacted")) return null;
    const result = tryCompactNoise(text, sessionId, memoryStore, label);
    if (!result) return null;
    remainingBytes -= result.savedBytes;
    savedBytes += result.savedBytes;
    itemCount += 1;
    return result.compacted;
  };

  const compactStructuredValue = (value, label) => {
    if (typeof value === "string") {
      const compacted = compactText(value, label);
      return compacted ? { value: compacted, changed: true } : { value, changed: false };
    }
    if (Array.isArray(value)) {
      let changed = false;
      const updated = value.map((part) => {
        const result = compactStructuredValue(part, label);
        changed ||= result.changed;
        return result.value;
      });
      return { value: updated, changed };
    }
    if (!value || typeof value !== "object") return { value, changed: false };
    if (["image", "image_url", "input_image"].includes(value.type)) return { value, changed: false };

    let updated = value;
    let changed = false;
    for (const field of ["text", "content", "output"]) {
      if (!Object.prototype.hasOwnProperty.call(value, field)) continue;
      const result = compactStructuredValue(updated[field], label);
      if (!result.changed) continue;
      updated = { ...updated, [field]: result.value };
      changed = true;
    }
    return { value: updated, changed };
  };

  for (let index = 0; index < protectedStartIndex && remainingBytes > 0; index++) {
    const item = items[index];
    if (!item || isRealUserPrompt(item)) continue;

    // В budget fallback также капсулизируем системные дампы кода/файлов, если они раздувают контекст
    if (isProtectedInstruction(item) && typeof item.content === "string") {
      const sysComp = compactSystemBlocks(item.content, sessionId, memoryStore);
      if (sysComp.savedBytes > 0) {
        items[index] = { ...item, content: sysComp.text };
        remainingBytes -= sysComp.savedBytes;
        savedBytes += sysComp.savedBytes;
        itemCount += 1;
      }
      continue;
    }

    if (isToolOutput(item)) {
      const classification = classifyToolOutput(item, getToolName(item));
      if (getLaterExecutionTurns(items, index) < classification.retentionTurns) continue;
      if (typeof item.output === "string") {
        const compacted = compactText(item.output, "Historical chat tool output compacted");
        if (compacted) items[index] = { ...item, output: compacted };
        continue;
      }
      if (item.output !== undefined) {
        const result = compactStructuredValue(item.output, "Historical chat tool output part compacted");
        if (result.changed) items[index] = { ...item, output: result.value };
        continue;
      }
    }

    if (typeof item.content === "string") {
      const label = isToolOutput(item) ? "Historical chat tool output compacted" : "Historical chat text compacted";
      const compacted = compactText(item.content, label);
      if (compacted) items[index] = { ...item, content: compacted };
      continue;
    }

    if (!Array.isArray(item.content) && (!item.content || typeof item.content !== "object")) continue;
    const label = isToolOutput(item) ? "Historical chat tool output part compacted" : "Historical chat text part compacted";
    const result = compactStructuredValue(item.content, label);
    if (result.changed) items[index] = { ...item, content: result.value };
  }

  return { items, savedBytes, itemCount };
}

function getSafeProtection(items, options) {
  try {
    return { protection: getCompressionProtection(items, options.errorRetentionTurns, options), fallbackUsed: false, fallbackReason: null };
  } catch (error) {
    return {
      protection: { activeStartIndex: items.length, workflowStartIndex: items.length, diagnosticIndices: new Set(), diagnosticRetention: new Map(), unmatchedHistoricalCalls: [] },
      fallbackUsed: true, fallbackReason: `classification_failed:${error.message}`,
    };
  }
}

class ContextCompare {
  constructor(options = {}) {
    this.policy = options.policy || REAGENT_200K_POLICY;
    this.memoryStore = options.memoryStore || new MemoryStore();
    this.windowTurns = Number.isInteger(options.windowTurns) ? options.windowTurns : 25;
    this.errorRetentionTurns = Number.isInteger(options.errorRetentionTurns) ? options.errorRetentionTurns : 0;
    this.specialRetentionTurns = Number.isInteger(options.specialRetentionTurns) ? options.specialRetentionTurns : 0;
  }

  buildContextRetentionOptions(overrides = {}) {
    return {
      windowTurns: this.windowTurns,
      errorRetentionTurns: this.errorRetentionTurns,
      specialRetentionTurns: this.specialRetentionTurns,
      ...overrides
    };
  }

  process({ messages = null, input = null, tools = [], system = null, sessionId = "default-session", rawBytes = null }) {
    // Inspect the unsqueezed history first. Edit evidence must survive even when
    // this request is too small to compress or the edit later leaves the prompt.
    const codeReads = new Map();
    try {
      const codeEvents = collectCodeEvents(Array.isArray(messages) ? messages : input);
      for (let index = 0; index < codeEvents.length; index++) {
        const event = codeEvents[index];
        if (event.kind !== "read" || event.paths.length !== 1) continue;
        const path = event.paths[0];
        const laterEdit = codeEvents.slice(index + 1).find((candidate) =>
          candidate.kind === "edit" && candidate.paths.some((editedPath) => sameCodePath(editedPath, path)));
        codeReads.set(event.id, { id: event.id, path, stale: Boolean(laterEdit), staleEventId: laterEdit?.eventId || null });
      }
      for (const event of codeEvents) {
        if (event.kind !== "edit") continue;
        for (const path of event.paths) {
          this.memoryStore.recordCodeChange(sessionId, event.eventId, path);
        }
      }
    } catch (error) {
      // Freshness is advisory. A parser or ledger failure must not reject the model request.
      console.error(`[context-compare] Failed to track code freshness: ${error.message}`);
      codeReads.clear();
    }
    const originalBytes = Number.isFinite(rawBytes) && rawBytes > 0
      ? rawBytes
      : estimateRequestBytes({ messages, input, tools });
    const originalPayload = { messages, input, tools, system };
    const originalTokens = tokensForPayloadBytes(originalBytes, originalPayload);

    let systemBytes = 0;
    if (system) {
      const contentStr = typeof system === "string" ? system : JSON.stringify(system);
      systemBytes += Buffer.byteLength(contentStr || "", "utf8");
    }
    if (Array.isArray(messages)) {
      for (const msg of messages) {
        if (msg && msg.role === "system") {
          const contentStr = typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content);
          systemBytes += Buffer.byteLength(contentStr || "", "utf8");
        }
      }
    }
    if (Array.isArray(input)) {
      for (const item of input) {
        if (item && (item.role === "system" || item.role === "developer")) {
          const contentStr = typeof item.content === "string" ? item.content : JSON.stringify(item.content);
          systemBytes += Buffer.byteLength(contentStr || "", "utf8");
        }
      }
    }

    let effectiveTargetBytes = this.policy.targetBytes;
    if (systemBytes > 60 * 1024) {
      const bonusBytes = Math.round(systemBytes * 0.75);
      effectiveTargetBytes = Math.min(400 * 1024, this.policy.targetBytes + bonusBytes);
    }

    if (originalBytes < 2048) {
      return {
        messages, input, tools, system, originalBytes, compressedBytes: originalBytes,
        savedBytes: 0, savedTokens: 0, originalTokens, compressedTokens: originalTokens,
        applied: false, adaptiveThresholdBytes: effectiveTargetBytes,
        systemBytes, diagnostics: { reason: "below_minimum" },
      };
    }

    let savedBytes = 0;
    let optimizedSystem = system;
    if (typeof system === "string" && system.length > 1024) {
      const sysComp = compactSystemBlocks(system, sessionId, this.memoryStore);
      if (sysComp.savedBytes > 0) {
        optimizedSystem = sysComp.text;
        savedBytes += sysComp.savedBytes;
      }
    }
    const diagnostics = {
      policy: "one-active-turn", archivedItems: 0, classifiedCapsules: 0,
      retainedErrors: 0, retainedSpecialOutputs: 0, unmatchedHistoricalCalls: 0,
      fallbackUsed: false, fallbackReason: null, budgetFallbackItems: 0, budgetFallbackBytes: 0,
    };
    const retentionOptions = { windowTurns: this.windowTurns, errorRetentionTurns: this.errorRetentionTurns, specialRetentionTurns: this.specialRetentionTurns };

    // 1. Оптимизация формата messages (Chat Completions / Claude Messages)
    let optimizedMessages = messages;
    if (Array.isArray(messages)) {
      const safeProtection = getSafeProtection(messages, retentionOptions);
      const protection = safeProtection.protection;
      diagnostics.fallbackUsed ||= safeProtection.fallbackUsed;
      diagnostics.fallbackReason ||= safeProtection.fallbackReason;
      diagnostics.unmatchedHistoricalCalls += protection.unmatchedHistoricalCalls.length;
      const protectedStartIndex = protection.workflowStartIndex;
      const toolNames = getToolNameMap(messages);
      const resolvedErrors = getResolvedErrors(messages);
      const filteredMessages = [];

      for (let index = 0; index < messages.length; index++) {
        let msg = messages[index];

        if (index < protectedStartIndex) {
          // Если системное сообщение в историческом контексте содержит блоки среды (<environment_details>), капсулизируем
          if (isProtectedInstruction(msg)) {
            if (typeof msg.content === "string" && msg.content.includes("<environment_details>")) {
              const envComp = compactSystemBlocks(msg.content, sessionId, this.memoryStore);
              if (envComp.savedBytes > 0) {
                savedBytes += envComp.savedBytes;
                msg = { ...msg, content: envComp.text };
              }
            }
            filteredMessages.push(msg);
            continue;
          }

          // Настоящий текстовый промпт человека всегда сохраняется дословно.
          // Если это массив с картинками, текст не трогаем, но тяжелые скриншоты разрешаем сжимать ниже.
          if (typeof msg.content === "string" && isRealUserPrompt(msg)) {
            filteredMessages.push(msg);
            continue;
          }

          // Проверка на ошибки/спец-выводы в пределах ретеншена
          if (protection.diagnosticIndices.has(index)) {
            const classification = classifyToolOutput(msg, getToolName(msg) || toolNames.get(getToolCallId(msg)) || "");
            if (classification.isError) diagnostics.retainedErrors++;
            else diagnostics.retainedSpecialOutputs++;
            filteredMessages.push(msg);
            continue;
          }

          // Капсулизация исторических tool output (включая псевдо-user сообщения Cline)
          const compactedToolOutput = compactHistoricalToolOutput(msg, index, messages, sessionId, this.memoryStore, toolNames, resolvedErrors, codeReads, retentionOptions);
          if (compactedToolOutput) {
            savedBytes += compactedToolOutput.savedBytes;
            diagnostics.archivedItems++;
            diagnostics.classifiedCapsules++;
            if (!Array.isArray(compactedToolOutput.item.content)) {
              filteredMessages.push(compactedToolOutput.item);
              continue;
            }
            msg = compactedToolOutput.item;
          }
          if (isToolOutput(msg) && (codeReads.has(getToolCallId(msg)) ||
              (Array.isArray(msg?.content) && msg.content.some((part) => codeReads.has(part?.tool_use_id || part?.tool_call_id))))) {
            filteredMessages.push(msg);
            continue;
          }

          // Капсулизация аргументов вызовов тулов (OpenAI tool_calls)
          const compactedCall = compactHistoricalToolCalls(msg, sessionId, this.memoryStore, index);
          if (compactedCall.savedBytes > 0) {
            savedBytes += compactedCall.savedBytes;
            diagnostics.archivedItems += compactedCall.count;
            diagnostics.classifiedCapsules += compactedCall.count;
            msg = compactedCall.item;
          }

          // Капсулизация тяжелых аргументов в XML-вызовах Cline (<write_to_file>, <replace_in_file>)
          if (msg && msg.role === "assistant" && typeof msg.content === "string") {
            const clineToolCallComp = compactClineAssistantToolCalls(msg.content, sessionId, this.memoryStore);
            if (clineToolCallComp.savedBytes > 0) {
              savedBytes += clineToolCallComp.savedBytes;
              msg = { ...msg, content: clineToolCallComp.text };
            }
          }

          // Исключаем старые промежуточные блоки рассуждений (reasoning)
          if (msg && (msg.role === "reasoning" || msg.type === "reasoning")) {
            const msgBytes = Buffer.byteLength(JSON.stringify(msg), "utf8");
            savedBytes += msgBytes;
            continue;
          }

          // Если у ассистента в истории есть reasoning_content / thinking (DeepSeek / Claude)
          if (msg && msg.role === "assistant" && (msg.reasoning_content || msg.thinking)) {
            const rawContent = msg.reasoning_content || msg.thinking;
            const contentStr = typeof rawContent === "string" ? rawContent : JSON.stringify(rawContent);
            const rBytes = Buffer.byteLength(contentStr, "utf8");
            const capsuleId = getDeterministicCapsuleId(contentStr);
            this.memoryStore.saveCapsule(sessionId, capsuleId, "Past reasoning content", contentStr);
            savedBytes += rBytes;
            const { reasoning_content, thinking, ...restMsg } = msg;
            msg = restMsg;
          }

          // Если в тексте ассистента в истории есть блоки <think>...</think>
          if (msg && msg.role === "assistant" && typeof msg.content === "string" && (msg.content.includes("<think>") || msg.content.includes("<thinking>"))) {
            msg = {
              ...msg,
              content: msg.content.replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, (match) => {
                savedBytes += Buffer.byteLength(match, "utf8");
                return "";
              }).trim()
            };
          }

          const isToolRole = msg.role === "tool";
          const isHistoricalAssistant = msg.role === "assistant";
          const isPseudoUser = isPseudoUserMessage(msg);
          const laterExecutionTurns = getLaterExecutionTurns(messages, index);
          const isFreshToolTurn = laterExecutionTurns === 0;
          const isHistoricalAssistantOld = isHistoricalAssistant && laterExecutionTurns >= this.windowTurns;

          // Мультимодальные сообщения (картинки, vision) в истории
          if (Array.isArray(msg.content)) {
            let contentModified = false;
            const updatedContent = msg.content.map((part) => {
              if (!part || typeof part !== "object") return part;

              if (part.type === "reasoning" || part.type === "thinking" || part.type === "redacted_thinking" || part.role === "reasoning" || Boolean(part.thinking)) {
                const exactContent = JSON.stringify(part);
                const reasoningBytes = Buffer.byteLength(exactContent, "utf8");
                if (reasoningBytes > 0) {
                  const capsuleId = getDeterministicCapsuleId(exactContent);
                  this.memoryStore.saveCapsule(sessionId, capsuleId, "Past reasoning block", exactContent);
                  contentModified = true;
                  savedBytes += reasoningBytes;
                  // Reasoning хранится в Memo, но маркер не отправляется модели как видимый текст.
                  return null;
                }
              }

              if ((part.type === "tool_result" || part.type === "tool_call_output" || part.type === "function_output") &&
                  typeof part.content === "string") {
                const compactRes = tryCompactNoise(part.content, sessionId, this.memoryStore, "Tool noise compacted");
                if (compactRes) {
                  contentModified = true;
                  savedBytes += compactRes.savedBytes;
                  return { ...part, content: compactRes.compacted };
                }
              }

              if ((part.type === "tool_result" || part.type === "tool_call_output" || part.type === "function_output") &&
                  Array.isArray(part.content)) {
                let resultModified = false;
                const compactedResult = part.content.map((resultPart) => {
                  if (!resultPart || typeof resultPart !== "object" || typeof resultPart.text !== "string") return resultPart;
                  const compactRes = tryCompactNoise(resultPart.text, sessionId, this.memoryStore, "Tool noise compacted");
                  if (!compactRes) return resultPart;
                  resultModified = true;
                  savedBytes += compactRes.savedBytes;
                  return { ...resultPart, text: compactRes.compacted };
                });
                if (resultModified) {
                  contentModified = true;
                  return { ...part, content: compactedResult };
                }
              }

              const compactedImg = compactImagePart(part, sessionId, this.memoryStore);
              if (compactedImg) {
                contentModified = true;
                savedBytes += compactedImg.savedBytes;
                return compactedImg.compactedPart;
              }

              if (part.type === "text" || part.type === "input_text") {
                const embeddedToolOutput = isToolOutput(msg) ||
                  part.type === "tool_result" || part.type === "tool_call_output" || part.type === "function_output";
                const isHumanPrompt = isRealUserPrompt(msg);
                // Текст ассистента и рассуждения не должны безусловно схлопываться как шум:
                // сжимаем только реальные выводы тулов или тяжелый контент (>=2048 байт / дампы) через isCompressibleContent.
                const shouldCompact = !isHumanPrompt && (embeddedToolOutput || isToolRole || isPseudoUser ||
                  isCompressibleContent(part.text, false, true));
                if (shouldCompact) {
                  const compactRes = tryCompactNoise(part.text, sessionId, this.memoryStore, embeddedToolOutput || isPseudoUser ? "Tool noise compacted" : "Old content compacted");
                  if (compactRes) {
                    contentModified = true;
                    savedBytes += compactRes.savedBytes;
                    return { ...part, text: compactRes.compacted };
                  }
                }
              }
              return part;
            }).filter(Boolean);
            if (contentModified) {
              msg = { ...msg, content: updatedContent };
            }
            filteredMessages.push(msg);
            continue;
          }

          // Текстовые сообщения в истории:
          // Последние 2 ответа ассистента остаются полностью нетронутыми.
          // Исторические ответы старше 2 ходов (>400 симв.), выводы тулов и шум капсулизируются в MCP.
          if (typeof msg.content === "string") {
            const shouldCompact = isToolRole || isPseudoUser || (isHistoricalAssistantOld && msg.content.length >= 250) ||
              isCompressibleContent(msg.content, false, true);
            if (shouldCompact) {
              const label = isToolRole || isPseudoUser ? "Tool noise compacted" : isHistoricalAssistantOld ? "Assistant turn compacted" : "Old content compacted";
              const compactRes = tryCompactNoise(msg.content, sessionId, this.memoryStore, label);
              if (compactRes) {
                savedBytes += compactRes.savedBytes;
                msg = { ...msg, content: compactRes.compacted };
              }
            }
          }
        }

        filteredMessages.push(msg);
      }
      optimizedMessages = filteredMessages;

      const fallback = compactHistoricalChatText(optimizedMessages, {
        targetBytes: effectiveTargetBytes,
        currentBytes: originalBytes - savedBytes,
        sessionId,
        memoryStore: this.memoryStore,
        retentionOptions,
      });
      savedBytes += fallback.savedBytes;
      diagnostics.budgetFallbackItems += fallback.itemCount;
      diagnostics.budgetFallbackBytes += fallback.savedBytes;
    }

    // 2. Оптимизация формата input (OpenAI Responses API / Codex)
    let optimizedInput = input;
    if (Array.isArray(input)) {
      const safeProtection = getSafeProtection(input, retentionOptions);
      const protection = safeProtection.protection;
      diagnostics.fallbackUsed ||= safeProtection.fallbackUsed;
      diagnostics.fallbackReason ||= safeProtection.fallbackReason;
      diagnostics.unmatchedHistoricalCalls += protection.unmatchedHistoricalCalls.length;
      const protectedStartIndex = protection.workflowStartIndex;
      const toolNames = getToolNameMap(input);
      const resolvedErrors = getResolvedErrors(input);
      const filteredInput = [];

      for (let index = 0; index < input.length; index++) {
        let item = input[index];

        if (index < protectedStartIndex) {
          if (isProtectedInstruction(item)) {
            filteredInput.push(item);
            continue;
          }

          if (isRealUserPrompt(item)) {
            filteredInput.push(item);
            continue;
          }

          if (protection.diagnosticIndices.has(index)) {
            const classification = classifyToolOutput(item, getToolName(item) || toolNames.get(getToolCallId(item)) || "");
            if (classification.isError) diagnostics.retainedErrors++;
            else diagnostics.retainedSpecialOutputs++;
            filteredInput.push(item);
            continue;
          }

          const compactedToolOutput = compactHistoricalToolOutput(item, index, input, sessionId, this.memoryStore, toolNames, resolvedErrors, codeReads, retentionOptions);
          if (compactedToolOutput) {
            savedBytes += compactedToolOutput.savedBytes;
            diagnostics.archivedItems++;
            diagnostics.classifiedCapsules++;
            filteredInput.push(compactedToolOutput.item);
            continue;
          }
          if (isToolOutput(item) && codeReads.has(getToolCallId(item))) {
            filteredInput.push(item);
            continue;
          }

          const compactedCall = compactHistoricalToolCalls(item, sessionId, this.memoryStore, index);
          if (compactedCall.savedBytes > 0) {
            savedBytes += compactedCall.savedBytes;
            diagnostics.archivedItems += compactedCall.count;
            diagnostics.classifiedCapsules += compactedCall.count;
            item = compactedCall.item;
          }

          if (item && (item.role === "reasoning" || item.type === "reasoning")) {
            const itemBytes = Buffer.byteLength(JSON.stringify(item), "utf8");
            savedBytes += itemBytes;
            continue;
          }

          if (item && item.role === "assistant") {
            if (item.reasoning_content) {
              const rBytes = Buffer.byteLength(item.reasoning_content, "utf8");
              savedBytes += rBytes;
              const { reasoning_content, ...restItem } = item;
              item = restItem;
            }
            if (typeof item.content === "string" && (item.content.includes("<think>") || item.content.includes("<thinking>"))) {
              item = {
                ...item,
                content: item.content.replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, (match) => {
                  savedBytes += Buffer.byteLength(match, "utf8");
                  return "";
                }).trim()
              };
            }
          }

          const isFunctionOutput = item.type === "function_call_output" || item.type === "custom_tool_call_output" || Boolean(item.output);
          const isHistoricalAssistant = item.role === "assistant";

          if (item.output) {
            if (typeof item.output === "string") {
              const compactRes = tryCompactNoise(item.output, sessionId, this.memoryStore, "Tool output noise compacted");
              if (compactRes) {
                savedBytes += compactRes.savedBytes;
                item = { ...item, output: compactRes.compacted };
              }
            }
            if (Array.isArray(item.output)) {
              let outputModified = false;
              const updatedOutput = item.output.map((part) => {
                if (typeof part === "string") {
                  const compactRes = tryCompactNoise(part, sessionId, this.memoryStore, "Tool output noise compacted");
                  if (compactRes) {
                    outputModified = true;
                    savedBytes += compactRes.savedBytes;
                    return compactRes.compacted;
                  }
                  return part;
                }
                if (part && typeof part === "object") {
                  const compactedImg = compactImagePart(part, sessionId, this.memoryStore);
                  if (compactedImg) {
                    outputModified = true;
                    savedBytes += compactedImg.savedBytes;
                    return compactedImg.compactedPart;
                  }
                  const textVal = part.text || (typeof part.content === "string" ? part.content : null);
                  if (typeof textVal === "string") {
                    const compactRes = tryCompactNoise(textVal, sessionId, this.memoryStore, "Tool output noise compacted");
                    if (compactRes) {
                      outputModified = true;
                      savedBytes += compactRes.savedBytes;
                      if (typeof part.text === "string") return { ...part, text: compactRes.compacted };
                      if (typeof part.content === "string") return { ...part, content: compactRes.compacted };
                    }
                  }
                }
                return part;
              });
              if (outputModified) item = { ...item, output: updatedOutput };
            }
            if (typeof item.output === "object" && !Array.isArray(item.output)) {
              const compactedImg = compactImagePart(item.output, sessionId, this.memoryStore);
              if (compactedImg) {
                savedBytes += compactedImg.savedBytes;
                item = { ...item, output: compactedImg.compactedPart };
              } else {
                const textVal = item.output.text || (typeof item.output.content === "string" ? item.output.content : null);
                if (typeof textVal === "string") {
                  const compactRes = tryCompactNoise(textVal, sessionId, this.memoryStore, "Tool output noise compacted");
                  if (compactRes) {
                    savedBytes += compactRes.savedBytes;
                    if (typeof item.output.text === "string") item = { ...item, output: { ...item.output, text: compactRes.compacted } };
                    if (typeof item.output.content === "string") item = { ...item, output: { ...item.output, content: compactRes.compacted } };
                  }
                }
              }
            }
          }

          if (typeof item.content === "string") {
            const shouldCompact = isFunctionOutput || isCompressibleContent(item.content, false, true);
            if (shouldCompact) {
              const compactRes = tryCompactNoise(item.content, sessionId, this.memoryStore, isFunctionOutput ? "Function output compacted" : "Input noise compacted");
              if (compactRes) {
                savedBytes += compactRes.savedBytes;
                item = { ...item, content: compactRes.compacted };
              }
            }
          }

          if (Array.isArray(item.content)) {
            let contentModified = false;
            const updatedContent = item.content.map((part) => {
              if (!part || typeof part !== "object") return part;
              const compactedImg = compactImagePart(part, sessionId, this.memoryStore);
              if (compactedImg) {
                contentModified = true;
                savedBytes += compactedImg.savedBytes;
                return compactedImg.compactedPart;
              }
              if (part.type === "text" || part.type === "input_text") {
                const shouldCompact = isFunctionOutput || isCompressibleContent(part.text, false, true);
                if (shouldCompact) {
                  const compactRes = tryCompactNoise(part.text, sessionId, this.memoryStore, isFunctionOutput ? "Function output compacted" : "Input part noise compacted");
                  if (compactRes) {
                    contentModified = true;
                    savedBytes += compactRes.savedBytes;
                    return { ...part, text: compactRes.compacted };
                  }
                }
              }
              return part;
            });
            if (contentModified) item = { ...item, content: updatedContent };
          }
        }

        filteredInput.push(item);
      }
      optimizedInput = filteredInput;

      const fallback = compactHistoricalChatText(optimizedInput, {
        targetBytes: effectiveTargetBytes,
        currentBytes: originalBytes - savedBytes,
        sessionId,
        memoryStore: this.memoryStore,
        retentionOptions,
      });
      savedBytes += fallback.savedBytes;
      diagnostics.budgetFallbackItems += fallback.itemCount;
      diagnostics.budgetFallbackBytes += fallback.savedBytes;
    }

    if (savedBytes === 0) {
      return {
        messages, input, tools, system, originalBytes, compressedBytes: originalBytes,
        savedBytes: 0, savedTokens: 0, originalTokens, compressedTokens: originalTokens,
        applied: false, adaptiveThresholdBytes: effectiveTargetBytes,
        systemBytes, diagnostics: { ...diagnostics, reason: "no_eligible_history" },
      };
    }

    const optimizedTools = Array.isArray(tools) ? [...tools] : [];
    const compressedBytes = Math.max(0, originalBytes - savedBytes);
    const compressedPayload = { messages: optimizedMessages, input: optimizedInput, tools: optimizedTools, system: optimizedSystem };
    const compressedTokens = tokensForPayloadBytes(compressedBytes, compressedPayload);
    const savedTokens = Math.max(0, originalTokens - compressedTokens);

    return {
      messages: optimizedMessages,
      input: optimizedInput,
      tools: optimizedTools,
      system: optimizedSystem,
      originalBytes,
      compressedBytes,
      savedBytes,
      savedTokens,
      originalTokens,
      compressedTokens,
      applied: savedBytes > 0,
      adaptiveThresholdBytes: effectiveTargetBytes,
      systemBytes,
      diagnostics: { ...diagnostics, reason: diagnostics.budgetFallbackItems > 0 ? "budget_fallback" : "eligible_history" },
    };
  }
}

function compactSystemCodeDumps(text, sessionId, memoryStore) {
  return compactSystemBlocks(text, sessionId, memoryStore);
}

module.exports = {
  ContextCompare,
  estimateRequestBytes,
  getDeterministicCapsuleId,
  compactSystemCodeDumps,
};
