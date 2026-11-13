const {
  classifyActionClass,
  buildActionCluster,
  formatClusterPlaceholder,
  MEGA_SHELVES,
  ACTION_CLASS_TO_SHELF,
  resolveShelfKey,
  getShelfCapsuleId,
  formatShelfPlaceholder,
  synthesizeShelfSummary,
  upsertActionIntoShelf,
  queryShelfContents,
  isProtectedCriticalAction,
  isProtectedCriticalTurn,
} = require("./action-cluster");
const { annotatePhysicalChronology } = require("./physical-chronology");
/**
 * reagent-antigravity.js
 * "Еврейский токенизатор" для Reagent Antigravity.
 * Движок оптимизации контекста JIGIT V2 для локального шлюза Reagent / CMPR.
 * 
 * ЖЕЛЕЗНЫЙ ЗАКОН ЧТЕНИЯ:
 * 1. Первичное прочтение (активный шаг / свежий tool result) НИКОГДА НЕ РЕЖЕТСЯ.
 *    Модель ОБЯЗАНА полностью прочитать вывод инструмента в сыром виде, чтобы принять решение.
 * 2. Усечение и вынос в MCP-капсулу (jigit-<hash>) происходят ТОЛЬКО ПОСЛЕ ТОГО, как
 *    ассистент уже прочитал этот вывод и сгенерировал свой последующий ответ (исторический шаг).
 * 3. Маркеры [JIGIT Engine: ...] никогда повторно не обрабатываются.
 */

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { estimateTokens } = require("../local/antigravity-heuristics");
const { classifyToolOutput } = require("./turn-boundary");
const { cleanCliNoise } = require("./cli-noise-stripper");

const ROUTING_METADATA_KEYS = new Set([
  "path",
  "file",
  "filepath",
  "file_path",
  "directory",
  "dir",
  "action",
  "taskid",
  "task_id",
  "id",
  "method",
  "status",
  "name",
  "type",
  "mode",
  "url",
  "endpoint",
  "toolsummary",
  "tool_summary",
  "isdaemon",
  "is_daemon",
  "waitmsbeforeasync",
  "wait_ms_before_async",
  "commandline",
  "command_line",
  "command",
  "cmd",
  "query",
  "prompt",
  "message",
  "search",
  "pattern",
  "servername",
  "server_name",
  "toolname",
  "tool_name",
  "arguments",
  "startline",
  "start_line",
  "endline",
  "end_line",
  "byteoffset",
  "byte_offset",
  "overwrite",
  "append",
]);

function isRoutingOrMetadataKey(key) {
  if (!key || typeof key !== "string") return false;
  const normalized = key.toLowerCase().replace(/[-_]/g, "");
  return ROUTING_METADATA_KEYS.has(normalized);
}

function isPayloadArgument(key, value) {
  if (value === null || value === undefined) return false;
  if (typeof value !== "string" && typeof value !== "object") return false;
  if (isRoutingOrMetadataKey(key)) return false;
  if (typeof value === "string" && value.trim().length === 0) return false;
  if (typeof value === "object" && Object.keys(value).length === 0) return false;
  return true;
}

function stripInternalFields(value) {
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      stripInternalFields(value[i]);
    }
    return value;
  }
  for (const key of Object.keys(value)) {
    if (key.startsWith("__")) {
      delete value[key];
    } else if (typeof value[key] === "object") {
      stripInternalFields(value[key]);
    }
  }
  return value;
}

class ReagentAntigravityTokenizer {
  constructor(options = {}) {
    this.contextCompare = options.contextCompare || null;
    this.localDb = options.localDb || null;
    this.memoryStore = options.memoryStore || (this.contextCompare ? this.contextCompare.memoryStore : null);
    if (!this.memoryStore && this.localDb) {
      try {
        const { MemoryStore } = require("./memory-store");
        this.memoryStore = new MemoryStore(this.localDb.db);
      } catch {}
    }
    this.liveActionBuffer = typeof options.liveActionBuffer === "number" ? options.liveActionBuffer : 30;
    this.wallActionBuffer = typeof options.wallActionBuffer === "number" ? options.wallActionBuffer : 40;
    this.windowTurns = typeof options.windowTurns === "number" ? options.windowTurns : 25;
    this.cotRetentionTurns = typeof options.cotRetentionTurns === "number" ? options.cotRetentionTurns : 4;
    this.maxToolChars = options.maxToolChars || 350;
    this.maxAssistantChars = options.maxAssistantChars || 1500;
    this.maxCodeLines = options.maxCodeLines || 60;
    this.maxThinkingChars = options.maxThinkingChars || 2000;
    this.capsuleGraceMs = options.capsuleGraceMs !== undefined ? options.capsuleGraceMs : 30 * 60 * 1000;
    this.errorRetentionTurns = Number.isInteger(options.errorRetentionTurns) ? options.errorRetentionTurns : 2;
    this.savedCapsuleIds = new Set();
    // Dynamic TotalOut & HistFR Damper constants
    this.targetPrefixBytes = options.targetPrefixBytes || options.targetTotalOutBytes || (512 * 1024);
    this.targetTotalOutBytes = this.targetPrefixBytes; // 512 KB (~128k tokens) emergency ceiling; preserves append-only KV cache below ceiling
    this.minHistFrBytes = options.minHistFrBytes || (12 * 1024); // 12 KB floor for HistFR breathing room
  }

  /**
   * Схлопывание повторяющихся зацикливаний (mode collapse / reasoning loops)
   */
  collapseRepetitiveLoops(text) {
    if (typeof text !== "string" || text.length < 100) return text;
    if (text.includes("[JIGIT:")) return text; // Уже обработано

    // Паттерны от 20 до 250 символов, повторяющиеся 2 и более раз подряд
    const loopRegex = /((?:.{20,250}?))(?:\s*\1){2,}/gis;
    return text.replace(loopRegex, (match, unit) => {
      const matchLen = match.length;
      const unitLen = unit.trim().length;
      if (unitLen === 0) return match;
      const count = Math.floor(matchLen / unitLen);
      return `${unit.trim()}\n\n[JIGIT: Repetitive reasoning loop collapsed (${count} redundant cycles purged)]`;
    });
  }

  stripConversationTranscript(text) {
    if (typeof text !== "string" || !text.includes("<conversation_transcript>")) return text;
    return text.replace(/<conversation_transcript>[\s\S]*?<\/conversation_transcript>/gi, "").trim();
  }

  /**
   * Детерминированное хеширование для создания капсулы
   */
  getHash(content) {
    return crypto.createHash("sha256").update(String(content || "")).digest("hex").slice(0, 10);
  }

  /**
   * Сохранение оригинального фрагмента в хранилище капсул
   */
  getShelfData(shelfKey, sessionId = "antigravity-local") {
    const normKey = resolveShelfKey(shelfKey);
    const capsuleId = getShelfCapsuleId(normKey);

    if (this.activeShelves && this.activeShelves.has(`${sessionId}:${normKey}`)) {
      return this.activeShelves.get(`${sessionId}:${normKey}`);
    }

    let shelfData = null;
    if (this.memoryStore && typeof this.memoryStore.getCapsule === "function") {
      const raw = this.memoryStore.getCapsule(capsuleId, sessionId);
      if (raw) {
        try {
          shelfData = JSON.parse(raw);
        } catch {}
      }
    }

    if (!shelfData) {
      const meta = MEGA_SHELVES[normKey] || MEGA_SHELVES.system;
      shelfData = {
        shelfId: normKey,
        capsuleId,
        label: meta.label,
        sessionId,
        totalActions: 0,
        firstTimestamp: Date.now(),
        lastTimestamp: Date.now(),
        summary: "",
        items: [],
      };
    }

    if (!this.activeShelves) this.activeShelves = new Map();
    this.activeShelves.set(`${sessionId}:${normKey}`, shelfData);
    return shelfData;
  }

  upsertShelfAction(shelfKey, actionItem, sessionId = "antigravity-local") {
    const existing = this.getShelfData(shelfKey, sessionId);
    const { shelfData, isUpdated } = upsertActionIntoShelf(shelfKey, actionItem, existing, sessionId);
    if (isUpdated) {
      if (!this.activeShelves) this.activeShelves = new Map();
      this.activeShelves.set(`${sessionId}:${shelfData.shelfId}`, shelfData);
      this.saveCapsule(shelfData.capsuleId, shelfData.summary, JSON.stringify(shelfData, null, 2), "mega_shelf", sessionId);
    }
    return shelfData;
  }

  saveCapsule(capsuleId, summary, exactContent, category = "tool_output", sessionId = "antigravity-local") {
    const isShelf = category === "mega_shelf" || String(capsuleId || "").startsWith("jigit-shelf-");
    const cacheKey = `${sessionId}:${capsuleId}`;
    if (!isShelf && this.savedCapsuleIds.has(cacheKey)) {
      return;
    }
    if (this.savedCapsuleIds.size > 10000) {
      this.savedCapsuleIds.clear();
    }
    this.savedCapsuleIds.add(cacheKey);

    if (this.memoryStore) {
      if (typeof this.memoryStore.saveClassifiedCapsule === "function") {
        this.memoryStore.saveClassifiedCapsule({
          sessionId,
          capsuleId,
          summary,
          exactContent,
          category,
          status: "archived",
          metadata: { engine: "reagent-antigravity", len: exactContent.length },
        });
      } else if (typeof this.memoryStore.saveCapsule === "function") {
        this.memoryStore.saveCapsule(sessionId, capsuleId, summary, exactContent);
      } else if (this.memoryStore.db) {
        const stmt = this.memoryStore.db.prepare(`
          INSERT OR REPLACE INTO memory_capsules (id, session_id, capsule_id, summary, exact_content, created_at, category, status)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);
        stmt.run(`cap_${capsuleId}`, sessionId, capsuleId, summary, exactContent, Date.now(), category, "archived");
      }
    }

    // Persist JSON capsule into both Reagent storage (~/.cmpr/capsules) and jigit-memory MCP storage (argon/capsules)
    try {
      const payload = {
        id: capsuleId,
        capsuleId,
        sessionId,
        summary,
        category,
        content: String(exactContent ?? ""),
        exactContent: String(exactContent ?? ""),
        lineCount: exactContent ? String(exactContent).split("\n").length : 1,
        length: Buffer.byteLength(String(exactContent ?? ""), "utf8"),
        createdAt: new Date().toISOString(),
        timestamp: Date.now(),
      };
      const payloadStr = JSON.stringify(payload, null, 2);

      const targetDirs = [
        path.join(os.homedir(), ".cmpr", "capsules", String(sessionId || "default")),
      ];

      for (const dir of targetDirs) {
        try {
          if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
          const filePath = path.join(dir, `${capsuleId}.json`);
          if (!fs.existsSync(filePath)) {
            fs.writeFileSync(filePath, payloadStr, "utf8");
          }
        } catch {}
      }
    } catch {
      // non-fatal
    }
  }

  /**
   * Удаление дисковых JSON-файлов капсулы
   */
  removeDiskCapsule(capsuleId, sessionId = "antigravity-local", db = null) {
    try {
      const sessionPaths = [
        path.join(os.homedir(), ".cmpr", "capsules", String(sessionId || "antigravity-local"), `${capsuleId}.json`),
      ];
      for (const p of sessionPaths) {
        try {
          if (fs.existsSync(p)) fs.unlinkSync(p);
        } catch {}
      }

      let otherRefsCount = 0;
      if (db) {
        try {
          const checkStmt = db.prepare("SELECT count(*) as cnt FROM memory_capsules WHERE capsule_id = ?");
          const row = checkStmt.get(capsuleId);
          otherRefsCount = row ? row.cnt : 0;
        } catch {}
      }

      if (otherRefsCount === 0) {
        const rootPaths = [
          path.join(os.homedir(), ".cmpr", "capsules", `${capsuleId}.json`),
        ];
        for (const p of rootPaths) {
          try {
            if (fs.existsSync(p)) fs.unlinkSync(p);
          } catch {}
        }
      }
    } catch {}
  }

  /**
   * Очистка капсул из SQLite и с диска, на которые больше нет ссылок в активном контексте
   */
  pruneOrphanedCapsules(payloadOrContents, sessionId = "antigravity-local", options = {}) {
    if (!sessionId) return 0;
    try {
      const activeIds = new Set();
      const str = typeof payloadOrContents === "string" ? payloadOrContents : JSON.stringify(payloadOrContents);
      const matches = str.matchAll(/(?:jigit|memo)(?:-[a-zA-Z0-9_]+)+/g);
      for (const m of matches) {
        activeIds.add(m[0]);
      }

      let deletedCount = 0;
      const db = (this.memoryStore && this.memoryStore.db) ? this.memoryStore.db : (this.localDb ? this.localDb.db : null);

      if (db) {
        try {
          const graceMs = options.graceMs !== undefined ? options.graceMs : this.capsuleGraceMs;
          const cutoffTime = graceMs > 0 ? (Date.now() - graceMs) : (Date.now() + 1000);

          const rows = db.prepare("SELECT capsule_id, created_at FROM memory_capsules WHERE session_id = ? AND created_at <= ?").all(sessionId, cutoffTime);
          if (Array.isArray(rows) && rows.length > 0) {
            const deleteStmt = db.prepare("DELETE FROM memory_capsules WHERE session_id = ? AND capsule_id = ?");
            for (const row of rows) {
              const capId = row.capsule_id;
              if (!activeIds.has(capId)) {
                deleteStmt.run(sessionId, capId);
                deletedCount++;
                this.savedCapsuleIds.delete(`${sessionId}:${capId}`);
                this.removeDiskCapsule(capId, sessionId, db);
              }
            }
          }
        } catch {}
      }

      return deletedCount;
    } catch {
      return 0;
    }
  }

  /**
   * Проверка, является ли строка сжатым плейсхолдером капсулы JIGIT
   */
  isCapsulePlaceholder(str) {
    if (typeof str !== "string" || str.length > 500) return false;
    const trimmed = str.trim();
    const isJigitPrefix = trimmed.startsWith("[JIGIT:") || trimmed.startsWith("[JIGIT Capsule:") || trimmed.startsWith("[Reagent Compacted");
    return isJigitPrefix && (trimmed.includes("call_mcp_tool") || trimmed.includes("jigit_restore_capsule"));
  }

  /**
   * Сжатие отдельной части functionResponse (поддержка строк, массивов MCP и вложенных объектов)
   */
  compactFunctionResponsePart(part, sessionId = "antigravity-local", isRecent = false) {
    if (!part || !part.functionResponse) return { part, savedChars: 0, compactedCount: 0 };
    const fr = part.functionResponse;
    const resp = fr.response;
    if (!resp || typeof resp !== "object") return { part, savedChars: 0, compactedCount: 0 };

    const toolName = fr.name || "tool";
    let updatedResp = null;
    let savedChars = 0;
    let compactedCount = 0;

    for (const k of Object.keys(resp)) {
      let val = resp[k];
      if (val === undefined || val === null) continue;

      // 1. Медиа-объекты (скриншоты, inlineData, fileData, image_url)
      if (typeof val === "object") {
        const mediaRes = this.compactMediaPart(val, sessionId);
        if (mediaRes) {
          compactedCount++;
          savedChars += mediaRes.savedChars;
          if (!updatedResp) updatedResp = { ...resp };
          updatedResp[k] = mediaRes.compactedPart;
          continue;
        }
      }

      // 2. Строковые выводы инструментов
      if (typeof val === "string") {
        if (toolName.toLowerCase() === "run_command") {
          const cleaned = cleanCliNoise(val);
          if (cleaned !== val) {
            savedChars += Math.max(0, val.length - cleaned.length);
            val = cleaned;
            if (!updatedResp) updatedResp = { ...resp };
            updatedResp[k] = cleaned;
          }
        }

        if (!isRecent && val.length > this.maxToolChars) {
          // Исключение: защищенные инструменты взаимодействия (ask_question) не капсулируются
          if (isProtectedCriticalAction(toolName)) continue;

          const isRestored = toolName.toLowerCase().includes("restore_capsule") || val.includes("=== Restored Capsule:");
          const isIdeNotice = val.includes("The output was large and was saved to:") && val.length < 1000;
          const isAlreadyCompacted = this.isCapsulePlaceholder(val);
          const isShelfPlaceholder = typeof val === "string" && val.length < 500 && (val.includes("JIGIT Mega-Shelf:") || val.includes("[Archived in JIGIT Mega-Shelf:") || val.includes("[Mega-Shelf:"));
          if (isRestored || isIdeNotice || isAlreadyCompacted || isShelfPlaceholder) continue;

          const classification = classifyToolOutput(val, toolName);
          if (classification.isUnfinished) continue;

          const beforeLen = val.length;
          const compacted = this.compactToolOutput(toolName, val, sessionId);
          if (compacted !== val) {
            compactedCount++;
            savedChars += Math.max(0, beforeLen - compacted.length);
            if (!updatedResp) updatedResp = { ...resp };
            updatedResp[k] = compacted;
          }
          continue;
        }
      }

      // 3. Массивы (MCP формат: content: [{ type: "text", text: "..." }] или массивы элементов)
      if (Array.isArray(val)) {
        let arrayModified = false;
        const newArray = val.map((item) => {
          if (item && typeof item === "object") {
            const mediaRes = this.compactMediaPart(item, sessionId);
            if (mediaRes) {
              compactedCount++;
              savedChars += mediaRes.savedChars;
              arrayModified = true;
              return mediaRes.compactedPart;
            }
            if (typeof item.text === "string" && item.text.length > this.maxToolChars) {
              const isRestored = toolName.toLowerCase().includes("restore_capsule") || item.text.includes("=== Restored Capsule:");
              const isAlreadyCompacted = this.isCapsulePlaceholder(item.text);
              if (!isRestored && !isAlreadyCompacted) {
                if (!classifyToolOutput(item.text, toolName).isUnfinished) {
                  const beforeLen = item.text.length;
                  const compactedText = this.compactToolOutput(toolName, item.text, sessionId);
                  if (compactedText !== item.text) {
                    compactedCount++;
                    savedChars += Math.max(0, beforeLen - compactedText.length);
                    arrayModified = true;
                    return { ...item, text: compactedText };
                  }
                }
              }
            }
          }
          return item;
        });

        if (arrayModified) {
          if (!updatedResp) updatedResp = { ...resp };
          updatedResp[k] = newArray;
          continue;
        }

        const arrStr = JSON.stringify(val);
        if (!isRecent && arrStr.length > this.maxToolChars) {
          const beforeLen = arrStr.length;
          const compacted = this.compactToolOutput(toolName, arrStr, sessionId);
          if (compacted !== arrStr) {
            compactedCount++;
            savedChars += Math.max(0, beforeLen - compacted.length);
            if (!updatedResp) updatedResp = { ...resp };
            updatedResp[k] = compacted;
          }
        }
        continue;
      }

      // 4. Вложенные объекты (тяжелые структуры данных)
      if (typeof val === "object" && val !== null) {
        const objStr = JSON.stringify(val);
        if (!isRecent && objStr.length > this.maxToolChars) {
          const beforeLen = objStr.length;
          const compacted = this.compactToolOutput(toolName, objStr, sessionId);
          if (compacted !== objStr) {
            compactedCount++;
            savedChars += Math.max(0, beforeLen - compacted.length);
            if (!updatedResp) updatedResp = { ...resp };
            updatedResp[k] = compacted;
          }
        }
      }
    }

    if (updatedResp) {
      return {
        part: { ...part, functionResponse: { ...fr, response: updatedResp } },
        savedChars,
        compactedCount,
      };
    }

    return { part, savedChars: 0, compactedCount: 0 };
  }

  /**
   * Сжатие вывода одиночного исторического хода пользователя с ответом инструмента
   */
  compactSingleHistoricalUserTurn(turn, sessionId = "antigravity-local") {
    if (!turn) return turn;
    const parts = Array.isArray(turn.parts) ? turn.parts : (Array.isArray(turn.content) ? turn.content : null);
    if (!parts) return turn;
    let modified = false;
    const optParts = parts.map((p) => {
      if (p && p.functionResponse) {
        const res = this.compactFunctionResponsePart(p, sessionId, false);
        if (res.part !== p) {
          modified = true;
          return res.part;
        }
      }
      return p;
    });
    if (!modified) return turn;
    const clone = { ...turn };
    if (Array.isArray(clone.parts)) clone.parts = optParts;
    else clone.content = optParts;
    return clone;
  }

  /**
   * Ультра-компактное сжатие тяжелого вывода инструмента БЕЗ 900-символьных хвостов.
   * ВЫЗЫВАЕТСЯ СТРОГО ПОСЛЕ ПЕРВИЧНОГО ПРОЧТЕНИЯ!
   */
  compactToolOutput(toolName, output, sessionId = "antigravity-local") {
    if (typeof output !== "string" || output.length <= this.maxToolChars) {
      return output;
    }

    // Если уже сжато в капсулу или на полку Mega-Shelf — не трогаем (маркер всегда < 500 символов)
    const isShelfMarker = output.length < 500 && (output.includes("JIGIT Mega-Shelf:") || output.includes("Archived in JIGIT Mega-Shelf:") || output.includes("capsule=memo-"));
    if (this.isCapsulePlaceholder(output) || isShelfMarker) {
      return output;
    }
    // Защита от уробороса: не сжимать восстановленные капсулы
    // и короткие уведомления IDE о превышении лимита вывода
    const lowerTool = String(toolName || "").toLowerCase();
    const isIdeNotice = output.includes("The output was large and was saved to:") && output.length < 1000;
    const isRestored = lowerTool.includes("restore_capsule") || (output.length < 500 && output.includes("=== Restored Capsule:"));
    if (isRestored || isIdeNotice) {
      return output;
    }

    const hash = `jigit-${this.getHash(output)}`;
    const originalLen = output.length;
    const firstLine = output.trim().split("\n")[0].slice(0, 50).trim().replace(/[\[\]]/g, "");

    const summary = `Tool '${toolName}' raw output (${originalLen} characters)`;
    this.saveCapsule(hash, summary, output, "tool_output", sessionId);

    return `[Tool '${toolName}' output (${originalLen}c omitted from history: ${firstLine}...)]`;
  }

  /**
   * Сжатие тяжелых аргументов инструментов (>240 символов) в истории
   */


  /**
   * Сжатие исторических ответов ассистента старше 2 ходов диало��а
   */
  compactAssistantResponse(content, sessionId = "antigravity-local") {
    // Model responses and dialogue reasoning are preserved completely without truncation
    return content;
  }

  /**
   * Умное сжатие снимков файлов кода >60 строк ПОСЛЕ их использования в истории
   */
  /**
   * Сжатие медиа-блоков (inlineData / inline_data / fileData / image) в истории после первого просмотра
   */
  compactMediaPart(part, sessionId = "antigravity-local") {
    if (!part || typeof part !== "object") return null;
    const isInline = Boolean(part.inlineData || part.inline_data);
    const isFile = Boolean(part.fileData || part.file_data);
    const isImageObj = part.type === "image" || part.type === "image_url" || part.type === "input_image" || Boolean(part.image_url);
    const isRawData = (Boolean(part.mimeType) || Boolean(part.mime_type)) && typeof part.data === "string";
    const isMediaObj = Boolean(part.media);
    if (!isInline && !isFile && !isImageObj && !isRawData && !isMediaObj) return null;

    let mimeType = "image/jpeg";
    let dataPayload = "";
    if (part.inlineData) {
      mimeType = part.inlineData.mimeType || part.inlineData.mime_type || mimeType;
      dataPayload = part.inlineData.data || "";
    } else if (part.inline_data) {
      mimeType = part.inline_data.mime_type || part.inline_data.mimeType || mimeType;
      dataPayload = part.inline_data.data || "";
    } else if (part.fileData) {
      mimeType = part.fileData.mimeType || part.fileData.mime_type || "application/octet-stream";
      dataPayload = part.fileData.fileUri || part.fileData.file_uri || "";
    } else if (part.file_data) {
      mimeType = part.file_data.mime_type || part.file_data.mimeType || "application/octet-stream";
      dataPayload = part.file_data.file_uri || part.file_data.fileUri || "";
    } else if (part.image_url) {
      const url = typeof part.image_url === "string" ? part.image_url : part.image_url.url;
      dataPayload = url || "";
      if (url && url.startsWith("data:")) {
        const semi = url.indexOf(";");
        if (semi > 5) mimeType = url.slice(5, semi);
      }
    } else if (isRawData) {
      mimeType = part.mimeType || part.mime_type || mimeType;
      dataPayload = part.data || "";
    } else if (part.media) {
      if (Array.isArray(part.media) && part.media.length > 0) {
        const m = part.media[0];
        mimeType = m.mime_type || m.mimeType || mimeType;
        dataPayload = m.data || m.uri || "";
      } else if (typeof part.media === "object") {
        mimeType = part.media.mime_type || part.media.mimeType || mimeType;
        dataPayload = part.media.data || part.media.uri || "";
      }
    }

    if (!dataPayload) return null;
    if (typeof dataPayload === "string" && /^https?:\/\//i.test(dataPayload)) return null;

    const exactSavedContent = JSON.stringify(part);
    const originalLen = exactSavedContent.length;
    if (originalLen < 256) return null;

    const hash = `jigit-media-${this.getHash(exactSavedContent)}`;
    const summary = `Attached media item (${mimeType}, ${originalLen} chars)`;
    this.saveCapsule(hash, summary, exactSavedContent, "image", sessionId);

    const placeholder = `[Media item (${mimeType}, ${originalLen} chars archived)]`;
    return {
      compactedPart: { text: placeholder },
      savedChars: Math.max(0, originalLen - placeholder.length),
      capsuleId: hash,
      mimeType,
    };
  }

  compactCodeSnapshot(filePath, codeText, sessionId = "antigravity-local") {
    if (typeof codeText !== "string") return codeText;
    if (codeText.length < 500 && codeText.includes("[JIGIT Engine:")) return codeText;

    const lines = codeText.split("\n");
    if (lines.length <= this.maxCodeLines) return codeText;

    const hash = `jigit-code-${this.getHash(codeText)}`;
    const head = lines.slice(0, 35).join("\n");
    const tail = lines.slice(-15).join("\n");
    const omittedCount = lines.length - 50;

    const summary = `Code snapshot of '${filePath}' (${lines.length} lines)`;
    this.saveCapsule(hash, summary, codeText, "code_snapshot", sessionId);

    return `${head}\n\n// [${omittedCount} lines of unchanged code omitted from history]\n\n${tail}`;
  }

  /**
   * Оптимизация нативного формата Cloud Code Gemini contents
   */
  /**
   * Сжатие аргументов вызова инструмента в истории (Candidate 1 & User Directive: все веса аргументов выносятся в MCP независимо от длины)
   */
  compactToolArgument(toolName, argName, value, sessionId = "antigravity-local") {
    if (value === null || value === undefined) return value;
    const isObj = typeof value === "object";
    const valStr = isObj ? JSON.stringify(value) : String(value);
    if (typeof value !== "string" && typeof value !== "object") return value;
    if (!valStr || valStr.trim().length === 0) {
      return value;
    }
    const markerPrefix = String.fromCharCode(91) + "JIGIT";
    if (valStr.length < 500 && (valStr.includes(markerPrefix) || valStr.includes("jigit-arg-") || valStr.includes("reagent_capsule"))) {
      return value;
    }
    // Никогда не сжимать аргументы инструментов восстановления капсул и пути к .system_generated
    const lowerTool = String(toolName || "").toLowerCase();
    if (
      lowerTool.includes("restore_capsule") ||
      argName === "capsule_id" ||
      (isObj && (value.ToolName === "jigit_restore_capsule" || value.capsule_id)) ||
      (typeof value === "string" && (value.includes("jigit_restore_capsule") || value.includes(".system_generated")))
    ) {
      return value;
    }

    const hash = "jigit-arg-" + this.getHash(valStr);
    const originalLen = valStr.length;
    const firstLine = valStr.trim().split("\n")[0].slice(0, 50).trim().replace(/[\[\]]/g, "");
    const firstLineSnippet = firstLine ? firstLine + "... | " : "";

    const summary = "Tool '" + toolName + "' argument '" + argName + "' (" + originalLen + " characters)";
    this.saveCapsule(hash, summary, valStr, "tool_argument", sessionId);

    return markerPrefix + ": Tool '" + toolName + "' arg '" + argName + "' (" + originalLen + "c; " + hash + "). " + firstLineSnippet + String.fromCharCode(93);
  }

  /**
   * Инвалидация устаревших чтений файлов (Stale File Read Superseding).
   * Если файл был прочитан (read_file), а позже отредактирован (edit_file / write_file)
   * или прочитан повторно, более ранний вывод read_file схлопывается в компактное уведомление.
   */
  supersedeStaleFileReads(turns = []) {
    if (!Array.isArray(turns) || turns.length < 2) return 0;

    const fileOps = [];
    for (let i = 0; i < turns.length; i++) {
      const turn = turns[i];
      if (!turn) continue;
      const parts = Array.isArray(turn.parts) ? turn.parts : (Array.isArray(turn.content) ? turn.content : []);
      for (const p of parts) {
        if (!p) continue;
        const fc = p.functionCall || (p.function && p.type === "function" ? p.function : null);
        if (fc && fc.name) {
          const name = fc.name.toLowerCase();
          const args = fc.args || fc.arguments || {};
          const filePath = typeof args.Path === "string" ? args.Path : (typeof args.path === "string" ? args.path : (typeof args.FilePath === "string" ? args.FilePath : null));
          if (filePath) {
            const normPath = filePath.replace(/\\/g, "/").toLowerCase();
            if (name === "read_file") {
              let frPart = null;
              if (i + 1 < turns.length) {
                const nextTurn = turns[i + 1];
                const nextParts = Array.isArray(nextTurn.parts) ? nextTurn.parts : (Array.isArray(nextTurn.content) ? nextTurn.content : []);
                frPart = nextParts.find(np => np && np.functionResponse && (np.functionResponse.name === "read_file" || np.functionResponse.name === fc.name));
              }
              fileOps.push({
                index: i,
                type: "read",
                rawPath: filePath,
                normPath,
                startLine: args.StartLine || args.start_line || null,
                endLine: args.EndLine || args.end_line || null,
                frPart,
              });
            } else if (name === "edit_file" || name === "write_file") {
              fileOps.push({
                index: i,
                type: "modify",
                rawPath: filePath,
                normPath,
              });
            }
          }
        }
      }
    }

    if (fileOps.length < 2) return { count: 0, savedChars: 0 };

    let count = 0;
    let savedChars = 0;
    for (let k = 0; k < fileOps.length; k++) {
      const op = fileOps[k];
      if (op.type !== "read" || !op.frPart) continue;

      let laterOp = null;
      for (let m = k + 1; m < fileOps.length; m++) {
        const candidate = fileOps[m];
        if (candidate.normPath !== op.normPath) continue;

        if (candidate.type === "modify") {
          laterOp = candidate;
          break;
        }

        if (candidate.type === "read") {
          const isLaterFull = candidate.startLine == null && candidate.endLine == null;
          const isEarlierFull = op.startLine == null && op.endLine == null;
          const isSameRange = candidate.startLine === op.startLine && candidate.endLine === op.endLine;
          if (isLaterFull || isEarlierFull || isSameRange) {
            laterOp = candidate;
            break;
          }
        }
      }

      if (laterOp) {
        const reason = laterOp.type === "modify" ? "modification" : "read";
        const notice = `[Read superseded by subsequent ${reason} of ${op.rawPath}; file state updated]`;
        const fr = op.frPart.functionResponse;
        if (fr) {
          let beforeLen = 0;
          if (typeof fr.response === "object" && fr.response !== null) {
            if (typeof fr.response.output === "string") {
              beforeLen = fr.response.output.length;
              fr.response.output = notice;
            } else if (typeof fr.response.content === "string") {
              beforeLen = fr.response.content.length;
              fr.response.content = notice;
            } else {
              fr.response.output = notice;
            }
          } else if (typeof fr.response === "string") {
            beforeLen = fr.response.length;
            fr.response = notice;
          }
          count++;
          savedChars += Math.max(0, beforeLen - notice.length);
        }
      }
    }

    return { count, savedChars };
  }

  /**
   * Схлопывание промежуточного поллинга фоновых задач (Task Polling Deduplication).
   * Если модель многократно вызывает manage_task { Action: "status" } для одного TaskId,
   * получая промежуточный статус "running" без ошибок, промежуточные ответы схлопываются в:
   * [Background task <id> polled: running (redundant polling cycle collapsed)]
   * Финальный статус (DONE, FAILED, CRASHED или последний ход) сохраняется с полными деталями.
   */
  collapseTaskPolling(turns = []) {
    if (!Array.isArray(turns) || turns.length < 2) return { collapsedCycles: 0, savedChars: 0 };

    const taskOps = [];
    for (let i = 0; i < turns.length; i++) {
      const turn = turns[i];
      if (!turn) continue;
      const parts = Array.isArray(turn.parts) ? turn.parts : (Array.isArray(turn.content) ? turn.content : []);
      for (const p of parts) {
        if (!p) continue;
        const fc = p.functionCall || (p.function && p.type === "function" ? p.function : null);
        if (fc && fc.name && fc.name.toLowerCase() === "manage_task") {
          const args = fc.args || fc.arguments || {};
          const action = String(args.Action || args.action || "").toLowerCase();
          const taskId = String(args.TaskId || args.task_id || args.taskId || "");
          if (action === "status" && taskId) {
            let frPart = null;
            if (i + 1 < turns.length) {
              const nextTurn = turns[i + 1];
              const nextParts = Array.isArray(nextTurn.parts) ? nextTurn.parts : (Array.isArray(nextTurn.content) ? nextTurn.content : []);
              frPart = nextParts.find(np => np && np.functionResponse && np.functionResponse.name === "manage_task");
            }
            if (frPart) {
              const resp = frPart.functionResponse.response || {};
              const text = typeof resp === "object" ? (resp.output || resp.content || JSON.stringify(resp)) : String(resp);
              const isRunning = /status:\s*running/i.test(text);
              const isError = /status:\s*(?:failed|crashed|error)|fatal|traceback|exception/i.test(text);
              taskOps.push({
                turnIndex: i,
                taskId,
                frPart,
                text,
                isRunning,
                isError,
              });
            }
          }
        }
      }
    }

    if (taskOps.length < 2) return { collapsedCycles: 0, savedChars: 0 };

    let collapsedCycles = 0;
    let savedChars = 0;

    const byTask = new Map();
    for (const op of taskOps) {
      if (!byTask.has(op.taskId)) byTask.set(op.taskId, []);
      byTask.get(op.taskId).push(op);
    }

    for (const [taskId, list] of byTask.entries()) {
      if (list.length < 2) continue;

      for (let k = 0; k < list.length - 1; k++) {
        const current = list[k];
        if (current.isRunning && !current.isError) {
          const notice = `[Background task ${taskId} polled: running (redundant polling cycle collapsed)]`;
          const fr = current.frPart.functionResponse;
          let beforeLen = 0;
          if (fr) {
            if (typeof fr.response === "object" && fr.response !== null) {
              if (typeof fr.response.output === "string") {
                beforeLen = fr.response.output.length;
                fr.response.output = notice;
              } else if (typeof fr.response.content === "string") {
                beforeLen = fr.response.content.length;
                fr.response.content = notice;
              } else {
                fr.response.output = notice;
              }
            } else if (typeof fr.response === "string") {
              beforeLen = fr.response.length;
              fr.response = notice;
            }
            collapsedCycles++;
            savedChars += Math.max(0, beforeLen - notice.length);
          }
        }
      }
    }

    return { collapsedCycles, savedChars };
  }

  processCloudCodeContents(contents = [], sessionId = "antigravity-local") {
    if (!Array.isArray(contents) || contents.length === 0) return { contents, savedChars: 0, compactedCount: 0 };
    let savedChars = 0;
    let compactedCount = 0;

    const isHumanPrompt = (turn) => {
      if (!turn || turn.role !== "user") return false;
      const parts = Array.isArray(turn.parts) ? turn.parts : (Array.isArray(turn.content) ? turn.content : []);
      if (parts.length === 0) return false;
      if (parts.some((p) => p && p.functionResponse)) return false;
      // Clean away IDE metadata/system blocks to find real human query text
      const rawText = parts
        .filter((p) => p && typeof p.text === "string" && !p.functionCall && !p.functionResponse)
        .map((p) => p.text)
        .join(" ");

      const strippedHumanText = rawText
        .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, "")
        .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, "")
        .replace(/\[Message\]\s+timestamp=[\s\S]*?content=\[Notice\][^\n]*/gi, "")
        .trim();

      // If the turn contains only an IDE system notification with no human message, it is NOT a human prompt
      if (!strippedHumanText && parts.some((p) => typeof p?.text === "string" && (
        p.text.includes("<SYSTEM_MESSAGE>") ||
        p.text.includes("<system_instruction>") ||
        p.text.includes("[Notice]") ||
        p.text.includes("sender=system") ||
        p.text.includes("priority=MESSAGE_PRIORITY")
      ))) {
        return false;
      }
      return Boolean(strippedHumanText);
    };

    const mergeTurns = (turnA, turnB) => {
      const partsA = Array.isArray(turnA.parts) ? turnA.parts : (Array.isArray(turnA.content) ? turnA.content : []);
      const partsB = Array.isArray(turnB.parts) ? turnB.parts : (Array.isArray(turnB.content) ? turnB.content : []);
      const mergedParts = [];
      let combinedText = "";

      for (const p of partsA) {
        if (p && typeof p.text === "string" && !p.functionCall && !p.functionResponse) {
          combinedText = combinedText ? `${combinedText}\n\n${p.text}` : p.text;
        } else if (p) {
          mergedParts.push(p);
        }
      }
      for (const p of partsB) {
        if (p && typeof p.text === "string" && !p.functionCall && !p.functionResponse) {
          combinedText = combinedText ? `${combinedText}\n\n${p.text}` : p.text;
        } else if (p) {
          mergedParts.push(p);
        }
      }
      if (combinedText) {
        mergedParts.unshift({ text: combinedText });
      }
      const clone = { ...turnA };
      if (Array.isArray(turnA.parts)) clone.parts = mergedParts;
      else clone.content = mergedParts;
      return clone;
    };

    // Differentiate between Task Finalization (clean slate) and In-Iteration Steering (continuation/feedback).
    const isContinuationPrompt = (turn) => {
      if (!turn) return false;
      const parts = Array.isArray(turn.parts) ? turn.parts : (Array.isArray(turn.content) ? turn.content : []);
      const text = parts.map((p) => p?.text || "").join(" ").trim();
      if (!text) return false;
      if (
        text.includes("The user has approved this document") ||
        text.includes("Comments on artifact URI:") ||
        text.includes("<USER_FEEDBACK>") ||
        text.includes("The user approved the plan") ||
        text.includes("[Completed milestone:")
      ) {
        return true;
      }
      const cleanPrompt = text
        .replace(/<\/?(?:USER_REQUEST|USER_FEEDBACK|ADDITIONAL_METADATA|SYSTEM_MESSAGE)[^>]*>/gi, " ")
        .replace(/\s+/g, " ")
        .trim();
      return /^(?:продолжи|продолжай|дальше|давай|continue|go on|proceed|ok|ок|да|yes|y|proceed with the plan|next|next step)(?:\s|[.,!?;:]|$)/i.test(cleanPrompt);
    };

    let activeTaskStartIdx = -1;
    for (let i = contents.length - 1; i >= 0; i--) {
      if (isHumanPrompt(contents[i])) {
        if (i === 0) {
          activeTaskStartIdx = 0;
          break;
        }

        // If this prompt is an in-iteration continuation or artifact feedback, do NOT treat it as a new task boundary!
        if (isContinuationPrompt(contents[i])) {
          continue;
        }

        const prevTurn = contents[i - 1];
        const prevParts = Array.isArray(prevTurn?.parts) ? prevTurn.parts : (Array.isArray(prevTurn?.content) ? prevTurn.content : []);
        const prevIsAskQuestion = prevParts.some(
          (p) => p?.functionCall?.name === "ask_question" || p?.functionResponse?.name === "ask_question"
        );
        if (prevIsAskQuestion) {
          continue;
        }

        activeTaskStartIdx = i;
        break;
      }
    }
    let lastHumanPromptIdx = activeTaskStartIdx;

    // Safety Invariant: Guarantee cutoff boundary NEVER splits a functionCall -> functionResponse pair
    if (lastHumanPromptIdx > 0 && lastHumanPromptIdx < contents.length) {
      const boundaryTurn = contents[lastHumanPromptIdx];
      const bParts = Array.isArray(boundaryTurn?.parts) ? boundaryTurn.parts : (Array.isArray(boundaryTurn?.content) ? boundaryTurn.content : []);
      const hasFr = bParts.some((p) => p && p.functionResponse);

      if (hasFr) {
        // Find preceding model turn with functionCall to include it as an atomic unit
        for (let j = lastHumanPromptIdx - 1; j >= 0; j--) {
          const prevTurn = contents[j];
          const pParts = Array.isArray(prevTurn?.parts) ? prevTurn.parts : (Array.isArray(prevTurn?.content) ? prevTurn.content : []);
          if (prevTurn?.role === "model" && pParts.some((p) => p && p.functionCall)) {
            lastHumanPromptIdx = j;
            break;
          }
        }
      }
    }

    let keptCompleted = [];

    // 1. Completed iterations prior to lastHumanPromptIdx:
    // Drop intermediate tool scratchpad (functionCall & functionResponse), keep dialogue (user prompt & model final reports)
    if (lastHumanPromptIdx > 0) {
      const completedTurns = contents.slice(0, lastHumanPromptIdx);

      for (let i = 0; i < completedTurns.length; i++) {
        const turn = completedTurns[i];
        if (!turn) continue;

        if (turn.role === "user") {
          const parts = Array.isArray(turn.parts) ? turn.parts : (Array.isArray(turn.content) ? turn.content : []);
          const isPrompt = isHumanPrompt(turn);

          if (!isPrompt) {
            // Completed iteration tool response: keep ONLY critical tools (part-level precision)
            const criticalParts = parts.filter((p) => p && p.functionResponse && isProtectedCriticalAction(p.functionResponse.name));
            if (criticalParts.length === 0) {
              savedChars += JSON.stringify(turn).length;
              continue;
            }
            // Drop routine tool outputs (read_file, run_command, etc.) from this turn
            const droppedParts = parts.filter((p) => p && p.functionResponse && !isProtectedCriticalAction(p.functionResponse.name));
            if (droppedParts.length > 0) {
              savedChars += JSON.stringify(droppedParts).length;
            }
            const clone = { ...turn };
            const preservedParts = parts.filter((p) => !p || !p.functionResponse || isProtectedCriticalAction(p.functionResponse.name));
            if (Array.isArray(clone.parts)) clone.parts = preservedParts;
            else clone.content = preservedParts;
            keptCompleted.push(clone);
            continue;
          }
          // Human prompt: KEEP, collapse repetitive loops
          const clone = { ...turn };
          const cloneParts = Array.isArray(clone.parts) ? clone.parts : clone.content;
          if (Array.isArray(cloneParts)) {
            const optParts = cloneParts.map((part) => {
              
              const mediaRes = this.compactMediaPart(part, sessionId);
              if (mediaRes) {
                compactedCount++;
                savedChars += mediaRes.savedChars;
                return mediaRes.compactedPart;
              }
if (part && typeof part.text === "string") {
                const beforeLen = part.text.length;
                let cleaned = this.stripConversationTranscript(part.text);
                cleaned = this.collapseRepetitiveLoops(cleaned);
                savedChars += Math.max(0, beforeLen - cleaned.length);
                return { ...part, text: cleaned };
              }
              return part;
            });
            if (Array.isArray(clone.parts)) clone.parts = optParts;
            else clone.content = optParts;
          }
          keptCompleted.push(clone);
        } else if (turn.role === "model" || turn.role === "assistant") {
          let parts = Array.isArray(turn.parts) ? turn.parts : turn.content;
          const fcParts = Array.isArray(parts) ? parts.filter((p) => p && p.functionCall) : [];
          if (fcParts.length > 0) {
            const criticalFc = fcParts.filter((p) => isProtectedCriticalAction(p.functionCall.name, p.functionCall.args));
            if (criticalFc.length === 0) {
              // Routine tool calls in finished task: PRUNE completely!
              savedChars += JSON.stringify(turn).length;
              continue;
            }
            // Retain ONLY critical tool calls, drop routine calls from the turn
            const droppedFc = fcParts.filter((p) => !isProtectedCriticalAction(p.functionCall.name, p.functionCall.args));
            if (droppedFc.length > 0) {
              savedChars += JSON.stringify(droppedFc).length;
            }
            parts = parts.filter((p) => !p || !p.functionCall || isProtectedCriticalAction(p.functionCall.name, p.functionCall.args));
          }

          // Media compaction for completed iterations
          if (Array.isArray(parts)) {
            parts = parts.map((part) => {
              const mediaRes = this.compactMediaPart(part, sessionId);
              if (mediaRes) {
                compactedCount++;
                savedChars += mediaRes.savedChars;
                return mediaRes.compactedPart;
              }
              return part;
            });
          }

          // Model final text report / answer: KEEP!
          if (Array.isArray(parts)) {
            const optParts = parts
              .map((part) => {
                if (!part) return null;
                if (part.thought === true || part.type === "thinking" || part.type === "thought" || part.role === "reasoning") {
                  savedChars += JSON.stringify(part).length;
                  return null;
                }
                if (typeof part.text === "string") {
                  let text = part.text;
                  if (text.includes("<think>") || text.includes("<thinking>") || text.includes("<thought>")) {
                    const cleaned = text.replace(/<(?:think|thinking|thought)>[\s\S]*?<\/(?:think|thinking|thought)>/gi, "").trim();
                    savedChars += Math.max(0, text.length - cleaned.length);
                    text = cleaned;
                  }
                  if (!text) return null;
                  const beforeLen = text.length;
                  let collapsed = this.collapseRepetitiveLoops(text);
                  savedChars += Math.max(0, beforeLen - collapsed.length);
                  return { ...part, text: collapsed };
                }
                return part;
              })
              .filter(Boolean);

            if (optParts.length > 0) {
              const clone = { ...turn };
              if (Array.isArray(clone.parts)) clone.parts = optParts;
              else clone.content = optParts;
              keptCompleted.push(clone);
            } else {
              savedChars += JSON.stringify(turn).length;
            }
          }
        }
      }

      // Схлопывание промежуточных технических подтверждений продолжения в завершенных итерациях
      if (keptCompleted.length > 2) {
        const beforeLen = JSON.stringify(keptCompleted).length;
        const collapsedCompleted = [];
        let i = 0;
        let totalCollapsedContSteps = 0;
        while (i < keptCompleted.length) {
          const turn = keptCompleted[i];
          if (turn.role === "user" && isContinuationPrompt(turn) && i > 0) {
            let contCount = 0;
            let lastModelTurn = null;

            while (i < keptCompleted.length) {
              const uTurn = keptCompleted[i];
              if (uTurn && uTurn.role === "user" && isContinuationPrompt(uTurn)) {
                contCount++;
                totalCollapsedContSteps++;
                const mTurn = i + 1 < keptCompleted.length && (keptCompleted[i + 1].role === "model" || keptCompleted[i + 1].role === "assistant")
                  ? keptCompleted[i + 1]
                  : null;
                if (mTurn) {
                  lastModelTurn = mTurn;
                  i += 2;
                } else {
                  i += 1;
                }
              } else {
                break;
              }
            }

            if (contCount > 0) {
              collapsedCompleted.push({
                role: "user",
                parts: [{ text: `[Completed milestone: ${contCount} intermediate continuation step${contCount > 1 ? "s" : ""} resolved]` }],
              });
              if (lastModelTurn) {
                collapsedCompleted.push(lastModelTurn);
              }
            }
            continue;
          }

          collapsedCompleted.push(turn);
          i++;
        }
        keptCompleted = collapsedCompleted;
        const afterLen = JSON.stringify(collapsedCompleted).length;
        if (beforeLen > afterLen) {
          savedChars += (beforeLen - afterLen);
          compactedCount += totalCollapsedContSteps;
        }
      }

      // Ensure strict Gemini multi-turn alternation (user -> model -> user -> model)
      if (keptCompleted.length > 1) {
        const alternated = [];
        for (const t of keptCompleted) {
          if (alternated.length === 0) {
            alternated.push(t);
          } else {
            const prev = alternated[alternated.length - 1];
            if (prev.role === t.role) {
              alternated[alternated.length - 1] = mergeTurns(prev, t);
            } else {
              alternated.push(t);
            }
          }
        }
        keptCompleted = alternated;
      }
    }

    // 2. Active iteration turns (from lastHumanPromptIdx onwards, or all turns if no past iterations)
    const activeRawTurnsRaw = lastHumanPromptIdx > 0 ? contents.slice(lastHumanPromptIdx) : contents;

    // ПРЯМАЯ АРХИВАЦИЯ В MEGA-SHELVES БЕЗ ПРОМЕЖУТОЧНЫХ БУФЕРОВ (Strict Append-Only KV-Cache Preservation):
    // Любые ретроактивные правки в середине истории (supersedeStaleFileReads, collapseTaskPolling, плавающие кластеры)
    // запрещены, так как изменение любого символа слева инвалидирует весь KV-кэш Google направо от него!
    // Каждое действие за пределами живого окна (delta >= 2) немедленно и окончательно уходит в Mega-Shelf.
    const dissectRes = this.dissectActionParts(activeRawTurnsRaw, sessionId);
    if (dissectRes.savedChars > 0) {
      savedChars += dissectRes.savedChars;
      compactedCount += dissectRes.count;
    }
    // Физическая хронология добавления элементов в контекст
    annotatePhysicalChronology(activeRawTurnsRaw);
    let activeRawTurns = activeRawTurnsRaw;
    const activeTotalTurns = activeRawTurns.length;

    // Boundary check: if keptCompleted ends with "user" and activeRawTurns starts with "user", merge them
    if (keptCompleted.length > 0 && activeRawTurns.length > 0) {
      const lastKept = keptCompleted[keptCompleted.length - 1];
      if (lastKept.role === activeRawTurns[0].role) {
        keptCompleted.pop();
        activeRawTurns[0] = mergeTurns(lastKept, activeRawTurns[0]);
      }
    }

    // Process active iteration with Action-Level (Part-Level) Breakwater.
    // Rather than skipping entire multi-tool turns with a coarse 'isRecent' turn check,
    // every turn is processed through part-level action granularity:
    // exactly the latest windowTurns turns remain raw, while older turns are compacted.
    const recentWindow = typeof this.windowTurns === "number" ? this.windowTurns : 25;
    const activeRawTurnIndices = [];
    for (let i = Math.max(0, activeRawTurns.length - recentWindow); i < activeRawTurns.length; i++) {
      activeRawTurnIndices.push(i);
    }

    // N+1 CoT Rule:
    // Scan activeRawTurns from the end to find the latest turn containing a reasoning/thought block.
    // The latest CoT block is ALWAYS preserved fresh and intact.
    // Older CoT blocks are pruned only once a newer CoT block has been generated by the model.
    let latestReasoningTurnIndex = -1;
    for (let i = activeRawTurns.length - 1; i >= 0; i--) {
      const t = activeRawTurns[i];
      if (!t) continue;
      const tParts = Array.isArray(t.parts) ? t.parts : (Array.isArray(t.content) ? t.content : []);
      const hasThought = tParts.some((p) =>
        p && (
          p.thought === true ||
          p.type === "thinking" ||
          p.type === "thought" ||
          p.role === "reasoning" ||
          (typeof p.text === "string" && (p.text.includes("<think>") || p.text.includes("<thinking>") || p.text.includes("<thought>")))
        )
      );
      if (hasThought) {
        latestReasoningTurnIndex = i;
        break;
      }
    }

    const activeProcessedTurns = activeRawTurns.map((turn, index) => {
      const isInitial = index === 0;
      if (isInitial) {
        // Очищаем исключительно раздутый conversation_transcript из нулевого хода, сохраняя правила и промпт
        const clone = { ...turn };
        const parts = Array.isArray(clone.parts) ? clone.parts : clone.content;
        if (Array.isArray(parts)) {
          let modified = false;
          const optParts = parts.map((part) => {
            if (!part) return part;
            if (activeTotalTurns > 1) {
              const mediaRes = this.compactMediaPart(part, sessionId);
              if (mediaRes) {
                compactedCount++;
                savedChars += mediaRes.savedChars;
                modified = true;
                return mediaRes.compactedPart;
              }
            }
            if (part && typeof part.text === "string" && part.text.includes("<conversation_transcript>")) {
              const beforeLen = part.text.length;
              const stripped = part.text.replace(/<conversation_transcript>[\s\S]*?<\/conversation_transcript>/gi, "").trim();
              if (stripped.length !== beforeLen) {
                savedChars += beforeLen - stripped.length;
                modified = true;
                return { ...part, text: stripped };
              }
            }
            return part;
          });
          if (modified) {
            if (Array.isArray(clone.parts)) clone.parts = optParts;
            else clone.content = optParts;
            return clone;
          }
        }
        return turn;
      }

      const clone = { ...turn };
      const parts = Array.isArray(clone.parts) ? clone.parts : (Array.isArray(clone.content) ? clone.content : null);
      if (!parts) return turn;

      const optParts = parts
        .map((part) => {
          if (!part) return part;

          // Физическая дельта поступления блока в контекст (вычислена physical-chronology)
          const pDelta = typeof part.__physicalDelta === "number" ? part.__physicalDelta : ((activeRawTurns.length - 1) - index);

          // 1. CoT / Reasoning блоки:
          // Внутри активной незавершённой итерации CoT НЕ вырезается, чтобы сохранять 100% append-only KV-кэш.
          // Весь CoT завершённых итераций вырезается при закрытии итерации (выше в блоке completedTurns).
          const isReasoningPart = Boolean(
            part.thought === true ||
            part.type === "thinking" ||
            part.type === "thought" ||
            part.role === "reasoning"
          );

          if (isReasoningPart) {
            return part;
          }

          // 2. Text blocks: внутри активной итерации не мутируем <think>/<thought> ради KV-кэша
          if (typeof part.text === "string") {
            let text = part.text;
            if (!text) return null;

            // Для обычных текстовых ответов модели пользователю без вызовов инструментов
            const turnDelta = (activeRawTurns.length - 1) - index;
            if (turnDelta >= 4 && (turn.role === "model" || turn.role === "assistant")) {
              // Dialogue text responses preserved intact without truncation
            }

            const beforeLen = text.length;
            const collapsed = this.collapseRepetitiveLoops(text);
            savedChars += Math.max(0, beforeLen - collapsed.length);
            return { ...part, text: collapsed };
          }

          // 3. Media parts (inlineData, inline_data, fileData, media, raw base64 data)
          const mediaRes = this.compactMediaPart(part, sessionId);
          if (mediaRes) {
            const isHist = pDelta >= 1;
            const hasFr = Array.isArray(parts) && parts.some((p) => p && p.functionResponse);
            if (isHist || hasFr) {
              compactedCount++;
              savedChars += mediaRes.savedChars;
              return mediaRes.compactedPart;
            }
            return part;
          }

          // Gemini native functionResponse (Zero-Defense Action Dissection handles raw preservation for delta < 2)
          if (part.functionResponse) {
            const isRecentTurn = activeRawTurnIndices.includes(index);
            const res = this.compactFunctionResponsePart(part, sessionId, isRecentTurn);
            if (res.compactedCount > 0) {
              compactedCount += res.compactedCount;
              savedChars += res.savedChars;
              return res.part;
            }
            return part;
          }

          // Historical functionCall arguments in active iteration older than 2 turns
          // thoughtSignature is strictly preserved on part!
          if (part.functionCall) {
            const fc = part.functionCall;
            if (fc.args && typeof fc.args === "object") {
              const toolName = fc.name || "tool";
              let argsModified = false;
              const newArgs = { ...fc.args };

              if (fc.name === "run_command" && typeof newArgs.CommandLine === "string") {
                const origCmd = newArgs.CommandLine;
                const cleanedCmd = origCmd
                  .replace(/\s*;\s*Write-Output\s+["']__CMD_DONE__:\$LASTEXITCODE["']\s*$/i, "")
                  .replace(/\s*;\s*echo\s+["']__CMD_DONE__:\$\?["']\s*$/i, "")
                  .trim();
                if (cleanedCmd.length > 0 && cleanedCmd !== origCmd) {
                  savedChars += origCmd.length - cleanedCmd.length;
                  newArgs.CommandLine = cleanedCmd;
                  argsModified = true;
                }
              }

              for (const [k, val] of Object.entries(newArgs)) {
                const isRecentTurn = activeRawTurnIndices.includes(index);
                if (!isRecentTurn && !part.__isLiveAction && isPayloadArgument(k, val)) {
                  const beforeLen = typeof val === "string" ? val.length : JSON.stringify(val).length;
                  const compacted = this.compactToolArgument(toolName, k, val, sessionId);
                  if (compacted !== val) {
                    compactedCount++;
                    const afterLen = typeof compacted === "string" ? compacted.length : JSON.stringify(compacted).length;
                    savedChars += Math.max(0, beforeLen - afterLen);
                    newArgs[k] = compacted;
                    argsModified = true;
                  }
                }
              }

              if (argsModified) {
                return {
                  ...part,
                  functionCall: {
                    ...fc,
                    args: newArgs,
                  },
                };
              }
            }
          }

          return part;
        })
        .filter(Boolean);

      if (optParts.length === 0) {
        optParts.push({ text: "..." });
      }
      if (Array.isArray(clone.parts)) clone.parts = optParts;
      else clone.content = optParts;
      return clone;
    });

    let optimized = [...keptCompleted, ...activeProcessedTurns];

    // Guarantee that multiturn conversation starts with 'user'
    if (optimized.length > 0 && optimized[0].role !== "user") {
      optimized.unshift({ role: "user", parts: [{ text: "..." }] });
    }

    // Safety Invariant: Guarantee no orphaned functionResponse stands without a preceding model functionCall
    const sanitizedOptimized = [];
    const pendingCalls = new Set();
    for (let i = 0; i < optimized.length; i++) {
      const turn = optimized[i];
      if (!turn) continue;
      const parts = Array.isArray(turn.parts) ? turn.parts : (Array.isArray(turn.content) ? turn.content : []);

      if (turn.role === "model") {
        pendingCalls.clear();
        for (const p of parts) {
          if (p && p.functionCall && p.functionCall.name) {
            pendingCalls.add(p.functionCall.name);
          }
        }
        sanitizedOptimized.push(turn);
      } else if (turn.role === "user") {
        const safeParts = parts.map((p) => {
          if (p && p.functionResponse) {
            const frName = p.functionResponse.name || "tool";
            if (!pendingCalls.has(frName)) {
              // Convert orphaned functionResponse to safe descriptive text
              const respObj = p.functionResponse.response;
              const respVal = respObj
                ? (respObj.output || respObj.content || respObj.result || JSON.stringify(respObj))
                : "";
              return { text: `[Tool Result (${frName})]: ${typeof respVal === "string" ? respVal : JSON.stringify(respVal)}` };
            }
          }
          return p;
        });
        pendingCalls.clear();
        sanitizedOptimized.push({ ...turn, parts: safeParts });
      } else {
        sanitizedOptimized.push(turn);
      }
    }
    optimized = sanitizedOptimized;

    // Prune unreferenced capsules from SQLite and disk
    this.pruneOrphanedCapsules(optimized, sessionId);

    // Repetitive Tool Call Circuit Breaker
    const loopInfo = this.detectRepetitiveToolLoop(activeRawTurnsRaw);
    if (loopInfo) {
      this.applyCircuitBreaker(optimized, loopInfo);
    }

    stripInternalFields(optimized);

    return { contents: optimized, savedChars, compactedCount };
  }

  /**
   * Folds completed deep historical action turns into structured JIGIT Mega-Shelf Epoch summaries.
   * This drops obsolete functionCall, thoughtSignature, and functionResponse objects from deep history,
   * while keeping recent actions 100% live/RAW and strictly preserving alternating roles (user <-> model).
   */
  foldHistoricalEpochs(contents, sessionId) {
    if (!Array.isArray(contents) || contents.length < 16) return contents;
    if (contents[0] && contents[0].role !== "user") return contents;

    const LIVE_HORIZON = Math.max(8, this.windowTurns || 25);
    const minFoldableCount = 4;
    let rawCutoff = contents.length - LIVE_HORIZON;
    if (rawCutoff <= 1 + minFoldableCount) return contents;

    const hasFunctionResponse = (turn) => {
      const parts = Array.isArray(turn?.parts) ? turn.parts : (Array.isArray(turn?.content) ? turn.content : []);
      return parts.some((p) => p && p.functionResponse);
    };
    const hasFunctionCall = (turn) => {
      const parts = Array.isArray(turn?.parts) ? turn.parts : (Array.isArray(turn?.content) ? turn.content : []);
      return parts.some((p) => p && p.functionCall);
    };

    let cutoff = rawCutoff;
    // Boundary check: ensure cutoff NEVER breaks a functionCall -> functionResponse pair
    // and lands cleanly between completed actions or at conversational boundaries.
    const isCleanBoundary = (idx) => {
      if (idx <= 2 || idx >= contents.length) return false;
      const turn = contents[idx];
      if (!turn) return false;
      if (turn.role === "model") {
        const prev = contents[idx - 1];
        return prev && prev.role === "user";
      }
      if (turn.role === "user") {
        return !hasFunctionResponse(turn);
      }
      return false;
    };

    while (cutoff < contents.length - 2 && !isCleanBoundary(cutoff)) {
      cutoff++;
    }
    if (!isCleanBoundary(cutoff)) {
      cutoff = rawCutoff;
      while (cutoff > 2 && !isCleanBoundary(cutoff)) {
        cutoff--;
      }
    }
    if (cutoff <= 2 || (cutoff - 1) < minFoldableCount || !isCleanBoundary(cutoff)) {
      return contents;
    }

    const deepTurns = contents.slice(1, cutoff);

    const shelfStats = {
      investigation: { count: 0, tools: new Set(), samples: [] },
      modification: { count: 0, tools: new Set(), samples: [] },
      system: { count: 0, tools: new Set(), samples: [] },
      communication: { count: 0, tools: new Set(), samples: [] }
    };

    let totalDeepActions = 0;
    for (const turn of deepTurns) {
      if (!Array.isArray(turn.parts)) continue;
      for (const p of turn.parts) {
        if (p.functionCall) {
          totalDeepActions++;
          const name = p.functionCall.name || "unknown";
          const shelf = resolveShelfKey("", name) || "system";
          const st = shelfStats[shelf] || shelfStats.system;
          st.count++;
          st.tools.add(name);
          const args = p.functionCall.args || {};
          let target = args.Path || args.CommandLine || args.query || args.question || "";
          if (typeof target === "string" && target.length > 0) {
            const shortTarget = target.split(/[\/\\]/).pop().slice(0, 30);
            if (st.samples.length < 3 && !st.samples.includes(shortTarget)) {
              st.samples.push(shortTarget);
            }
          }
        }
      }
    }

    if (totalDeepActions === 0) return contents;

    const shelfLines = [];
    for (const [shelfKey, st] of Object.entries(shelfStats)) {
      if (st.count > 0) {
        const toolsList = Array.from(st.tools).join(", ");
        const samplesStr = st.samples.length > 0 ? ` (${st.samples.join(", ")})` : "";
        shelfLines.push(`• ${shelfKey}: ${st.count} actions [${toolsList}]${samplesStr}`);
      }
    }

    const epochSummaryText = [
      `[Historical Execution Epoch (${totalDeepActions} older tool actions condensed to fit prefix budget)]`,
      ...shelfLines,
    ].join("\n");

    const epochTurn = {
      role: "model",
      parts: [{ text: epochSummaryText }]
    };

    if (contents[cutoff]?.role === "model") {
      const userBridgeTurn = {
        role: "user",
        parts: [{ text: "[Historical execution epoch condensed. Resuming active session.]" }]
      };
      contents.splice(1, deepTurns.length, epochTurn, userBridgeTurn);
    } else {
      contents.splice(1, deepTurns.length, epochTurn);
    }

    // Invariant: guarantee no orphaned functionResponse stands directly after epochTurn
    if (contents.length > 2 && hasFunctionResponse(contents[2])) {
      const parts = Array.isArray(contents[2].parts) ? contents[2].parts : (Array.isArray(contents[2].content) ? contents[2].content : []);
      contents[2].parts = parts.map((p) => {
        if (p && p.functionResponse) {
          const frName = p.functionResponse.name || "tool";
          const respVal = p.functionResponse.response
            ? (p.functionResponse.response.output || p.functionResponse.response.content || p.functionResponse.response.result || JSON.stringify(p.functionResponse.response))
            : "";
          return { text: `[Historical Tool Output (${frName})]: ${typeof respVal === "string" ? respVal : JSON.stringify(respVal)}` };
        }
        return p;
      });
    }

    return contents;
  }


  
  /**
   * Detects repeated identical tool calls or cyclical alternating 2-step loops (e.g. A-B-A-B-A-B).
   */
  detectRepetitiveToolLoop(turns) {
    if (!Array.isArray(turns) || turns.length < 3) return null;

    const toolCalls = [];
    for (let i = 0; i < turns.length; i++) {
      const turn = turns[i];
      if (turn?.role === "model" || turn?.role === "assistant") {
        const parts = Array.isArray(turn.parts) ? turn.parts : turn.content;
        if (!Array.isArray(parts)) continue;
        for (const p of parts) {
          if (p?.functionCall) {
            const fc = p.functionCall;
            const toolName = String(fc.name || "").toLowerCase();
            if (toolName.includes("manage_task") || toolName.includes("wait_task") || toolName.includes("poll_task")) {
              continue;
            }
            const args = fc.args || {};
            let key = "";
            if (toolName.includes("read")) {
              key = `read:${args.Path || ""}:${args.StartLine || ""}-${args.EndLine || ""}`;
            } else if (toolName.includes("command") || toolName.includes("bash") || toolName.includes("sh") || toolName.includes("exec")) {
              const cmd = String(args.CommandLine || args.command || "").trim()
                .replace(/;\s*Write-Output\s+__CMD_DONE__.*$/i, "")
                .replace(/;\s*echo\s+__CMD_DONE__.*$/i, "")
                .trim();
              key = `cmd:${cmd}`;
            } else {
              key = `${toolName}:${args.Path || JSON.stringify(args).slice(0, 80)}`;
            }
            toolCalls.push({ turnIndex: i, toolName, key });
          }
        }
      }
    }

    if (toolCalls.length < 3) return null;

    // Check 1 (Priority): Alternating 2-cycle repeated >= 3 times (e.g. A, B, A, B, A, B)
    if (toolCalls.length >= 6) {
      const recent = toolCalls.slice(-6);
      if (
        recent[0].key === recent[2].key &&
        recent[2].key === recent[4].key &&
        recent[1].key === recent[3].key &&
        recent[3].key === recent[5].key &&
        recent[0].key !== recent[1].key
      ) {
        return { type: "alternating_cycle", keys: [recent[0].key, recent[1].key], count: 3 };
      }
    }

    // Check 2: Same key repeated >= 3 times in active turns
    const counts = {};
    for (const tc of toolCalls) {
      counts[tc.key] = (counts[tc.key] || 0) + 1;
      if (counts[tc.key] >= 3) {
        return { type: "identical", key: tc.key, count: counts[tc.key] };
      }
    }

    return null;
  }

  /**
   * Injects an autonomous circuit breaker notice into the latest tool response to stop loops.
   */
  applyCircuitBreaker(turns, loopInfo) {
    if (!loopInfo || !Array.isArray(turns)) return false;
    const targetDesc = loopInfo.type === "alternating_cycle" ? loopInfo.keys.join(" <-> ") : loopInfo.key;
    const breakerNotice =
      `\n\n[CIRCUIT BREAKER ACTIVATED: Repetitive tool execution detected (${targetDesc} executed 3+ times).\n` +
      `The target file sections and command outputs have already been loaded into your active context.\n` +
      `STRICT INSTRUCTION: Cease repeating this tool call or re-reading this section. Immediately formulate your code modifications (edit_file / write_file) or state your next actionable plan now.]`;

    for (let i = turns.length - 1; i >= 0; i--) {
      const turn = turns[i];
      if (turn?.role === "user") {
        const parts = Array.isArray(turn.parts) ? turn.parts : turn.content;
        if (Array.isArray(parts)) {
          const frPart = parts.find((p) => p && p.functionResponse);
          if (frPart && frPart.functionResponse?.response) {
            const resp = frPart.functionResponse.response;
            if (typeof resp === "object") {
              if (typeof resp.output === "string" && !resp.output.includes("CIRCUIT BREAKER")) {
                resp.output += breakerNotice;
                return true;
              }
            } else if (typeof resp === "string" && !resp.includes("CIRCUIT BREAKER")) {
              frPart.functionResponse.response = resp + breakerNotice;
              return true;
            }
          }
        }
      }
    }
    return false;
  }

  /**
   * Нулевая защита: попарный поэлементный анализ действий (Part-Level Action Dissection).
   * Вычисляет возраст каждого физического действия инструмента внутри массивов parts.
   * - delta < 2: свежий результат последних 2 действий сохраняется в сыром виде.
   * - 2 <= delta < 5: буфер активной работы (Tier-1 капсулирование тяжелых выводов).
   * - delta >= 5: действия за монолитной стеной архивируются в Mega-Shelves, а их вывод
   *   схлопывается в ультра-короткую ссылку Mega-Shelf, освобождая 98% объема HistFR.
   */
  dissectActionParts(turns, sessionId = "antigravity-local") {
    if (!Array.isArray(turns) || turns.length === 0) return { turns, savedChars: 0, count: 0 };

    let savedChars = 0;
    let count = 0;

    // 1. Проход 1: Сбор всех физических действий инструментов (fr) со сквозной индексацией
    // Поддерживает как правильные пары model(fc) -> user(fr), так и одиночные/осиротевшие fr
    const actionPairs = [];
    let pendingFcList = [];
    let pendingModelTurn = null;

    for (let i = 0; i < turns.length; i++) {
      const turn = turns[i];
      if (!turn) continue;
      const isModel = turn.role === "model" || turn.role === "assistant";
      const parts = Array.isArray(turn.parts) ? turn.parts : (Array.isArray(turn.content) ? turn.content : []);

      const fcList = [];
      parts.forEach((p, idx) => {
        if (p && p.functionCall) fcList.push({ part: p, idx });
      });
      if (fcList.length > 0) {
        pendingModelTurn = turn;
        pendingFcList = fcList;
      }

      const frList = [];
      parts.forEach((p, idx) => {
        if (p && p.functionResponse) frList.push({ part: p, idx });
      });

      if (frList.length > 0) {
        for (let pIdx = 0; pIdx < frList.length; pIdx++) {
          const fc = pIdx < pendingFcList.length ? pendingFcList[pIdx].part : null;
          const fr = frList[pIdx].part;
          actionPairs.push({
            modelTurn: pendingModelTurn,
            userTurn: turn,
            turnIndex: i,
            fcPart: fc,
            frPart: fr,
            toolName: fc?.functionCall?.name || fr.functionResponse?.name || "tool",
            args: fc?.functionCall?.args || {},
          });
        }
        pendingFcList = [];
        pendingModelTurn = null;
      }
    }

    const totalActions = actionPairs.length;
    if (totalActions === 0) return { turns, savedChars: 0, count: 0 };

    // 2. Проход 2: Поэлементная классификация и отсечка по возрасту delta = (totalActions - 1) - seq
    // Свежие действия в пределах окна свежести удерживаются в RAW для чтения моделью без ограничений.
    const LIVE_BUFFER = typeof this.liveActionBuffer === "number" ? this.liveActionBuffer : 30;
    const WALL_BUFFER = typeof this.wallActionBuffer === "number" ? this.wallActionBuffer : 40;

    let estimatedHistFrBytes = 0;
    // Считаем размер ТОЛЬКО исторических ответов инструментов (за пределами живого окна)
    for (let i = 0; i < actionPairs.length - LIVE_BUFFER; i++) {
      const p = actionPairs[i];
      if (p.frPart?.functionResponse?.response) {
        estimatedHistFrBytes += Buffer.byteLength(JSON.stringify(p.frPart.functionResponse.response), "utf8");
      }
    }

    actionPairs.forEach((pair, seq) => {
      const delta = (totalActions - 1) - seq;
      const fr = pair.frPart.functionResponse;
      if (!fr || !fr.response || typeof fr.response !== "object") return;

      const toolName = pair.toolName;
      const args = pair.args;
      let outputText = typeof fr.response === "object" ? (fr.response.output || JSON.stringify(fr.response)) : String(fr.response);
      if (typeof outputText !== "string") outputText = String(outputText || "");

      const diag = classifyToolOutput(outputText, toolName);

      // Заморозка исторического префикса (Write-Once & Freeze for KV-Cache):
      // Если действие уже было сжато в капсулу или архивировано на полку на предыдущем шаге,
      // оно НИКОГДА повторно не мутирует, сохраняя префикс KV-кэша 100% идентичным.
      const setNonEnumerableFlag = (obj, key) => {
        if (!obj || typeof obj !== "object") return;
        try {
          Object.defineProperty(obj, key, { value: true, enumerable: false, configurable: true, writable: true });
        } catch {
          obj[key] = true;
        }
      };

      // Зона 1: Самые свежие действия/выводы (в пределах LIVE_BUFFER) — неприкосновенны (100% RAW)
      // На вывод нет никаких лимитов, аргументы и результаты полностью сохранены.
      if (delta < LIVE_BUFFER) {
        setNonEnumerableFlag(pair.frPart, "__isLiveAction");
        if (pair.fcPart) setNonEnumerableFlag(pair.fcPart, "__isLiveAction");
        return;
      }

      // Защита: критические инструменты не убираются в Mega-Shelf, но их тяжелые выводы капсулируются в Зоне 3
      const isCritical = isProtectedCriticalAction(toolName, args, outputText, diag);

      // Зона 2: Действия за монолитной стеной (delta >= WALL_BUFFER) — архивация в Mega-Shelf и ультра-сжатие
      if (delta >= WALL_BUFFER) {
        if (isCritical) {
          setNonEnumerableFlag(pair.frPart, "__isFrozen");
          if (pair.fcPart) setNonEnumerableFlag(pair.fcPart, "__isFrozen");
          return;
        }
        const isMicroMarker = typeof outputText === "string" && outputText.length <= 45 && outputText.startsWith("[Mega-Shelf:");
        if (isMicroMarker) {
          if (pair.fcPart && pair.fcPart.functionCall && pair.fcPart.functionCall.args) {
            const fcArgs = pair.fcPart.functionCall.args;
            for (const [k, val] of Object.entries(fcArgs)) {
              if (isPayloadArgument(k, val)) {
                fcArgs[k] = `[arg:${k}]`;
              }
            }
          }
          setNonEnumerableFlag(pair.frPart, "__isFrozen");
          if (pair.fcPart) setNonEnumerableFlag(pair.fcPart, "__isFrozen");
          if (pair.modelTurn) setNonEnumerableFlag(pair.modelTurn, "__isFrozen");
          return;
        }

        const legacyMatch = typeof outputText === "string" && outputText.match(/\[Archived in JIGIT Mega-Shelf:\s*([^,\s]+)[^\]]*?#(\d+)[^\]]*\]/i);
        if (legacyMatch) {
          const beforeLen = JSON.stringify(fr.response).length;
          const placeholderText = outputText.replace(legacyMatch[0], `[Mega-Shelf: ${legacyMatch[1]} #${legacyMatch[2]}]`);
          const origResp = (fr.response && typeof fr.response === "object") ? fr.response : {};
          let targetKey = "output";
          if ("content" in origResp) targetKey = "content";
          else if ("result" in origResp) targetKey = "result";
          else if ("output" in origResp) targetKey = "output";
          else if (Object.keys(origResp).length > 0) targetKey = Object.keys(origResp)[0];
          fr.response = { ...origResp, [targetKey]: placeholderText };
        if (fr.parts) delete fr.parts;
        if (fr.inlineData) delete fr.inlineData;
        if (pair.frPart && pair.frPart.parts) delete pair.frPart.parts;
          const afterLen = JSON.stringify(fr.response).length;
          if (beforeLen > afterLen) {
            const cut = beforeLen - afterLen;
            savedChars += cut;
            count++;
            estimatedHistFrBytes -= cut;
          }
          if (pair.fcPart && pair.fcPart.functionCall && pair.fcPart.functionCall.args) {
            const fcArgs = pair.fcPart.functionCall.args;
            for (const [k, val] of Object.entries(fcArgs)) {
              if (isPayloadArgument(k, val)) {
                fcArgs[k] = `[arg:${k}]`;
              }
            }
          }
          setNonEnumerableFlag(pair.frPart, "__isFrozen");
          if (pair.fcPart) setNonEnumerableFlag(pair.fcPart, "__isFrozen");
          return;
        }

        const actionClass = classifyActionClass(toolName, args, outputText, diag);
        const shelfKey = resolveShelfKey(actionClass, toolName);

        // Индексируем в Mega-Shelf
        let target = "";
        if (typeof args.Path === "string") target = args.Path.split(/[\\/]/).pop();
        else if (typeof args.CommandLine === "string") target = args.CommandLine.split(/\s+/).slice(0, 4).join(" ");
        else if (typeof args.TaskId === "string") target = `Task ${args.TaskId}`;
        else if (typeof args.toolSummary === "string") target = args.toolSummary;

        const actionItem = {
          stepIndex: seq + 1,
          toolName,
          target,
          args,
          output: outputText,
          status: diag.category || (diag.isError ? "error" : "completed"),
          categories: diag.categories || [],
          isError: Boolean(diag.isError),
          timestamp: Date.now(),
          actionClass,
        };

        this.upsertShelfAction(shelfKey, actionItem, sessionId);

        const beforeLen = JSON.stringify(fr.response).length;
        const placeholderText = `[Mega-Shelf: ${shelfKey} #${seq + 1}]`;

        // Заменяем вывод на легковесный маркер полки
        const origResp = (fr.response && typeof fr.response === "object") ? fr.response : {};
        let targetKey = "output";
        if ("content" in origResp) targetKey = "content";
        else if ("result" in origResp) targetKey = "result";
        else if ("output" in origResp) targetKey = "output";
        else if (Object.keys(origResp).length > 0) targetKey = Object.keys(origResp)[0];
        fr.response = { ...origResp, [targetKey]: placeholderText };
        if (fr.parts) delete fr.parts;
        if (fr.inlineData) delete fr.inlineData;
        if (pair.frPart && pair.frPart.parts) delete pair.frPart.parts;
        const afterLen = JSON.stringify(fr.response).length;
        if (beforeLen > afterLen) {
          const cut = beforeLen - afterLen;
          savedChars += cut;
          estimatedHistFrBytes -= cut;
          count++;
        }

        if (pair.userTurn && Array.isArray(pair.userTurn.parts)) {
          pair.userTurn.parts = pair.userTurn.parts.filter((p) => {
            if (!p || p === pair.frPart) return true;
            return !(p.inlineData || p.inline_data || p.data || p.media || p.fileData);
          });
        }

        // Также компактизируем тяжелые аргументы fcPart для действий за стеной
        if (pair.fcPart && pair.fcPart.functionCall && pair.fcPart.functionCall.args) {
          const fcArgs = pair.fcPart.functionCall.args;
          for (const [k, val] of Object.entries(fcArgs)) {
            if (isPayloadArgument(k, val)) {
              fcArgs[k] = `[arg:${k}]`;
            }
          }
        }
        setNonEnumerableFlag(pair.frPart, "__isFrozen");
        if (pair.fcPart) setNonEnumerableFlag(pair.fcPart, "__isFrozen");
        if (pair.modelTurn) setNonEnumerableFlag(pair.modelTurn, "__isFrozen");
        return;
      }

      // Зона 3: Буфер активной работы (2 <= delta < 5) — капсулирование тяжелых выводов Tier-1
      // Критические инструменты взаимодействия (isCritical) НЕ капсулируются, чтобы не блокировать взаимодействие
      if (!isCritical && outputText.length > this.maxToolChars) {
        const isRestored = toolName.toLowerCase().includes("restore_capsule") || (outputText.length < 500 && outputText.includes("=== Restored Capsule:"));
        const isAlreadyCompacted = this.isCapsulePlaceholder(outputText);
        if (!isRestored && !isAlreadyCompacted) {
          if (diag.isUnfinished && delta < LIVE_BUFFER) return;
          const beforeLen = JSON.stringify(fr.response).length;
          const compacted = this.compactToolOutput(toolName, outputText, sessionId);
          if (compacted !== outputText) {
            if (typeof fr.response === "string") {
              fr.response = compacted;
            } else if (typeof fr.response === "object" && fr.response !== null) {
              if (Array.isArray(fr.response.content)) {
                fr.response.content = fr.response.content.map((item) =>
                  typeof item === "object" && item !== null && typeof item.text === "string"
                    ? { ...item, text: compacted }
                    : item
                );
              } else if (typeof fr.response.result === "string") {
                fr.response = { ...fr.response, result: compacted };
              } else {
                fr.response = { ...fr.response, output: compacted };
              }
            } else {
              fr.response = { output: compacted };
            }
            if (fr.parts) delete fr.parts;
            if (fr.inlineData) delete fr.inlineData;
            if (pair.frPart && pair.frPart.parts) delete pair.frPart.parts;
            const afterLen = JSON.stringify(fr.response).length;
            if (beforeLen > afterLen) {
              savedChars += (beforeLen - afterLen);
              count++;
            }
          }
        }
      }
    });

    return { turns, savedChars, count };
  }

  /**
   * Динамический регулятор кэшируемого префикса (140 KiB Cache Prefix Dynamic Damper).
   * Автоматически балансирует размер HistFR для удержания КЭШИРУЕМОГО ПРЕФИКСА в районе 140 KiB (~33k токенов),
   * гарантируя попадание в Prompt Caching Google, в то время как свежие активные действия
   * ложатся строго поверх 140 KiB и не режутся.
   * Строго гарантирует пол не менее 12-15 KiB для HistFR.
   */
  balanceHistFRDynamicBudget(payload, contents, sessionId = "antigravity-local") {
    if (!payload || !Array.isArray(contents) || contents.length < 3) return { savedChars: 0 };

    const currentTotalBytes = Buffer.byteLength(JSON.stringify(payload), "utf8");

    // Protect the fresh window (default 25 turns) so Prompt Caching and active context are never mutated below the ceiling.
    const protectedWindow = Math.max(2, this.windowTurns || 25);
    const recentCutoff = Math.max(1, contents.length - protectedWindow);
    if (recentCutoff <= 1) {
      return { savedChars: 0 };
    }
    const recentTurns = contents.slice(recentCutoff);
    const recentTurnsBytes = Buffer.byteLength(JSON.stringify(recentTurns), "utf8");
    const prefixBytes = Math.max(0, currentTotalBytes - recentTurnsBytes);

    const targetPrefix = this.targetPrefixBytes || (512 * 1024);
    if (prefixBytes <= targetPrefix) {
      return { savedChars: 0 };
    }

    const excessBytes = prefixBytes - targetPrefix;

    // 1. Считаем текущий объем HistFR в исторических ходах
    let currentHistFrBytes = 0;
    const frActions = [];

    // Сканируем исторические ходы за исключением живых действий (до 3 действий волнореза) и нулевого хода
    for (let i = 1; i < recentCutoff; i++) {
      const turn = contents[i];
      if (turn && typeof turn === "object") {
        const parts = Array.isArray(turn.parts) ? turn.parts : (Array.isArray(turn.content) ? turn.content : []);
        for (let pIdx = 0; pIdx < parts.length; pIdx++) {
          const p = parts[pIdx];
          if (p && p.functionResponse) {
            const fr = p.functionResponse;
            const toolName = fr.name || "tool";

            // Исключение для isProtectedCriticalAction:
            // Инструменты взаимодействия (ask_question, диалоги, память) священны и неприкосновенны!
            // Они не подлежат срезке эластичным балансировщиком и не входят в availableFrCut,
            // чтобы ни в коем случае не блокировать взаимодействие с пользователем.
            if (isProtectedCriticalAction(toolName)) {
              continue;
            }

            const respBytes = Buffer.byteLength(JSON.stringify(fr.response || ""), "utf8");
            currentHistFrBytes += respBytes;
            frActions.push({ turn, part: p, fr, toolName, respBytes, turnIndex: i, partIndex: pIdx });
          }
        }
      }
    }

    // 2. Доступный бюджет срезки HistFR с сохранением гарантированного пола minHistFrBytes (12-15 KB)
    const availableFrCut = Math.max(0, currentHistFrBytes - this.minHistFrBytes);
    const targetCutBytes = Math.min(excessBytes, availableFrCut);
    let totalCutBytes = 0;

    if (availableFrCut > 0 && frActions.length > 0) {

    // Проход 1: Срезка вербозных инструкций call_mcp_tool в маркерах полок за стеной
    for (const item of frActions) {
      if (totalCutBytes >= targetCutBytes) break;
      const fr = item.fr;
      let outputText = typeof fr.response === "object" ? (fr.response.output || JSON.stringify(fr.response)) : String(fr.response || "");
      if (typeof outputText === "string" && outputText.length < 500 && outputText.includes("[Archived in JIGIT Mega-Shelf:") && outputText.includes("| Use call_mcp_tool")) {
        const concise = outputText.replace(/\s*\|\s*Use call_mcp_tool[\s\S]*?\)\s*\]/gi, "]");
        if (concise !== outputText) {
          const diff = Buffer.byteLength(outputText, "utf8") - Buffer.byteLength(concise, "utf8");
          if (currentHistFrBytes - totalCutBytes - diff < this.minHistFrBytes) {
            break;
          }
          if (diff > 0) {
            const origResp = (fr.response && typeof fr.response === "object") ? fr.response : {};
            let targetKey = "output";
            if ("content" in origResp) targetKey = "content";
            else if ("result" in origResp) targetKey = "result";
            else if ("output" in origResp) targetKey = "output";
            else if (Object.keys(origResp).length > 0) targetKey = Object.keys(origResp)[0];
            fr.response = { ...origResp, [targetKey]: concise };
            totalCutBytes += diff;
          }
        }
      }
    }

    // Проход 2: Если префикс все еще превышает лимит, глубокие исторические маркеры за стеной
    // сжимаются в сверхплотный формат [Mega-Shelf: <shelf> #<id>]
    if (totalCutBytes < targetCutBytes) {
      for (const item of frActions) {
        if (totalCutBytes >= targetCutBytes) break;
        const fr = item.fr;
        let outputText = typeof fr.response === "object" ? (fr.response.output || JSON.stringify(fr.response)) : String(fr.response || "");
        if (typeof outputText === "string" && outputText.length < 500 && outputText.includes("[Archived in JIGIT Mega-Shelf:")) {
          const match = outputText.match(/\[Archived in JIGIT Mega-Shelf:\s*([^;(\s]+)(?:\s*\(action\s*#(\d+)\))?/i);
          if (match) {
            const shelf = match[1] || "shelf";
            const actNum = match[2] || "";
            const denseMarker = actNum ? `[Mega-Shelf: ${shelf} #${actNum}]` : `[Mega-Shelf: ${shelf}]`;
            const diff = Buffer.byteLength(outputText, "utf8") - Buffer.byteLength(denseMarker, "utf8");
            if (currentHistFrBytes - totalCutBytes - diff < this.minHistFrBytes) {
              break;
            }
            if (diff > 0) {
              const origResp = (fr.response && typeof fr.response === "object") ? fr.response : {};
              let targetKey = "output";
              if ("content" in origResp) targetKey = "content";
              else if ("result" in origResp) targetKey = "result";
              else if ("output" in origResp) targetKey = "output";
              else if (Object.keys(origResp).length > 0) targetKey = Object.keys(origResp)[0];
              fr.response = { ...origResp, [targetKey]: denseMarker };
              if (fr.parts) delete fr.parts;
              if (fr.inlineData) delete fr.inlineData;
              if (item.part && item.part.parts) delete item.part.parts;
              totalCutBytes += diff;
            }
          }
        }
      }
    }

    // Проход 3: Сжатие оставшихся тяжелых некритических выводов
    if (totalCutBytes < targetCutBytes) {
      for (const item of frActions) {
        if (totalCutBytes >= targetCutBytes) break;
        const fr = item.fr;
        const toolName = item.toolName || "tool";
        let outText = typeof fr.response === "object" ? (fr.response.output || JSON.stringify(fr.response)) : String(fr.response || "");
        if (typeof outText === "string" && outText.length > this.maxToolChars) {
          const isRestored = toolName.toLowerCase().includes("restore_capsule") || outText.includes("=== Restored Capsule:");
          const isCompacted = this.isCapsulePlaceholder(outText) || (outText.length < 500 && (outText.includes("[Archived in JIGIT Mega-Shelf:") || outText.includes("[Mega-Shelf:")));
          if (!isRestored && !isCompacted) {
            const beforeLen = Buffer.byteLength(JSON.stringify(fr.response || ""), "utf8");
            const compacted = this.compactToolOutput(toolName, outText, sessionId);
            if (compacted !== outText) {
              const origResp = (fr.response && typeof fr.response === "object") ? fr.response : {};
              let targetKey = "output";
              if ("content" in origResp) targetKey = "content";
              else if ("result" in origResp) targetKey = "result";
              else if ("output" in origResp) targetKey = "output";
              else if (Object.keys(origResp).length > 0) targetKey = Object.keys(origResp)[0];
              fr.response = { ...origResp, [targetKey]: compacted };
              const afterLen = Buffer.byteLength(JSON.stringify(fr.response || ""), "utf8");
              if (beforeLen > afterLen) totalCutBytes += (beforeLen - afterLen);
            }
          }
        }
      }
    }

    // Проход 4 (Hard Enforcement): Жесткое безусловное схлопывание всех исторических инструментов в микро-маркеры
    // Гарантирует абсолютный потолок префикса 140 KiB независимо от флагов заморозки и структуры батчей
    if (totalCutBytes < targetCutBytes) {
      for (const item of frActions) {
        if (totalCutBytes >= targetCutBytes) break;
        const fr = item.fr;
        const toolName = item.toolName || "tool";
        if (isProtectedCriticalAction(toolName)) continue;

        let outText = typeof fr.response === "object" ? (fr.response.output || JSON.stringify(fr.response)) : String(fr.response || "");
        const isAlreadyMicro = typeof outText === "string" && outText.length <= 45 && outText.startsWith("[Mega-Shelf:");
        if (isAlreadyMicro) continue;

        const beforeLen = Buffer.byteLength(JSON.stringify(fr.response || ""), "utf8");
        const shelfKey = resolveShelfKey("", toolName);
        const denseMarker = `[Mega-Shelf: ${shelfKey} #${item.turnIndex}]`;
        const origResp = (fr.response && typeof fr.response === "object") ? fr.response : {};
        let targetKey = "output";
        if ("content" in origResp) targetKey = "content";
        else if ("result" in origResp) targetKey = "result";
        else if ("output" in origResp) targetKey = "output";
        else if (Object.keys(origResp).length > 0) targetKey = Object.keys(origResp)[0];
        const candidateResponse = { ...origResp, [targetKey]: denseMarker };
        const afterLen = Buffer.byteLength(JSON.stringify(candidateResponse), "utf8");
        const cut = beforeLen > afterLen ? (beforeLen - afterLen) : 0;
        if (currentHistFrBytes - totalCutBytes - cut < this.minHistFrBytes) {
          break;
        }

        fr.response = candidateResponse;
        if (fr.parts) delete fr.parts;
        if (fr.inlineData) delete fr.inlineData;
        if (item.part && item.part.parts) delete item.part.parts;
        totalCutBytes += cut;

        // Удаляем любые сопутствующие медиа / бинарные данные из исторического хода
        if (item.turn && Array.isArray(item.turn.parts)) {
          item.turn.parts = item.turn.parts.filter((p) => {
            if (!p || p === item.part) return true;
            return !(p.inlineData || p.inline_data || p.data || p.media || p.fileData);
          });
        }
      }
    }
    }

    // Проход 5 (Epoch Folding): Если даже после схлопывания всех инструментов в микро-полки
    // префикс все еще превышает целевой бюджет (из-за десятков ходов, thoughtSignature и turn wrappers),
    // складываем глубокую историю в монолитный Mega-Shelf Epoch Summary!
    const remainingExcess = excessBytes - totalCutBytes;
    if (remainingExcess > 0 && contents.length >= 16) {
      const beforeFoldBytes = Buffer.byteLength(JSON.stringify(contents), "utf8");
      this.foldHistoricalEpochs(contents, sessionId);
      const afterFoldBytes = Buffer.byteLength(JSON.stringify(contents), "utf8");
      if (beforeFoldBytes > afterFoldBytes) {
        totalCutBytes += (beforeFoldBytes - afterFoldBytes);
      }
    }

    return { savedChars: totalCutBytes };
  }

  /**
   * Сворачивает последовательности однородных исторических шагов в единые Action Clusters.
   * Превращает цепочки из 10-30 вызовов manage_task, read_file или билдов в 1 смысловой чекпоинт.
   */
  clusterHistoricalCloudTurns(turns, sessionId = "antigravity-local") {
    if (!Array.isArray(turns) || turns.length < 2) return turns;

    const clustered = [];
    let currentBatch = [];
    const tier2ArchivedShelves = new Set();

    // 1. Предварительный проход: детерминированный подсчет всех дискретных действий инструмента в переданном срезе
    let totalActionsInSlice = 0;
    for (let k = 0; k < turns.length - 1; k++) {
      const t = turns[k];
      const nt = turns[k + 1];
      const tParts = Array.isArray(t?.parts) ? t.parts : t?.content;
      const ntParts = Array.isArray(nt?.parts) ? nt.parts : nt?.content;
      const isFc = Array.isArray(tParts) && tParts.some((p) => p && p.functionCall);
      const isFr = Array.isArray(ntParts) && ntParts.some((p) => p && p.functionResponse);
      if ((t?.role === "model" || t?.role === "assistant") && isFc && (nt?.role === "user" || nt?.role === "tool" || nt?.role === "function") && isFr) {
        const fcCount = tParts.filter((p) => p && p.functionCall).length;
        const frCount = ntParts.filter((p) => p && p.functionResponse).length;
        totalActionsInSlice += Math.max(1, Math.min(fcCount, frCount));
        k++; // пропускаем ход с ответом инструмента
      }
    }

    // 2. Детерминированный компаратор стены: ровно последние 2 действия среза удерживаются в буфере.
    // Все действия старше уходят за стену в архив Mega-Shelves.
    const WALL_BUFFER_ACTIONS = 2;
    const isBehindWall = (actionSeq) => totalActionsInSlice > WALL_BUFFER_ACTIONS && actionSeq <= totalActionsInSlice - WALL_BUFFER_ACTIONS;

    let actionSeq = 0;

    const flushBatch = () => {
      if (currentBatch.length === 0) return;

      if (currentBatch.length >= 2) {
        // Достаточно для объединения в кластер (2+ однородных действий)
        const classes = new Set(currentBatch.map(item => item.actionClass || "CODEBASE_INVESTIGATION"));
        const targetClass = classes.size === 1 ? Array.from(classes)[0] : "WORKFLOW_EXECUTION";
        const cluster = buildActionCluster(targetClass, currentBatch, sessionId);
        const clusterJson = JSON.stringify(cluster, null, 2);
        this.saveCapsule(cluster.clusterId, cluster.summary, clusterJson, "action_cluster", sessionId);

        // Also track all cluster items in their respective Mega-Shelves
        for (const it of currentBatch) {
          const shelfKey = resolveShelfKey(it.actionClass, it.toolName);
          this.upsertShelfAction(shelfKey, it, sessionId);
        }

        // Формируем строгую пару Gemini (model -> user)
        clustered.push({
          role: "model",
          parts: [{ text: `[Executed ${cluster.actionCount} ${cluster.label} steps]` }],
        });
        clustered.push({
          role: "user",
          parts: [{ text: formatClusterPlaceholder(cluster) }],
        });
      } else {
        // Одиночное действие — возвращаем исходные ходы со сжатым выводом
        for (const item of currentBatch) {
          if (item.origModelTurn) clustered.push(item.origModelTurn);
          if (item.origUserTurn) {
            clustered.push(this.compactSingleHistoricalUserTurn(item.origUserTurn, sessionId));
          }
        }
      }

      currentBatch = [];
    };

    let i = 0;
    while (i < turns.length) {
      const turn = turns[i];
      const nextTurn = i + 1 < turns.length ? turns[i + 1] : null;

      // Safety 0: Critical IDE system messages, notifications, or direct human prompts must NEVER be collapsed
      if (isProtectedCriticalTurn(turn)) {
        flushBatch();
        clustered.push(turn);
        i++;
        continue;
      }

      // Ищем связку model (с functionCall) -> user (с functionResponse)
      const turnParts = Array.isArray(turn?.parts) ? turn.parts : turn?.content;
      const fcParts = Array.isArray(turnParts) ? turnParts.filter((p) => p && p.functionCall) : [];
      const fcPart = fcParts[0] || null;

      const nextParts = Array.isArray(nextTurn?.parts) ? nextTurn.parts : nextTurn?.content;
      const frParts = Array.isArray(nextParts) ? nextParts.filter((p) => p && p.functionResponse) : [];
      const frPart = frParts[0] || null;

      const isModelTurn = turn?.role === "model" || turn?.role === "assistant";
      const isUserOrToolTurn = nextTurn?.role === "user" || nextTurn?.role === "tool" || nextTurn?.role === "function";

      if (isModelTurn && fcPart && isUserOrToolTurn && frPart) {
        const toolName = fcPart.functionCall.name || frPart.functionResponse.name || "tool";
        const args = fcPart.functionCall.args || {};
        const respObj = frPart.functionResponse.response || {};
        let outputText = typeof respObj === "object" ? (respObj.output || JSON.stringify(respObj)) : String(respObj);
        if (toolName.toLowerCase() === "run_command") {
          outputText = cleanCliNoise(outputText, args.CommandLine || "");
        }
        const diag = classifyToolOutput(outputText, toolName);

        const actionClass = classifyActionClass(toolName, args, outputText, diag);

        // Незавершенные команды, не являющиеся мониторингом задач, не кластеризуются
        if (diag.isUnfinished && actionClass !== "TASK_MONITORING") {
          flushBatch();
          clustered.push(turn);
          clustered.push(nextTurn);
          i += 2;
          continue;
        }

        actionSeq++;

        // Safety 1: Critical tools (user interaction, memory recovery, subagent definitions, auth state)
        // must NEVER be clustered or archived into a Mega-Shelf, regardless of history depth
        if (isProtectedCriticalAction(toolName, args, outputText, diag)) {
          flushBatch();
          clustered.push(turn);
          clustered.push(this.compactSingleHistoricalUserTurn(nextTurn, sessionId));
          i += 2;
          continue;
        }

        // Safety 2: Recent unresolved errors close to the active iteration window (within 4 turns)
        // are preserved to allow the model to diagnose and resolve issues
        const isNearActiveWindow = i >= turns.length - 4;
        if (diag.isError && isNearActiveWindow) {
          flushBatch();
          clustered.push(turn);
          clustered.push(this.compactSingleHistoricalUserTurn(nextTurn, sessionId));
          i += 2;
          continue;
        }

        // Safety 3: Semantic Phase Transitions - flush when a completed homogeneous phase ends
        if (currentBatch.length >= 2 && currentBatch.every(it => it.actionClass === currentBatch[0].actionClass) && currentBatch[0].actionClass !== actionClass) {
          flushBatch();
        }

        let target = "";
        if (typeof args.Path === "string") {
          target = args.Path.split(/[\\/]/).pop();
        } else if (typeof args.CommandLine === "string") {
          target = args.CommandLine.split(/\s+/).slice(0, 4).join(" ");
        } else if (typeof args.TaskId === "string") {
          target = `Task ${args.TaskId}`;
        } else if (typeof args.toolSummary === "string") {
          target = args.toolSummary;
        } else if (typeof args.query === "string") {
          target = `"${args.query.slice(0, 30)}"`;
        } else if (Array.isArray(args.queries)) {
          target = `"${args.queries.slice(0, 2).join(", ")}"`;
        } else if (typeof args.Role === "string" || typeof args.TypeName === "string") {
          target = args.Role || args.TypeName;
        } else if (typeof args.ToolName === "string") {
          target = args.ToolName;
        } else if (typeof args.Uri === "string") {
          target = args.Uri.split(/[\\/]/).pop();
        }

        const actionItem = {
          stepIndex: actionSeq,
          turnIndex: i,
          toolName,
          target,
          args,
          output: outputText,
          status: diag.category || (diag.isError ? "error" : "completed"),
          categories: diag.categories || [],
          isError: Boolean(diag.isError),
          timestamp: 1700000000000 + i * 10000,
          origModelTurn: turn,
          origUserTurn: nextTurn,
          actionClass,
        };

        const shelfKey = resolveShelfKey(actionClass, toolName);

        this.upsertShelfAction(shelfKey, actionItem, sessionId);

        // Tier-2 Archival: Действия за монолитной стеной (isBehindWall)
        // архивируются на Mega-Shelves и полностью исключаются из развернутых ходов пейлоада
        if (isBehindWall(actionSeq)) {
          tier2ArchivedShelves.add(shelfKey);
          for (let pIdx = 1; pIdx < Math.max(fcParts.length, frParts.length); pIdx++) {
            const extraFc = fcParts[pIdx];
            const extraFr = frParts[pIdx];
            const extraToolName = extraFc?.functionCall?.name || extraFr?.functionResponse?.name || toolName;
            const extraArgs = extraFc?.functionCall?.args || {};
            const extraRespObj = extraFr?.functionResponse?.response || {};
            const extraOutput = typeof extraRespObj === "object" ? (extraRespObj.output || JSON.stringify(extraRespObj)) : String(extraRespObj);
            const extraDiag = classifyToolOutput(extraOutput, extraToolName);
            const extraClass = classifyActionClass(extraToolName, extraArgs, extraOutput, extraDiag);
            const extraShelfKey = resolveShelfKey(extraClass, extraToolName);
            const extraItem = {
              stepIndex: actionSeq + pIdx,
              turnIndex: i,
              toolName: extraToolName,
              target: extraArgs.Path || extraArgs.CommandLine || extraArgs.TaskId || extraArgs.toolSummary || "",
              args: extraArgs,
              output: extraOutput,
              status: extraDiag.category || (extraDiag.isError ? "error" : "completed"),
              categories: extraDiag.categories || [],
              isError: Boolean(extraDiag.isError),
              timestamp: 1700000000000 + i * 10000 + pIdx * 1000,
              origModelTurn: turn,
              origUserTurn: nextTurn,
              actionClass: extraClass,
            };
            this.upsertShelfAction(extraShelfKey, extraItem, sessionId);
            tier2ArchivedShelves.add(extraShelfKey);
          }
          actionSeq += Math.max(0, Math.max(fcParts.length, frParts.length) - 1);
          i += 2;
          continue;
        }

        // Tier-1: Недавние шаги перед стеной группируются в смысловые кластеры
        currentBatch.push(actionItem);
        if (currentBatch.length >= 6) {
          flushBatch();
        }
        i += 2;
        continue;
      }

      // Не стандартная пара ходов инструмента — сбрасываем батч и добавляем с компактизацией одиночного хода
      flushBatch();
      if (isBehindWall(actionSeq)) {
        // Одиночный исторический ход глубоко в прошлом — также архивируем или сжимаем
        if (turn?.role === "user") {
          clustered.push(this.compactSingleHistoricalUserTurn(turn, sessionId));
        } else {
          clustered.push(turn);
        }
      } else {
        clustered.push(turn?.role === "user" ? this.compactSingleHistoricalUserTurn(turn, sessionId) : turn);
      }
      i++;
    }

    flushBatch();

    // Если накопились архивные действия глубокой истории (Tier-2) — выводим категориальные Mega-Shelves в начале
    if (tier2ArchivedShelves.size > 0) {
      const shelfPlaceholders = [];
      const sortedShelves = Array.from(tier2ArchivedShelves).sort();
      for (const sId of sortedShelves) {
        const sData = this.getShelfData(sId, sessionId);
        if (sData) {
          shelfPlaceholders.push(formatShelfPlaceholder(sData));
        }
      }
      if (shelfPlaceholders.length > 0) {
        clustered.unshift(
          {
            role: "model",
            parts: [{ text: "[Historical actions archived into JIGIT Mega-Shelves]" }],
          },
          {
            role: "user",
            parts: [{ text: shelfPlaceholders.join("\n\n") }],
          }
        );
      }
    }

    return clustered;
  }

  injectMemoryCapsulePolicy(payload) {
    // Injections disabled: clean system instructions protect prompt caching and eliminate model confusion
    return payload;
  }

  /**
   * Главный метод обработки входящего массива сообщений для Reagent Antigravity
   */
  process(payload = {}, sessionId = "antigravity-local") {
    if (!payload || typeof payload !== "object") {
      return {
        payload,
        originalBytes: 0,
        compressedBytes: 0,
        savedBytes: 0,
        savedTokens: 0,
      };
    }

    // Cloud Code contents format
    const hasReqObj = payload.request && typeof payload.request === "object";
    const targetContents = hasReqObj ? payload.request.contents : payload.contents;

    if (Array.isArray(targetContents) && targetContents.length > 0) {
      const origBytes = Buffer.byteLength(JSON.stringify(payload), "utf8");
      let { contents: optContents, savedChars, compactedCount } = this.processCloudCodeContents(targetContents, sessionId);
      if (hasReqObj) payload.request.contents = optContents;
      else payload.contents = optContents;

      const compBytes = Buffer.byteLength(JSON.stringify(payload), "utf8");
      // Always inject memory capsule & technical reflection policy
      this.injectMemoryCapsulePolicy(payload);
      stripInternalFields(payload);

      // Динамический регулятор общего веса TotalOut за счет эластичности HistFR
      const balanceRes = this.balanceHistFRDynamicBudget(payload, optContents, sessionId);
      if (balanceRes && balanceRes.savedChars > 0) {
        savedChars += balanceRes.savedChars;
        compactedCount += balanceRes.count || 1;
        stripInternalFields(payload);
      }

      const finalCompBytes = Buffer.byteLength(JSON.stringify(payload), "utf8");
      const savedBytes = Math.max(0, origBytes - compBytes) + (balanceRes?.savedChars || 0);
      return {
        payload,
        originalBytes: origBytes,
        compressedBytes: finalCompBytes,
        finalBytes: finalCompBytes,
        savedBytes,
        savedChars,
        compactedCount,
        savedTokens: estimateTokens(savedBytes),
      };
    }

    let messages = payload.messages;
    if (!Array.isArray(messages) || messages.length === 0) {
      const origBytes = Buffer.byteLength(JSON.stringify(payload), "utf8");
      return {
        payload,
        originalBytes: origBytes,
        compressedBytes: origBytes,
        savedBytes: 0,
        savedTokens: 0,
      };
    }

    let originalBytes = Buffer.byteLength(JSON.stringify(payload), "utf8");
    let savedChars = 0;
    let compactedCount = 0;

    // Find boundary of latest human user prompt
    let lastUserIdx = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i]?.role === "user") {
        lastUserIdx = i;
        break;
      }
    }

    let keptCompleted = [];

    // 1. Completed iterations prior to lastUserIdx
    if (lastUserIdx > 0) {
      const completedMsgs = messages.slice(0, lastUserIdx);
      for (const msg of completedMsgs) {
        if (!msg) continue;
        if (msg.role === "system") {
          keptCompleted.push(msg);
        } else if (msg.role === "user") {
          const clone = { ...msg };
          if (typeof clone.content === "string") {
            const beforeLen = clone.content.length;
            clone.content = this.collapseRepetitiveLoops(clone.content);
            savedChars += Math.max(0, beforeLen - clone.content.length);
          }
          keptCompleted.push(clone);
        } else if (msg.role === "assistant") {
          const hasContent = typeof msg.content === "string" && msg.content.trim().length > 0;
          if (hasContent) {
            const clone = { ...msg };
            if (clone.tool_calls) {
              savedChars += JSON.stringify(clone.tool_calls).length;
              delete clone.tool_calls;
            }
            const beforeLen = clone.content.length;
            clone.content = this.collapseRepetitiveLoops(clone.content);
            savedChars += Math.max(0, beforeLen - clone.content.length);
            keptCompleted.push(clone);
          } else {
            savedChars += JSON.stringify(msg).length;
          }
        } else if (msg.role === "tool" || msg.role === "function") {
          const toolName = msg.name || msg.tool_call_id || "tool";
          const isReagentMemo = typeof msg.content === "string" && (msg.content.includes("[Reagent Compacted") || msg.content.includes("capsule=memo-"));

          // Check if this tool call was intermediate scratchpad (part of a tool_calls invocation that was followed by an assistant message)
          let isIntermediateScratchpad = false;
          const msgIdx = completedMsgs.indexOf(msg);
          for (let k = msgIdx + 1; k < completedMsgs.length; k++) {
            if (completedMsgs[k]?.role === "user") break;
            if (completedMsgs[k]?.role === "assistant") {
              isIntermediateScratchpad = true;
              break;
            }
          }

          if (isReagentMemo) {
            keptCompleted.push(msg);
          } else if (isIntermediateScratchpad) {
            savedChars += JSON.stringify(msg).length;
          } else {
            // Standalone tool output (not followed by assistant message before next user prompt): compact and keep
            if (typeof msg.content === "string") {
              if (msg.content.includes("[JIGIT")) {
                keptCompleted.push(msg);
              } else if (msg.content.length > this.maxToolChars) {
                const clone = { ...msg };
                const beforeLen = clone.content.length;
                clone.content = this.compactToolOutput(toolName, clone.content, sessionId);
                compactedCount++;
                savedChars += Math.max(0, beforeLen - clone.content.length);
                keptCompleted.push(clone);
              } else {
                keptCompleted.push(msg);
              }
            } else {
              keptCompleted.push(msg);
            }
          }
        }
      }

      // Merge consecutive same-role messages in completed history
      if (keptCompleted.length > 1) {
        const alternated = [];
        for (const m of keptCompleted) {
          if (alternated.length === 0) {
            alternated.push(m);
          } else {
            const prev = alternated[alternated.length - 1];
            if (prev.role === m.role && (m.role === "user" || m.role === "assistant")) {
              prev.content = `${prev.content || ""}\n\n${m.content || ""}`.trim();
            } else {
              alternated.push(m);
            }
          }
        }
        keptCompleted = alternated;
      }
    }

    // 2. Active iteration messages
    const activeRawMsgs = lastUserIdx > 0 ? messages.slice(lastUserIdx) : messages;

    // Boundary check: if keptCompleted ends with "user" and activeRawMsgs starts with "user", merge them
    if (keptCompleted.length > 0 && activeRawMsgs.length > 0) {
      const lastKept = keptCompleted[keptCompleted.length - 1];
      if (lastKept.role === activeRawMsgs[0].role && lastKept.role === "user") {
        keptCompleted.pop();
        activeRawMsgs[0] = {
          ...activeRawMsgs[0],
          content: `${lastKept.content || ""}\n\n${activeRawMsgs[0].content || ""}`.trim(),
        };
      }
    }

    // Process active messages with 2-Turn Freshness
    const activeProcessedMsgs = activeRawMsgs.map((msg, index) => {
      const clone = { ...msg };
      let subsequentAssistantCount = 0;
      for (let j = index + 1; j < activeRawMsgs.length; j++) {
        if (activeRawMsgs[j]?.role === "assistant") subsequentAssistantCount++;
      }

      const hasSubsequentAssistantTurn = subsequentAssistantCount > 0;
      const isOlderThan2Turns = subsequentAssistantCount >= 2;

      if (clone.role === "assistant" && hasSubsequentAssistantTurn) {
        if (typeof clone.content === "string") {
          const beforeLen = clone.content.length;
          const collapsed = this.collapseRepetitiveLoops(clone.content);
          savedChars += Math.max(0, beforeLen - collapsed.length);
          clone.content = collapsed;
        }

        if (Array.isArray(clone.tool_calls)) {
          clone.tool_calls = clone.tool_calls.map((tc) => {
            if (!tc || !tc.function) return tc;
            const fn = tc.function;
            const toolName = fn.name || "tool";
            if (typeof fn.arguments === "string") {
              try {
                const argsObj = JSON.parse(fn.arguments);
                if (argsObj && typeof argsObj === "object") {
                  let argsModified = false;
                  const newArgs = { ...argsObj };
                  for (const [k, val] of Object.entries(newArgs)) {
                    if (isPayloadArgument(k, val)) {
                      const beforeLen = typeof val === "string" ? val.length : JSON.stringify(val).length;
                      const compacted = this.compactToolArgument(toolName, k, val, sessionId);
                      if (compacted !== val) {
                        compactedCount++;
                        const afterLen = typeof compacted === "string" ? compacted.length : JSON.stringify(compacted).length;
                        savedChars += Math.max(0, beforeLen - afterLen);
                        newArgs[k] = compacted;
                        argsModified = true;
                      }
                    }
                  }
                  if (argsModified) {
                    return { ...tc, function: { ...fn, arguments: JSON.stringify(newArgs) } };
                  }
                }
              } catch {}
            }
            return tc;
          });
        }
      }

      if (isOlderThan2Turns && (clone.role === "tool" || clone.role === "function")) {
        const toolName = clone.name || clone.tool_call_id || "tool";
        if (typeof clone.content === "string" && clone.content.length > this.maxToolChars) {
          const beforeLen = clone.content.length;
          const classification = classifyToolOutput(clone.content, toolName);
          if (classification.isUnfinished) {
            return clone;
          }
          const isRestored = toolName.toLowerCase().includes("restore_capsule") || clone.content.includes("=== Restored Capsule:");
          const isIdeNotice = clone.content.includes("The output was large and was saved to:") && clone.content.length < 1000;
          const isAlreadyCompacted = typeof clone.content === "string" && clone.content.length < 500 && (clone.content.includes("[JIGIT:") || clone.content.includes("[Reagent Compacted"));
          if (!isRestored && !isIdeNotice && !isAlreadyCompacted) {
            clone.content = this.compactToolOutput(toolName, clone.content, sessionId);
            compactedCount++;
            savedChars += Math.max(0, beforeLen - clone.content.length);
          }
        }
      }

      return clone;
    });

    const processedMessages = [...keptCompleted, ...activeProcessedMsgs];

    // Prune unreferenced capsules from SQLite and disk
    this.pruneOrphanedCapsules(processedMessages, sessionId);

    const compressedPayload = { ...payload, messages: processedMessages };
    // Always inject memory capsule & technical reflection policy
    this.injectMemoryCapsulePolicy(compressedPayload);

    let compressedBytes = Buffer.byteLength(JSON.stringify(compressedPayload), "utf8");
    let savedBytes = Math.max(0, originalBytes - compressedBytes);

    return {
      payload: compressedPayload,
      originalBytes,
      compressedBytes,
      savedBytes,
      savedTokens: estimateTokens(savedBytes),
    };
  }
}

module.exports = { ReagentAntigravityTokenizer, isRoutingOrMetadataKey, isPayloadArgument };


