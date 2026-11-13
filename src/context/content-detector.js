const crypto = require("crypto");
const { codeSnapshotId, normalizeCodePath } = require("./code-freshness");
const { REAGENT_MCP_INSTRUCTION_MARKER } = require("./mcp-instruction");

/**
 * Детерминированный ID капсулы на основе SHA-256 хэша содержимого.
 * Обеспечивает Prompt Caching (Anthropic, DeepSeek, OpenAI).
 */
function getDeterministicCapsuleId(content) {
  const hash = crypto.createHash("sha256").update(String(content || "")).digest("hex").slice(0, 10);
  return "memo-" + hash;
}

function compactFileBlock(filepath, content, capsuleId) {
  const firstLines = content.split("\n").slice(0, 3).join("\n").slice(0, 150);
  const totalLength = content.length;
  const label = filepath ? `File: ${filepath}` : "Code/File Dump";
  return `[Reagent Compacted ${label} (${totalLength} bytes; capsule=${capsuleId}). Preview: ${firstLines}... (content truncated to save context budget)]`;
}

/**
 * Проверяет, является ли текст выводом инструмента агента (Cline, Roo, Cursor, Claude Code).
 * Поддерживает:
 * - [read_file for 'path'] Result: ...
 * - [execute_command for 'cmd'] Result: ...
 * - <tool_result>...</tool_result>
 * - <file_content path="...">...</file_content>
 * - <read_file_result>...</read_file_result>
 * - <execute_command_result>...</execute_command_result>
 */
function isAgentToolResultText(text) {
  if (typeof text !== "string" || text.length === 0) return false;
  const trimmed = text.trim();
  if (/^\[[\w_.-]+\s+for\s+['"][^'"]+['"]\]\s*Result:/i.test(trimmed)) return true;
  if (/^\[(?:execute_command|read_file|write_to_file|apply_diff|replace_in_file|search_files|list_files|browser_action|use_mcp_tool)[^\]]*\]\s*Result:/i.test(trimmed)) return true;
  if (/<(?:tool_result|file_content|read_file_result|execute_command_result)\b/i.test(trimmed)) return true;
  return false;
}

/**
 * Проверяет, является ли сообщение с role === 'user' на самом деле псевдо-пользовательским,
 * то есть автоматическим возвратом вывода инструмента (Anthropic protocol или текстовый режим Cline).
 */
function isPseudoUserMessage(msg) {
  if (!msg || typeof msg !== "object") return false;
  const role = msg.role || msg.type;
  if (role !== "user") return false;

  // 1. Anthropic tool_result внутри массива content
  if (Array.isArray(msg.content)) {
    const hasToolResultPart = msg.content.some(
      (part) => part && (part.type === "tool_result" || part.type === "tool_call_output" || part.type === "function_output")
    );
    if (hasToolResultPart) return true;
  }

  // 2. Текстовый вывод Cline в user content
  if (typeof msg.content === "string") {
    return isAgentToolResultText(msg.content);
  }

  return false;
}

/**
 * Проверяет, содержит ли текст явные признаки шума/вывода тестов/ошибок.
 */
function isNoiseContent(text) {
  if (typeof text !== "string" || text.length < 80) return false;
  return (
    text.includes("diff --git") ||
    text.includes("index ") ||
    text.includes("npm test") ||
    text.includes("pytest") ||
    text.includes("cargo test") ||
    text.includes("go test") ||
    text.includes("vitest") ||
    text.includes("jest") ||
    text.includes("Traceback (most recent call last):") ||
    text.includes("SyntaxError:") ||
    text.includes("TypeError:") ||
    text.includes("AssertionError:") ||
    text.includes("at Module._compile") ||
    text.includes("node:internal/") ||
    text.includes("find_by_name") ||
    text.includes("grep_search") ||
    text.includes("directory analysis") ||
    text.includes("BUILD FAILED") ||
    text.includes("FAILED (failures=") ||
    text.includes("FAILED (errors=") ||
    isAgentToolResultText(text)
  );
}

/**
 * Универсальная проверка, сжимаем ли контент.
 */
function isCompressibleContent(text, isToolOutput = false, isOldTurn = false) {
  if (typeof text !== "string") return false;
  const isAgentResult = isToolOutput || isAgentToolResultText(text);

  if (isOldTurn && isAgentResult && text.length >= 80) return true;
  if (isAgentResult && text.length >= 350) return true;
  if (text.length >= 350 && isNoiseContent(text)) return true;
  if (isOldTurn && isNoiseContent(text) && text.length >= 80) return true;
  if (isOldTurn && text.length >= 500) return true;
  if (text.length >= 1200) return true;
  return false;
}

/**
 * Компактизирует тяжелые дампы файлов и среды внутри системных/инструктивных сообщений:
 * 1. <file path="...">...</file> или <file_content path="...">...</file_content> (>= 1024 байт)
 * 2. <environment_details>...</environment_details> (>= 512 байт)
 * 3. Fenced code блоки (>= 2048 байт)
 * ВАЖНО: никогда не трогает <model_switch>...</model_switch> и общие системные правила.
 */
function compactSystemBlocks(text, sessionId, memoryStore) {
  if (typeof text !== "string" || text.length < 500) {
    return { text, savedBytes: 0 };
  }

  let savedBytes = 0;
  let result = text;

  // 1. Блоки файлов в XML-тегах: <file path="...">...</file> или <file_content path="...">...</file_content>
  result = result.replace(/<(file|file_content)\s+([^>]*?)>([\s\S]*?)<\/\1>/gi, (match, tag, attrs, body) => {
    if (body.length < 1024 || match.includes(REAGENT_MCP_INSTRUCTION_MARKER)) return match;
    const pathMatch = attrs.match(/path=["']([^"']+)["']/i);
    const filepath = pathMatch ? pathMatch[1] : "";
    const codePath = normalizeCodePath(filepath);
    if (!codePath) return match;
    const capsuleId = codeSnapshotId(sessionId, codePath, `system:${getDeterministicCapsuleId(body)}`, body);
    memoryStore.saveClassifiedCapsule({ sessionId, capsuleId, summary: `System file: ${codePath}`,
      exactContent: body, category: "code_snapshot", status: "archived", codePath,
      freshnessState: "unknown" });
    const replacement = `<${tag} ${attrs}>\n${compactFileBlock(filepath, body, capsuleId)}\n</${tag}>`;
    savedBytes += Buffer.byteLength(match, "utf8") - Buffer.byteLength(replacement, "utf8");
    return replacement;
  });

  // 2. Блоки <environment_details> (Cline / Roo / Cursor вкладки и списки файлов)
  result = result.replace(/<environment_details>([\s\S]*?)<\/environment_details>/gi, (match, body) => {
    if (body.length < 512 || match.includes(REAGENT_MCP_INSTRUCTION_MARKER)) return match;
    const capsuleId = getDeterministicCapsuleId(body);
    memoryStore.saveCapsule(sessionId, capsuleId, "System environment details", body);
    const preview = body.trim().split("\n").slice(0, 2).join(" ").slice(0, 100);
    const replacement = `[Reagent Compacted environment_details (${Buffer.byteLength(body, "utf8")} bytes; capsule=${capsuleId}). Summary: ${preview}...]`;
    savedBytes += Buffer.byteLength(match, "utf8") - Buffer.byteLength(replacement, "utf8");
    return replacement;
  });

  // 3. Fenced code блоки размером >= 2048 байт (исключая model_switch)
  result = result.replace(/(```[^\n]*\n)([\s\S]*?)(```)/g, (match, openFence, codeBody, closeFence) => {
    if (codeBody.length < 2048 || match.includes(REAGENT_MCP_INSTRUCTION_MARKER)) return match;
    const fenceHeader = openFence.trim().slice(3).trim();
    const capsuleId = getDeterministicCapsuleId(codeBody);
    memoryStore.saveCapsule(sessionId, capsuleId, fenceHeader ? `System code (${fenceHeader})` : "System code dump", codeBody);
    const replacement = `${openFence}${compactFileBlock(fenceHeader, codeBody, capsuleId)}\n${closeFence}`;
    savedBytes += Buffer.byteLength(match, "utf8") - Buffer.byteLength(replacement, "utf8");
    return replacement;
  });

  return { text: result, savedBytes };
}

/**
 * Компактизирует тяжелые аргументы в XML-вызовах инструментов Cline в исторических сообщениях ассистента:
 * <write_to_file><path>...</path><content>...тяжелый код...</content></write_to_file>
 */
function compactClineAssistantToolCalls(text, sessionId, memoryStore) {
  if (typeof text !== "string" || text.length < 1024) return { text, savedBytes: 0 };
  let savedBytes = 0;
  let result = text;

  result = result.replace(/<(content|diff)>([\s\S]*?)<\/\1>/gi, (match, tag, body) => {
    if (body.length < 1024) return match;
    const capsuleId = getDeterministicCapsuleId(body);
    memoryStore.saveCapsule(sessionId, capsuleId, `Historical Cline tool call ${tag}`, body);
    const preview = body.trim().split("\n").slice(0, 2).join(" ").slice(0, 80);
    const replacement = `<${tag}>[Reagent Compacted ${tag} (${Buffer.byteLength(body, "utf8")} bytes; capsule=${capsuleId}). Preview: ${preview}...]</${tag}>`;
    savedBytes += Buffer.byteLength(match, "utf8") - Buffer.byteLength(replacement, "utf8");
    return replacement;
  });

  return { text: result, savedBytes };
}

function compactNoiseText(text, capsuleId) {
  const maxPreview = Math.min(120, Math.max(25, Math.floor(text.length * 0.3)));
  const firstLines = text.split("\n").slice(0, 3).join("\n").slice(0, maxPreview);
  const totalLength = text.length;
  return "[Reagent Compacted " + totalLength + " bytes; capsule=" + capsuleId + ". Summary: " + firstLines + "... (output truncated to save context budget)]";
}

/**
 * Безопасное сжатие шума/выводов инструментов.
 *
 * Предыдущее состояние:
 * Любой текст сжимался, если compBytes < origBytes.
 * Проблема: короткие строки (120-150 байт) сжимались в маркеры длиной ~120 байт
 * с выигрышем в несколько байт ценой потери рассуждений модели и засорения памяти.
 *
 * Новое состояние:
 * Введен минимальный порог: текст должен быть не менее 200 байт и обеспечивать
 * чистую экономию не менее 60 байт, чтобы исключить паразитное сжатие.
 */
function tryCompactNoise(text, sessionId, memoryStore, label = "Tool output noise compacted") {
  if (typeof text !== "string") return null;
  if (text.includes("[Reagent Compacted")) return null;
  const origBytes = Buffer.byteLength(text, "utf8");
  if (origBytes < 200) return null;

  const capsuleId = getDeterministicCapsuleId(text);
  const compacted = compactNoiseText(text, capsuleId);
  const compBytes = Buffer.byteLength(compacted, "utf8");
  const savedBytes = origBytes - compBytes;

  if (compBytes < origBytes && savedBytes >= 60) {
    memoryStore.saveCapsule(sessionId, capsuleId, label, text);
    return { compacted, savedBytes };
  }
  return null;
}

module.exports = {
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
};
