const { isPseudoUserMessage, isAgentToolResultText } = require("./content-detector");

function isToolCall(item) {
  if (!item || typeof item !== "object") return false;
  if (item.type === "function_call" || item.type === "custom_tool_call" || item.type === "tool_use") return true;
  if (Array.isArray(item.tool_calls) && item.tool_calls.length > 0) return true;
  if (item.role === "assistant" && Array.isArray(item.content)) {
    return item.content.some((p) => p && typeof p === "object" && p.type === "tool_use");
  }
  return false;
}

function isRealUserPrompt(item) {
  if (!item || typeof item !== "object") return false;
  const role = item.role || item.type;
  if (role !== "user") return false;
  return !isPseudoUserMessage(item);
}

function isProtectedInstruction(item) {
  if (!item || typeof item !== "object") return false;
  const role = item.role || item.type;
  return role === "system" || role === "developer";
}

function isToolOutput(item) {
  if (!item || typeof item !== "object") return false;
  if (isPseudoUserMessage(item)) return true;
  return (
    item.type === "function_call_output" ||
    item.type === "custom_tool_call_output" ||
    item.type === "tool_call_output" ||
    item.type === "function_output" ||
    item.type === "tool_output" ||
    item.type === "tool_result" ||
    item.role === "tool" ||
    item.role === "function" ||
    Boolean(item.tool_call_id || item.toolCallId || item.function_call_id || item.functionCallId)
  );
}

function getToolCallId(item) {
  if (!item || typeof item !== "object") return null;
  if (Array.isArray(item.content)) {
    const part = item.content.find((p) => p && (p.tool_use_id || p.tool_call_id || (p.type === "tool_use" && p.id)));
    if (part) return part.tool_use_id || part.tool_call_id || part.id;
  }
  return item.call_id || item.tool_call_id || item.toolCallId || item.function_call_id || item.functionCallId || item.id || null;
}

function getToolName(item) {
  if (!item || typeof item !== "object") return "";
  if (item.name) return String(item.name).toLowerCase();
  if (item.function?.name) return String(item.function.name).toLowerCase();
  if (Array.isArray(item.content)) {
    const usePart = item.content.find((p) => p && typeof p === "object" && p.type === "tool_use" && p.name);
    if (usePart) return String(usePart.name).toLowerCase();
  }
  if (typeof item.content === "string") {
    const match = item.content.match(/^\[([\w_.-]+)\s+for\s+/i);
    if (match) return match[1].toLowerCase();
  }
  return "";
}

function getToolOutputText(item) {
  if (!item || typeof item !== "object") return "";
  const value = item.output ?? item.content;
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    const textParts = [];
    for (const p of value) {
      if (!p || typeof p !== "object") continue;
      if (typeof p.text === "string") textParts.push(p.text);
      else if (typeof p.content === "string") textParts.push(p.content);
      else if (Array.isArray(p.content)) {
        for (const sub of p.content) {
          if (sub && typeof sub.text === "string") textParts.push(sub.text);
        }
      }
    }
    if (textParts.length > 0) return textParts.join("\n");
  }
  try {
    return value == null ? "" : JSON.stringify(value);
  } catch {
    return "";
  }
}

function getDiagnosticCategories(item, toolName) {
  if (typeof item === "string") {
    item = { role: "tool", content: item };
  } else if (!isToolOutput(item)) {
    return [];
  }
  const text = getToolOutputText(item);
  const categories = [];
  const lowerTool = String(toolName || "").toLowerCase();

  // 0. Защита от рекурсивного сжатия короткого системного уведомления IDE о превышении лимита вывода и восстановленных капсул
  const isIdeLargeOutputNotice =
    text.includes("The output was large and was saved to:") && text.length < 1000;
  const isRestoredCapsuleOutput =
    lowerTool.includes("restore_capsule") ||
    lowerTool.includes("query_shelf") ||
    lowerTool === "ask_question" ||
    text.includes("=== Restored Capsule:") ||
    text.includes("=== JIGIT Mega-Shelf:");

  if (isIdeLargeOutputNotice || isRestoredCapsuleOutput) {
    categories.push("uncompactable");
    if (isIdeLargeOutputNotice) categories.push("stepOutput");
    if (isRestoredCapsuleOutput) categories.push("restoredCapsule");
  }

  // Edit / Patch failures (Claude Code Edit, replace, patch, write)
  const isEditTool = lowerTool.includes("edit") || lowerTool.includes("patch") || lowerTool.includes("replace") || lowerTool.includes("write");
  const isEditFailureText = /\b(?:error|failed|failure|rejected|patch rejected|could not apply|invalid patch|old_string|not found|did not match|no match)\b/i.test(text);

  // 1. Незаконченные выводы команд (running / pending background tasks, missing exit codes)
  const isCommandOrTask = lowerTool.includes("command") || lowerTool.includes("bash") || lowerTool.includes("sh") || lowerTool.includes("exec") || lowerTool.includes("task") || lowerTool.includes("terminal") || lowerTool.includes("run_");
  const isExplicitUnfinished =
    isCommandOrTask && (
      item.status === "running" ||
      item.status === "in_progress" ||
      item.status === "pending" ||
      item.is_running === true
    );
  const isUnfinishedText =
    isCommandOrTask &&
    /\b(?:status:\s*(?:running|pending|in_progress)|running\s+with\s+pid|background\s+task\s+running|running\s+in\s+the\s+background)\b/i.test(text) &&
    !/__CMD_DONE__:\d+/.test(text) &&
    !/\b(?:exited with code|exit code|Command finished|Completed At:)\b/i.test(text);

  if (isExplicitUnfinished || isUnfinishedText) {
    categories.push("unfinished");
  }

  // 2. Ошибки и сбои команд (non-zero exit code, stack trace, fatal, failed)
  const hasNonZeroExit =
    /__CMD_DONE__:[1-9]\d*/.test(text) ||
    /\b(?:exited with code|exit code)\s+[1-9]\d*\b/i.test(text);
  const isExplicitError =
    item.is_error === true ||
    item.status === "failed" ||
    item.status === "error";
  const isCommandTool = lowerTool.includes("command") || lowerTool.includes("bash") || lowerTool.includes("sh") || lowerTool.includes("exec");
  const isScriptRead = isCommandTool && (
    (/\b(?:python|python3|node|powershell|pwsh)\b/i.test(text) && /\b(?:open|read|readline|readlines|read_text|readFileSync)\b/i.test(text)) ||
    /\b(?:Get-Content|Select-String|cat|head|tail|grep|sed|awk)\b/i.test(text) ||
    /Showing lines|Command output:[\s\S]*?\d+:\s/i.test(text)
  );
  const isReadFile = lowerTool.includes("read") || lowerTool.includes("view") || lowerTool.includes("cat") || lowerTool === "open_file" || isScriptRead;
  const hasErrorKeyword =
    !isReadFile &&
    /\b(?:error|failed|failure|exception|fatal|traceback|syntaxerror|typeerror|referenceerror|panic:)\b/i.test(text) &&
    !/\b0\s+(?:errors|failed)\b/i.test(text);
  const isSuccessExit =
    /__CMD_DONE__:0\b/.test(text) ||
    /\bexited with code 0\b/i.test(text);
  const isReadFileExecutionError =
    isReadFile &&
    (item.is_error === true ||
     item.status === "failed" ||
     item.status === "error" ||
     /\b(?:encountered error in (?:tool|step) execution|file not found|no such file or directory|path does not exist|enoent|eacces|eperm)\b/i.test(text));

  if ((isExplicitError || hasNonZeroExit || isReadFileExecutionError || (hasErrorKeyword && !isSuccessExit)) && !categories.includes("unfinished")) {
    categories.push("error");
  }
  if ((lowerTool.includes("patch") || isEditTool) && isEditFailureText) {
    categories.push("patchFailure");
    if (!categories.includes("error")) categories.push("error");
  }

  if (lowerTool.includes("deploy") || /\b(?:deploy|deployment)\s+(?:status|state|result)\b/i.test(text)) {
    if (!categories.includes("unfinished")) {
      categories.push("deployStatus");
    }
  }

  if (item.reagent_category || item.metadata?.reagent_category) {
    categories.push(String(item.reagent_category || item.metadata.reagent_category));
  }

  // 3. Завершенные успешные команды и результаты
  if (
    isSuccessExit ||
    (isReadFile && !isReadFileExecutionError) ||
    isSuccessfulVerification(item) ||
    /\b(?:migration|migrate)\b.*\b(?:complete|completed|success|successful|passed)\b/i.test(text) ||
    /\b(?:security|audit)\b.*\b(?:passed|clean|no vulnerabilities)\b/i.test(text) ||
    /\b(?:test|tests|test suite)\b.*\b(?:passed|successful|green|ok)\b/i.test(text)
  ) {
    categories.push("completed");
  }

  // 4. Media & Visual Inspection (screenshots, image reads, visual assets, pdf/media)
  const isMediaTool =
    lowerTool.includes("screenshot") ||
    lowerTool.includes("capture") ||
    lowerTool.includes("image");
  const isMediaFileTarget =
    /\.(?:png|jpe?g|webp|gif|svg|bmp|ico|pdf|tiff|avif|mp4|webm|wav|mp3)\b/i.test(text) ||
    Boolean(item.media || item.image || item.image_url || item.inlineData || item.inline_data);
  const isBase64MediaOutput =
    /data:image\/(?:png|jpeg|jpg|webp|gif);base64,/i.test(text) ||
    /data:application\/pdf;base64,/i.test(text);

  if (isMediaTool || (isReadFile && isMediaFileTarget) || isBase64MediaOutput) {
    categories.push("mediaInspection");
  }

  return categories;
}

function getToolRetentionTurns(categories, { errorRetentionTurns = 2, patchFailureRetentionTurns = 3, unfinishedRetentionTurns = 10, specialRetentionTurns = 1, mediaRetentionTurns = 1 } = {}) {
  // Системные файлы шагов IDE и восстановленные капсулы никогда не сжимаются повторно
  if (categories.includes("uncompactable")) return Infinity;
  // Медиа-инспекция: удерживается строго 1 ход для первого просмотра моделью, затем капсулируется
  if (categories.includes("mediaInspection")) return mediaRetentionTurns;
  // Незаконченные выводы команд удерживаются пока они не завершатся
  if (categories.includes("unfinished")) return unfinishedRetentionTurns;
  // Сбои применения патчей удерживаются до 3 шагов для попыток исправления
  if (categories.includes("patchFailure")) return Math.max(patchFailureRetentionTurns, errorRetentionTurns);
  // Ошибки удерживаются в течение errorRetentionTurns (по умолчанию 2 шага)
  if (categories.includes("error")) return errorRetentionTurns;
  // Все завершенные команды и результаты — сразу в MCP (retention = 0)!
  return specialRetentionTurns;
}

function isSuccessfulVerification(item) {
  if (!isToolOutput(item)) return false;
  const text = getToolOutputText(item);
  return (
    item.is_error !== true &&
    /\b(?:passed|pass|successful|success|green|ok|no vulnerabilities|deployment succeeded|deployed successfully)\b/i.test(text) &&
    /\b(?:test|tests|test suite|verify|verification|check|deploy|deployment|migration|audit|security)\b/i.test(text)
  );
}

function classifyToolOutput(item, toolName = "", options = {}) {
  const categories = getDiagnosticCategories(item, toolName);
  const isUncompactable = categories.includes("uncompactable");
  const isStepOutput = categories.includes("stepOutput");
  const isRestoredCapsule = categories.includes("restoredCapsule");
  const isMediaInspection = categories.includes("mediaInspection");
  const isUnfinished = categories.includes("unfinished");
  const isError = categories.includes("error") || categories.includes("patchFailure");
  const primaryCategory = isUncompactable
    ? "uncompactable"
    : isMediaInspection
    ? "media_inspection"
    : isUnfinished
    ? "unfinished"
    : isError
    ? "error"
    : categories.includes("completed")
    ? "completed"
    : "tool_output";
  return {
    categories,
    category: primaryCategory,
    retentionTurns: isUncompactable ? Infinity : getToolRetentionTurns(categories, options),
    isUnfinished,
    isError,
    isUncompactable,
    isStepOutput,
    isRestoredCapsule,
    isMediaInspection,
    isSpecial: isUnfinished || isError || isUncompactable,
  };
}

/**
 * Находит начальный индекс активного шага (Turn 0).
 * 
 * В 1-ходовой системе:
 * 1. Если диалог завершается реальным сообщением пользователя — активный ход начинается с него.
 * 2. В автономном агентском цикле (когда после сообщения пользователя идут множественные вызовы инструментов):
 *    - Завершенные шаги (пары assistant tool_call -> tool output, за которыми уже последовал следующий шаг)
 *      являются ИСТОРИЧЕСКИМИ и подлежат сжатию!
 *    - Активным шагом является текущее незавершенное взаимодействие: последний assistant-вызов и его свежие выводы.
 */
function findActiveTurnStartIndex(items) {
  if (!Array.isArray(items) || items.length === 0) return 0;

  // Ищем с конца
  const lastIndex = items.length - 1;
  const lastItem = items[lastIndex];

  // Если последнее сообщение — настоящий пользовательский ввод: активный ход начинается прямо здесь
  if (isRealUserPrompt(lastItem)) {
    return lastIndex;
  }

  // Если это вывод инструмента (tool output или pseudo-user tool result):
  // Активный шаг включает этот вывод и ассистента, который его вызвал.
  // Ищем назад ассистента (или tool_call), породившего текущую цепочку выводов.
  let activeStart = lastIndex;
  let seenOutput = isToolOutput(lastItem);

  for (let i = lastIndex; i >= 0; i--) {
    const item = items[i];

    if (isRealUserPrompt(item)) {
      // Дошли до реального промпта человека.
      // Если до него был только один шаг ассистента — включаем промпт человека.
      // Если между промптом и текущим шагом уже были завершенные шаги ассистента,
      // то активным является текущий шаг ассистента, а не давний промпт человека.
      return activeStart;
    }

    if (isToolOutput(item)) {
      seenOutput = true;
      activeStart = i;
      continue;
    }

    if (isToolCall(item) || item?.role === "assistant") {
      activeStart = i;
      // Если мы нашли ассистента, породившего текущие выводы,
      // всё, что было ДО него (предыдущие tool outputs) — это уже завершенные прошлые шаги!
      if (seenOutput) {
        return activeStart;
      }
    }
  }

  return activeStart;
}

function getToolNameMap(items) {
  const names = new Map();
  for (const item of items) {
    if (Array.isArray(item?.tool_calls)) {
      for (const call of item.tool_calls) {
        const callId = getToolCallId(call);
        if (callId) names.set(callId, getToolName(call));
      }
    }
    if (Array.isArray(item?.content)) {
      for (const part of item.content) {
        if (part && typeof part === "object" && part.type === "tool_use" && part.id && part.name) {
          names.set(part.id, String(part.name).toLowerCase());
        }
      }
    }
    if (isToolCall(item)) {
      const callId = getToolCallId(item);
      if (callId) names.set(callId, getToolName(item));
    }
  }
  return names;
}

/**
 * Подсчитывает, сколько шагов/ходов прошло после указанного индекса.
 * Шагом считается либо реальный пользовательский ввод, либо переход к следующему вызову ассистента.
 */
function getLaterExecutionTurns(items, index) {
  let turns = 0;
  for (let cursor = index + 1; cursor < items.length; cursor++) {
    const item = items[cursor];
    if (isRealUserPrompt(item) || isToolCall(item)) {
      turns++;
    }
  }
  return turns;
}

function getCompressionProtection(items, retentionTurns = 1, options = {}) {
  const openCalls = new Map();
  const toolNames = new Map();
  const diagnosticCandidates = new Set();
  const diagnosticRetention = new Map();

  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    if (Array.isArray(item?.tool_calls)) {
      for (const toolCall of item.tool_calls) {
        const nestedCallId = getToolCallId(toolCall);
        if (!nestedCallId) continue;
        openCalls.set(nestedCallId, index);
        toolNames.set(nestedCallId, getToolName(toolCall));
      }
    }
    if (Array.isArray(item?.content)) {
      for (const part of item.content) {
        if (part && typeof part === "object" && part.type === "tool_use" && part.id) {
          openCalls.set(part.id, index);
          if (part.name) toolNames.set(part.id, String(part.name).toLowerCase());
        }
      }
    }
    const callId = getToolCallId(item);
    if (isToolCall(item) && callId) {
      openCalls.set(callId, index);
      toolNames.set(callId, getToolName(item));
    } else if (isToolOutput(item)) {
      const errorRetention = Number.isInteger(options.errorRetentionTurns)
        ? options.errorRetentionTurns
        : 2;
      const unfinishedRetention = Number.isInteger(options.unfinishedRetentionTurns)
        ? options.unfinishedRetentionTurns
        : 10;
      const specialRetention = Number.isInteger(options.specialRetentionTurns)
        ? options.specialRetentionTurns
        : 0;

      if (Array.isArray(item?.content)) {
        for (const part of item.content) {
          if (part && typeof part === "object" && (part.type === "tool_result" || part.type === "tool_call_output" || part.type === "function_output")) {
            const resultCallId = part.tool_use_id || part.tool_call_id;
            if (resultCallId) openCalls.delete(resultCallId);
            const partToolName = (resultCallId ? toolNames.get(resultCallId) || "" : "") || getToolName(part);
            const classification = classifyToolOutput(part, partToolName, {
              errorRetentionTurns: errorRetention,
              unfinishedRetentionTurns: unfinishedRetention,
              specialRetentionTurns: specialRetention,
            });
            if (classification.retentionTurns > 0) {
              diagnosticCandidates.add(index);
              const existingRetention = diagnosticRetention.get(index) || 0;
              diagnosticRetention.set(index, Math.max(existingRetention, classification.retentionTurns));
            }
          }
        }
      }
      if (callId) openCalls.delete(callId);
      const toolName = getToolName(item) || (callId ? toolNames.get(callId) || "" : "");
      const classification = classifyToolOutput(item, toolName, {
        errorRetentionTurns: errorRetention,
        unfinishedRetentionTurns: unfinishedRetention,
        specialRetentionTurns: specialRetention,
      });
      if (classification.retentionTurns > 0) {
        diagnosticCandidates.add(index);
        const existingRetention = diagnosticRetention.get(index) || 0;
        diagnosticRetention.set(index, Math.max(existingRetention, classification.retentionTurns));
      }
    }
  }

  const diagnosticIndices = new Set();
  for (const index of diagnosticCandidates) {
    const laterTurns = getLaterExecutionTurns(items, index);
    const keepForTurns = diagnosticRetention.get(index) || retentionTurns;
    if (laterTurns < keepForTurns) {
      diagnosticIndices.add(index);
    }
  }

  const activeStartIndex = findActiveTurnStartIndex(items);

  // Неразрешенные вызовы защищаем
  const currentWorkflowCalls = [...openCalls.entries()]
    .filter(([, index]) => index >= activeStartIndex)
    .map(([, index]) => index);

  return {
    activeStartIndex,
    workflowStartIndex: currentWorkflowCalls.length > 0 ? Math.min(...currentWorkflowCalls) : activeStartIndex,
    diagnosticIndices,
    diagnosticRetention,
    unmatchedHistoricalCalls: [...openCalls.values()].filter((index) => index < activeStartIndex),
  };
}

module.exports = {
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
};
