const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { getDb } = require("../database/db");

const MEMO_RECALL_TOOL = {
  type: "function",
  function: {
    name: "memo_recall",
    description: "Восстанавливает точное исходное содержимое капсулы из долговременной памяти Reagent (логи, старые выводы команд, код).",
    parameters: {
      type: "object",
      properties: {
        memo_id: {
          type: "string",
          description: "Идентификатор memo-капсулы (например, memo-a1b2c3d4)."
        }
      },
      required: ["memo_id"]
    }
  }
};

const DEFAULT_CAPSULE_RETENTION_MS = 4 * 24 * 60 * 60 * 1000; // 4 дня (96 часов)
const DEFAULT_MAX_CAPSULES = 100_000;

class MemoryStore {
  constructor(db = getDb()) {
    this.db = db;
    this.ensureClassifiedCapsuleSchema();
    this.stmtInsert = this.db.prepare(
      "INSERT OR REPLACE INTO memory_capsules (id, session_id, capsule_id, summary, exact_content, created_at, category, status, source_id, tool_name, turn_index, archived_at, resolved_at, resolved_by, metadata_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    );
    this.stmtGet = this.db.prepare(
      "SELECT exact_content FROM memory_capsules WHERE session_id = ? AND capsule_id = ? ORDER BY created_at DESC, id DESC LIMIT 1"
    );
    this.stmtGetBySource = this.db.prepare(
      "SELECT id FROM memory_capsules WHERE session_id = ? AND category = ? AND source_id = ? ORDER BY created_at DESC, id DESC LIMIT 1"
    );
    this.stmtGetMetadata = this.db.prepare(
      "SELECT capsule_id, summary, category, status, source_id, tool_name, turn_index, created_at, archived_at, resolved_at, resolved_by, metadata_json, code_path, freshness_state, stale_event_id FROM memory_capsules WHERE session_id = ? AND capsule_id = ? ORDER BY created_at DESC, id DESC LIMIT 1"
    );
    this.stmtUpdateClassified = this.db.prepare(`
      UPDATE memory_capsules
      SET capsule_id = ?, summary = ?, exact_content = ?, category = ?, status = ?,
          source_id = ?, tool_name = ?, turn_index = ?, archived_at = ?,
          resolved_at = ?, resolved_by = ?, metadata_json = ?
      WHERE id = ?
    `);
    this.stmtPrune = this.db.prepare(
      "DELETE FROM memory_capsules WHERE created_at < ?"
    );
    this.stmtPruneExcess = this.db.prepare(`
      DELETE FROM memory_capsules
      WHERE id IN (
        SELECT id FROM memory_capsules
        ORDER BY created_at DESC, id DESC
        LIMIT -1 OFFSET ?
      )
    `);
  }

  ensureClassifiedCapsuleSchema() {
    const columns = [
      ["category", "TEXT DEFAULT 'tool_output'"],
      ["status", "TEXT DEFAULT 'archived'"],
      ["source_id", "TEXT"],
      ["tool_name", "TEXT"],
      ["turn_index", "INTEGER"],
      ["archived_at", "INTEGER"],
      ["resolved_at", "INTEGER"],
      ["resolved_by", "TEXT"],
      ["metadata_json", "TEXT"],
      ["code_path", "TEXT"],
      ["freshness_state", "TEXT DEFAULT 'unknown'"],
      ["stale_event_id", "TEXT"],
    ];
    const existing = new Set(this.db.prepare("PRAGMA table_info(memory_capsules)").all().map((column) => column.name));
    for (const [name, definition] of columns) {
      if (existing.has(name)) continue;
      try {
        this.db.exec(`ALTER TABLE memory_capsules ADD COLUMN ${name} ${definition};`);
      } catch (error) {
        if (!/duplicate column/i.test(error.message)) throw error;
      }
    }
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_memory_capsules_source ON memory_capsules(session_id, category, source_id);");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_memory_capsules_code_path ON memory_capsules(session_id, code_path);");
    this.db.exec("CREATE TABLE IF NOT EXISTS memory_code_changes (session_id TEXT NOT NULL, event_id TEXT NOT NULL, code_path TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (session_id, event_id, code_path));");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_memory_code_changes_created ON memory_code_changes(created_at);");
  }

  saveCapsule(sessionId, capsuleId, summary, exactContent) {
    return this.saveClassifiedCapsule({
      sessionId, capsuleId, summary, exactContent, category: "tool_output", status: "archived"
    });
  }

  saveClassifiedCapsule({
    sessionId, capsuleId, summary, exactContent, category = "tool_output", status = "archived",
    sourceId = null, toolName = null, turnIndex = null, metadata = null, archivedAt = null,
    resolvedAt = null, resolvedBy = null, codePath = null, freshnessState = "unknown", staleEventId = null,
  }) {
    if (!sessionId || !capsuleId) throw new Error("sessionId и capsuleId обязательны для сохранения капсулы");
    const now = Date.now();
    const metadataJson = metadata == null ? null : JSON.stringify(metadata);
    const existing = sourceId == null
      ? this.db.prepare("SELECT id FROM memory_capsules WHERE session_id = ? AND capsule_id = ? ORDER BY created_at DESC, id DESC LIMIT 1").get(sessionId, capsuleId)
      : this.stmtGetBySource.get(sessionId, category, sourceId);
    if (existing) {
      this.stmtUpdateClassified.run(
        capsuleId, summary, String(exactContent ?? ""), category, status, sourceId, toolName, turnIndex,
        archivedAt, resolvedAt, resolvedBy, metadataJson, existing.id,
      );
      if (codePath) this.updateCodeProvenance(existing.id, codePath, freshnessState, staleEventId);
      return existing.id;
    }
    const nonce = crypto.randomBytes(6).toString("hex");
    const id = `${sessionId}:${category}:${sourceId || capsuleId}:${nonce}`;
    this.stmtInsert.run(
      id, sessionId, capsuleId, summary, String(exactContent ?? ""), now, category, status, sourceId, toolName,
      turnIndex, archivedAt, resolvedAt, resolvedBy, metadataJson,
    );
    if (codePath) this.updateCodeProvenance(id, codePath, freshnessState, staleEventId);

    // Persist JSON capsule into isolated Reagent storage (~/.cmpr/capsules)
    try {
      const payload = {
        id: capsuleId,
        capsuleId,
        sessionId,
        conversationId: sessionId,
        summary,
        category,
        exactContent: String(exactContent ?? ""),
        content: String(exactContent ?? ""),
        lineCount: exactContent ? String(exactContent).split("\n").length : 1,
        length: Buffer.byteLength(String(exactContent ?? ""), "utf8"),
        createdAt: new Date(now).toISOString(),
        timestamp: now,
      };
      const jsonStr = JSON.stringify(payload, null, 2);

      // Reagent isolated storage (~/.cmpr/capsules)
      const cmprDir = path.join(os.homedir(), ".cmpr", "capsules");
      const cmprSessionDir = path.join(cmprDir, String(sessionId || "default"));
      if (!fs.existsSync(cmprSessionDir)) fs.mkdirSync(cmprSessionDir, { recursive: true });
      fs.writeFileSync(path.join(cmprSessionDir, `${capsuleId}.json`), jsonStr, "utf8");
    } catch {
      // non-fatal disk write error
    }

    return id;
  }

  updateCodeProvenance(id, codePath, freshnessState, staleEventId) {
    // A replay may save the same read again; it must never make a stale snapshot current.
    try {
      this.db.prepare(`
        UPDATE memory_capsules SET code_path = ?,
          freshness_state = CASE WHEN freshness_state = 'stale' THEN 'stale' ELSE ? END,
          stale_event_id = COALESCE(stale_event_id, ?)
        WHERE id = ?
      `).run(codePath, freshnessState, staleEventId, id);
    } catch (error) {
      // Capsule content was saved already; metadata failure must not break recall or the model request.
      console.error(`[memory-store] Failed to save code freshness for capsule ${id}: ${error.message}`);
    }
  }

  recordCodeChange(sessionId, eventId, codePath) {
    if (!sessionId || !eventId || !codePath || codePath === "*") throw new Error("Code change requires session, event and concrete path");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const inserted = this.db.prepare("INSERT OR IGNORE INTO memory_code_changes (session_id, event_id, code_path, created_at) VALUES (?, ?, ?, ?)")
        .run(sessionId, eventId, codePath, Date.now()).changes;
      if (inserted) {
        this.db.prepare(`
          UPDATE memory_capsules SET freshness_state = 'stale', stale_event_id = ?
          WHERE (session_id = ? OR session_id IN (
            SELECT id FROM client_keys WHERE user_id = (SELECT user_id FROM client_keys WHERE id = ?)
          )) AND code_path = ?
            AND freshness_state != 'stale'
        `).run(eventId, sessionId, sessionId, codePath);
      }
      this.db.exec("COMMIT");
      return Boolean(inserted);
    } catch (error) {
      try { this.db.exec("ROLLBACK"); }
      catch (rollbackError) { console.error(`[memory-store] Failed to roll back code change: ${rollbackError.message}`); }
      throw new Error(`Failed to record code change: ${error.message}`);
    }
  }

  updateCapsuleStatus({ sessionId, category = "error", sourceId, status, resolvedBy = null, metadata = null }) {
    if (!sourceId || !status) return false;
    const row = this.stmtGetBySource.get(sessionId, category, sourceId);
    if (!row) return false;
    const now = Date.now();
    const resolved = status === "resolved" ? now : null;
    const metadataJson = metadata == null ? null : JSON.stringify(metadata);
    this.db.prepare(`
      UPDATE memory_capsules
      SET status = ?, resolved_at = ?, resolved_by = COALESCE(?, resolved_by),
          metadata_json = COALESCE(?, metadata_json)
      WHERE id = ?
    `).run(status, resolved, resolvedBy, metadataJson, row.id);
    return true;
  }

  markErrorResolved(sessionId, sourceId, resolvedBy, metadata = null) {
    return this.updateCapsuleStatus({ sessionId, category: "error", sourceId, status: "resolved", resolvedBy, metadata });
  }

  getCapsuleMetadata(sessionId, capsuleId) {
    const row = this.stmtGetMetadata.get(sessionId, capsuleId);
    if (!row) return null;
    let metadata = null;
    try { metadata = row.metadata_json ? JSON.parse(row.metadata_json) : null; }
    catch (error) { metadata = { parseError: error.message }; }
    return { ...row, metadata };
  }

  getCapsule(sessionId, capsuleId) {
    const row = this.stmtGet.get(sessionId, capsuleId);
    return row ? row.exact_content : null;
  }

  pruneExpiredCapsules(retentionMs = DEFAULT_CAPSULE_RETENTION_MS, maxCapsules = DEFAULT_MAX_CAPSULES) {
    const cutoff = Date.now() - retentionMs;
    const expired = Number(this.stmtPrune.run(cutoff)?.changes || 0);
    const excess = Number(this.stmtPruneExcess.run(maxCapsules)?.changes || 0);
    this.db.prepare("DELETE FROM memory_code_changes WHERE created_at < ?").run(cutoff);
    return { deletedCount: expired + excess, expired, excess, cutoff };
  }
}

function startMemoryPruningJob(memoryStore, intervalMs = 3600_000) {
  const runPrune = () => {
    try {
      const result = memoryStore.pruneExpiredCapsules();
      if (result.deletedCount > 0) {
        console.info(`[memory-prune] Удалено ${result.deletedCount} капсул памяти: ${result.expired} истекло, ${result.excess} сверх лимита`);
      }
      try {
        const { pruneDiskCapsules } = require("../local/capsule-scanner");
        const diskRes = pruneDiskCapsules(4);
        if (diskRes.deletedFiles > 0) {
          console.info(`[memory-prune] Удалено ${diskRes.deletedFiles} старых капсул с диска (>4 дней)`);
        }
      } catch {}
    } catch (err) {
      console.error(`[memory-prune] Ошибка при очистке капсул памяти: ${err.message}`);
    }
  };

  runPrune();

  const timer = setInterval(runPrune, intervalMs);
  if (timer.unref) timer.unref();
  return timer;
}

module.exports = {
  MemoryStore,
  MEMO_RECALL_TOOL,
  DEFAULT_CAPSULE_RETENTION_MS,
  DEFAULT_MAX_CAPSULES,
  startMemoryPruningJob,
};
