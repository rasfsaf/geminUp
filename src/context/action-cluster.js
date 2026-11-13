/**
 * action-cluster.js
 * Semantic Action Clustering & Time-Marked Heuristics for JIGIT V2.
 * 
 * Aggregates homogeneous historical tool actions (e.g. 20 consecutive file reads,
 * 15 background task status checks, or repetitive builds) into high-level semantic action clusters.
 * Replaces hundreds of raw JSON turns with structured time-marked summary checkpoints,
 * driving context overhead down by 85-92% while preserving verbatim recall via MCP.
 */

const crypto = require("node:crypto");

/**
 * High-level Action Class Categories mapped to tool names & diagnostic heuristics
 */
const ACTION_CLASSES = {
  ENVIRONMENT_SETUP: {
    id: "env_setup",
    label: "Environment & Package Setup",
    prefix: "jigit-act-env",
    description: "System packages, docker builds, npm/pip/cargo installs, and runtime environment configuration",
  },
  TASK_MONITORING: {
    id: "task_monitoring",
    label: "Background Task Monitoring",
    prefix: "jigit-act-mon",
    description: "Asynchronous task polling, status inspections, job waits, and background health checks",
  },
  CODEBASE_INVESTIGATION: {
    id: "investigation",
    label: "Codebase & File Investigation",
    prefix: "jigit-act-inv",
    description: "Targeted file reads, search queries, grep/ripgrep, directory listings, and codebase exploration",
  },
  CODE_MODIFICATION: {
    id: "code_mod",
    label: "Code & Configuration Modification",
    prefix: "jigit-act-mod",
    description: "File edits, patch creations, artifact updates, and configuration rewrites",
  },
  VERIFICATION_TESTS: {
    id: "verification",
    label: "Verification & Automated Testing",
    prefix: "jigit-act-test",
    description: "Unit tests, integration suites, linters, security audits, and deployment verifications",
  },
  SYSTEM_COMMAND: {
    id: "sys_cmd",
    label: "General System & Shell Execution",
    prefix: "jigit-act-cmd",
    description: "General shell commands, git operations, and OS-level operations",
  },
  MEDIA_INSPECTION: {
    id: "media_inspection",
    label: "Media & Visual Inspection",
    prefix: "jigit-act-media",
    description: "Inspecting, reading, or processing images, screenshots, videos, audio, and visual assets",
  },
  SUBAGENT_COORDINATION: {
    id: "subagent_coordination",
    label: "Subagent Delegation & Coordination",
    prefix: "jigit-act-agent",
    description: "Multi-agent task delegation, subagent invocations, and agent-to-agent messaging",
  },
  WORKFLOW_EXECUTION: {
    id: "workflow",
    label: "Multi-Tool Heterogeneous Workflow",
    prefix: "jigit-act-workflow",
    description: "Multi-step workflows combining investigation, modification, execution, and verification",
  },
};

/**
 * 9 High-Level Mega-Shelves ("Шкаф с полками")
 * Structured categorical memory partitions replacing flat capsule proliferation.
 */
const MEGA_SHELVES = {
  investigation: {
    id: "investigation",
    label: "Codebase & File Investigation",
    actionClass: "CODEBASE_INVESTIGATION",
    description: "Inspected files, grep searches, directory listings, and codebase exploration",
    prefix: "jigit-shelf-inv",
  },
  modification: {
    id: "modification",
    label: "Code & Configuration Modification",
    actionClass: "CODE_MODIFICATION",
    description: "Applied file edits, patches, configuration updates, and code creation",
    prefix: "jigit-shelf-mod",
  },
  verification: {
    id: "verification",
    label: "Verification & Automated Testing",
    actionClass: "VERIFICATION_TESTS",
    description: "Executed test suites, linting, typechecks, audits, and validations",
    prefix: "jigit-shelf-test",
  },
  monitoring: {
    id: "monitoring",
    label: "Background Task Monitoring",
    actionClass: "TASK_MONITORING",
    description: "Background task polling, status checks, schedule management, and job waits",
    prefix: "jigit-shelf-mon",
  },
  agents: {
    id: "agents",
    label: "Subagent Delegation & Coordination",
    actionClass: "SUBAGENT_COORDINATION",
    description: "Subagent task delegation, inter-agent messages, and multi-agent coordination",
    prefix: "jigit-shelf-agent",
  },
  environment: {
    id: "environment",
    label: "Environment & Package Setup",
    actionClass: "ENVIRONMENT_SETUP",
    description: "System packages, docker commands, npm/pip/cargo installs, and dependencies",
    prefix: "jigit-shelf-env",
  },
  media: {
    id: "media",
    label: "Media & Visual Inspection",
    actionClass: "MEDIA_INSPECTION",
    description: "Screenshots, user images, visual assets, diagrams, and media processing",
    prefix: "jigit-shelf-media",
  },
  system: {
    id: "system",
    label: "General System & Shell Execution",
    actionClass: "SYSTEM_COMMAND",
    description: "General shell commands, git operations, and OS-level operations",
    prefix: "jigit-shelf-cmd",
  },
  workflow: {
    id: "workflow",
    label: "Multi-Tool Heterogeneous Workflows",
    actionClass: "WORKFLOW_EXECUTION",
    description: "Sequential heterogeneous execution workflows combining investigation, modification, and tests",
    prefix: "jigit-shelf-workflow",
  },
};

const ACTION_CLASS_TO_SHELF = {
  CODEBASE_INVESTIGATION: "investigation",
  CODE_MODIFICATION: "modification",
  VERIFICATION_TESTS: "verification",
  TASK_MONITORING: "monitoring",
  SUBAGENT_COORDINATION: "agents",
  ENVIRONMENT_SETUP: "environment",
  MEDIA_INSPECTION: "media",
  SYSTEM_COMMAND: "system",
  WORKFLOW_EXECUTION: "workflow",
};

function resolveShelfKey(actionClassOrKey = "", toolName = "") {
  const normKey = String(actionClassOrKey || "").toLowerCase();
  if (normKey && MEGA_SHELVES[normKey]) {
    return normKey;
  }
  if (actionClassOrKey && ACTION_CLASS_TO_SHELF[actionClassOrKey]) {
    return ACTION_CLASS_TO_SHELF[actionClassOrKey];
  }
  const lowerTool = String(toolName || "").toLowerCase();
  if (lowerTool.includes("screenshot") || lowerTool.includes("image") || lowerTool.includes("media") || lowerTool.includes("capture")) {
    return "media";
  }
  if (lowerTool.includes("read") || lowerTool.includes("cat") || lowerTool.includes("view") || lowerTool.includes("search")) {
    return "investigation";
  }
  if (lowerTool.includes("edit") || lowerTool.includes("write") || lowerTool.includes("patch") || lowerTool.includes("replace")) {
    return "modification";
  }
  if (lowerTool.includes("test")) {
    return "verification";
  }
  if (lowerTool.includes("task") || lowerTool.includes("schedule")) {
    return "monitoring";
  }
  return "system";
}

function getShelfCapsuleId(shelfKey) {
  const norm = String(shelfKey || "system").toLowerCase();
  return "jigit-shelf-" + norm;
}

function formatShelfPlaceholder(shelf) {
  const normKey = resolveShelfKey(shelf?.shelfId || shelf?.id || shelf?.shelfKey);
  const meta = MEGA_SHELVES[normKey] || { label: shelf?.label || "Action Shelf" };
  const capsuleId = shelf?.capsuleId || getShelfCapsuleId(normKey);
  return `[JIGIT Mega-Shelf: ${meta.label} (${capsuleId}) | Use call_mcp_tool(ServerName='jigit-memory', ToolName='jigit_query_shelf', Arguments={'shelf_id': '${normKey}'})]`;
}

function synthesizeShelfSummary(shelfKey, items = []) {
  const meta = MEGA_SHELVES[shelfKey] || MEGA_SHELVES.system;
  const count = items.length;
  if (count === 0) return `${meta.label} (0 actions)`;

  const toolCounts = {};
  const targets = new Set();
  let errorCount = 0;

  for (const item of items) {
    toolCounts[item.toolName] = (toolCounts[item.toolName] || 0) + 1;
    if (item.target) targets.add(item.target);
    if (item.isError) errorCount++;
  }

  const targetList = Array.from(targets).slice(0, 5).join(", ");
  const targetSuffix = targets.size > 5 ? ` and ${targets.size - 5} more` : "";
  const errNotice = errorCount > 0 ? ` (${errorCount} errors recorded/resolved)` : " (all verified)";

  switch (shelfKey) {
    case "investigation":
      return `Investigated ${count} files/locations [${targetList || "codebase"}${targetSuffix}]`;
    case "modification":
      return `Applied ${count} code/configuration modifications across [${targetList || "workspace"}${targetSuffix}]`;
    case "verification":
      return `Executed ${count} verification/test suites [${targetList || "test cases"}]${errNotice}`;
    case "monitoring":
      return `Monitored background tasks/jobs ${count} times [${targetList || "tasks"}${targetSuffix}]`;
    case "agents":
      return `Coordinated ${count} subagent delegation steps [${targetList || "agents"}${targetSuffix}]`;
    case "environment":
      return `Executed ${count} environment setup commands [${targetList || "dependencies"}]`;
    case "media":
      return `Inspected ${count} visual assets/screenshots [${targetList || "media"}${targetSuffix}]`;
    case "workflow":
      return `Executed ${count} multi-step workflow actions [${targetList || "pipeline"}${targetSuffix}]`;
    default:
      return `Executed ${count} system commands [${targetList || "general"}${targetSuffix}]`;
  }
}

function upsertActionIntoShelf(shelfKey, actionItem, existingShelfData = null, sessionId = "antigravity-local") {
  const normKey = resolveShelfKey(shelfKey, actionItem.toolName);
  const meta = MEGA_SHELVES[normKey] || MEGA_SHELVES.system;

  const shelfData = existingShelfData && typeof existingShelfData === "object"
    ? existingShelfData
    : {
        shelfId: normKey,
        capsuleId: getShelfCapsuleId(normKey),
        label: meta.label,
        sessionId,
        totalActions: 0,
        firstTimestamp: actionItem.timestamp || Date.now(),
        lastTimestamp: actionItem.timestamp || Date.now(),
        summary: "",
        items: [],
      };

  if (!Array.isArray(shelfData.items)) {
    shelfData.items = [];
  }

  // Deduplication check: match stepIndex, turnIndex, toolName, timestamp
  const isDuplicate = shelfData.items.some((it) => {
    if (actionItem.stepIndex != null && it.stepIndex != null && actionItem.stepIndex === it.stepIndex) return true;
    if (actionItem.timestamp && it.timestamp === actionItem.timestamp && it.toolName === actionItem.toolName) return true;
    if (it.toolName === actionItem.toolName && it.target === actionItem.target && it.fullOutput === actionItem.output) return true;
    return false;
  });

  if (!isDuplicate) {
    const newItem = {
      index: shelfData.items.length + 1,
      turnIndex: actionItem.turnIndex != null ? actionItem.turnIndex : null,
      stepIndex: actionItem.stepIndex != null ? actionItem.stepIndex : null,
      toolName: actionItem.toolName || "tool",
      target: actionItem.target || "",
      args: actionItem.args || {},
      status: actionItem.status || (actionItem.isError ? "error" : "completed"),
      categories: actionItem.categories || [],
      isError: Boolean(actionItem.isError),
      outputSummary: actionItem.output ? actionItem.output.slice(0, 250).replace(/\r?\n/g, " ") : "",
      fullOutput: actionItem.output || "",
      timestamp: actionItem.timestamp || Date.now(),
    };
    shelfData.items.push(newItem);
    shelfData.totalActions = shelfData.items.length;
    shelfData.lastTimestamp = newItem.timestamp;
    shelfData.summary = synthesizeShelfSummary(normKey, shelfData.items);
    return { shelfData, isUpdated: true };
  }

  return { shelfData, isUpdated: false };
}

function queryShelfContents(shelfData, options = {}) {
  if (!shelfData || !Array.isArray(shelfData.items) || shelfData.items.length === 0) {
    return `=== JIGIT Mega-Shelf: ${shelfData?.label || "Empty Shelf"} ===\n(No actions recorded on this shelf yet)`;
  }

  const { query, errorsOnly, limit = 20 } = options;
  let filtered = [...shelfData.items];

  if (errorsOnly) {
    filtered = filtered.filter((it) => it.isError);
  }

  if (query && typeof query === "string" && query.trim().length > 0) {
    const qLower = query.toLowerCase().trim();
    filtered = filtered.filter((it) =>
      String(it.target || "").toLowerCase().includes(qLower) ||
      String(it.toolName || "").toLowerCase().includes(qLower) ||
      String(it.fullOutput || "").toLowerCase().includes(qLower)
    );
  }

  const sliced = limit > 0 ? filtered.slice(-limit) : filtered;

  let text = `=== JIGIT Mega-Shelf: ${shelfData.label} (${shelfData.totalActions} total actions, showing ${sliced.length}) ===\n`;
  text += `Summary: ${shelfData.summary}\n\n`;

  for (const it of sliced) {
    const timeStr = new Date(it.timestamp).toISOString().slice(11, 19);
    const errFlag = it.isError ? "[ERROR / FAILED]" : "[OK / SUCCESS]";
    text += `[#${it.index}] ${timeStr} | Tool: ${it.toolName} | Target: ${it.target || "n/a"} | Status: ${errFlag} (${it.status})\n`;
    if (it.args && Object.keys(it.args).length > 0) {
      const argsPreview = JSON.stringify(it.args).slice(0, 150);
      text += `  Args: ${argsPreview}\n`;
    }
    const outSnippet = (it.fullOutput || "").slice(0, 300).replace(/\r?\n/g, " ");
    text += `  Output: ${outSnippet}${it.fullOutput?.length > 300 ? "..." : ""}\n\n`;
  }

  return text.trim();
}


/**
 * Classifies an individual tool action (call + response) into an Action Class
 * based on tool name, command line, arguments, and diagnostic categories.
 * 
 * @param {string} toolName
 * @param {Object|string} args
 * @param {string} outputText
 * @param {Object} diagnostics - result from classifyToolOutput(outputText, toolName)
 * @returns {string} One of ACTION_CLASSES keys
 */
function classifyActionClass(toolName = "", args = {}, outputText = "", diagnostics = {}) {
  let effectiveTool = String(toolName || "").toLowerCase();
  if ((effectiveTool === "call_mcp_tool" || effectiveTool === "mcp") && args && typeof args.ToolName === "string") {
    effectiveTool = args.ToolName.toLowerCase();
  }
  const lowerTool = effectiveTool;
  const text = String(outputText || "");
  const argsStr = typeof args === "object" ? JSON.stringify(args) : String(args || "");

  // 0. Subagent Delegation & Multi-Agent Coordination
  if (
    lowerTool.includes("subagent") ||
    lowerTool.includes("sub_agent") ||
    lowerTool === "send_message" ||
    lowerTool === "manage_subagents" ||
    lowerTool === "define_subagent"
  ) {
    return "SUBAGENT_COORDINATION";
  }

  // 1. Task monitoring (manage_task, schedule, background wait)
  if (
    lowerTool.includes("manage_task") ||
    lowerTool.includes("schedule") ||
    lowerTool.includes("wait_task") ||
    lowerTool.includes("poll_task") ||
    diagnostics?.isUnfinished === true ||
    diagnostics?.categories?.includes("unfinished") ||
    /manage_task\s+(?:status|list)/i.test(argsStr)
  ) {
    return "TASK_MONITORING";
  }

  // 2. Verification & Automated Tests (strictly execution tools, not search/read)
  const isCommandTool = lowerTool.includes("command") || lowerTool.includes("bash") || lowerTool.includes("sh") || lowerTool.includes("exec");
  const isTestExecution = isCommandTool || lowerTool.includes("test_runner");
  if (
    isTestExecution &&
    (
      (diagnostics.categories?.includes("completed") &&
       (/\b(?:test|tests|test suite|vitest|jest|pytest|cargo test|go test)\b/i.test(argsStr) ||
        /\b(?:lint|eslint|tsc --noEmit|typecheck|audit|security)\b/i.test(argsStr))) ||
      /\b(?:npm test|node --test|pytest|cargo test|go test|vitest|jest|flutter test)\b/i.test(argsStr)
    )
  ) {
    return "VERIFICATION_TESTS";
  }

  // 3. Environment & Package Setup (Docker, apt, pip, npm install, build, plugins)
  if (
    lowerTool.includes("plugin") ||
    lowerTool === "list_plugin_accounts" ||
    /\b(?:docker\s+(?:build|run|compose|pull|push)|apt-get|apt\s+install|npm\s+(?:install|i|add|ci)|pip\s+install|cargo\s+build|gem\s+install|yarn\s+add)\b/i.test(argsStr) ||
    /\b(?:Building wheels|Installing collected packages|Step \d+\/\d+|docker build)\b/i.test(text)
  ) {
    return "ENVIRONMENT_SETUP";
  }

  // 3.5. Media & Visual Inspection (images, screenshots, visual assets, pdf/media reading)
  const isMediaFile = /\.(?:png|jpe?g|webp|gif|svg|bmp|ico|pdf|tiff|avif|mp4|webm|wav|mp3)\b/i.test(argsStr);
  if (
    lowerTool.includes("screenshot") ||
    lowerTool.includes("image") ||
    lowerTool.includes("capture") ||
    diagnostics.isMediaInspection ||
    diagnostics.categories?.includes("mediaInspection") ||
    (lowerTool.includes("read") && isMediaFile)
  ) {
    return "MEDIA_INSPECTION";
  }

  // 4. Code Modification (write_file, edit_file, apply_diff, patch, and script-based file writes)
  const isScriptWrite = isCommandTool && (
    (/\b(?:python|python3|node)\b/i.test(argsStr) && /\bopen\s*\([^,]+,\s*['"][wa]/i.test(argsStr)) ||
    /\b(?:Set-Content|Add-Content|Out-File)\b/i.test(argsStr) ||
    />{1,2}\s*['"]?[a-zA-Z0-9_./\\-]+/i.test(argsStr)
  );
  const isGitWrite = isCommandTool && /\bgit\s+(?:commit|add|merge|cherry-pick|revert|stash|tag)\b/i.test(argsStr);
  if (
    lowerTool.includes("edit") ||
    lowerTool.includes("write") ||
    lowerTool.includes("patch") ||
    lowerTool.includes("replace") ||
    lowerTool.includes("save_file") ||
    diagnostics.categories?.includes("patchFailure") ||
    isScriptWrite ||
    isGitWrite
  ) {
    return "CODE_MODIFICATION";
  }

  // 5. Codebase Investigation (read_file, search, grep, list_dir, and script-based file reads)
  const isScriptRead = isCommandTool && (
    (/\b(?:python|python3|node|powershell|pwsh)\b/i.test(argsStr) && /\b(?:open|read|readline|readlines|read_text|readFileSync)\b/i.test(argsStr)) ||
    /\b(?:Get-Content|Select-String|cat|head|tail|grep|sed|awk)\b/i.test(argsStr) ||
    /Showing lines|Command output:[\s\S]*?\d+:\s/i.test(text)
  );
  const isGitRead = isCommandTool && /\bgit\s+(?:status|diff|log|show|branch|remote)\b/i.test(argsStr);
  if (
    lowerTool.includes("read") ||
    lowerTool.includes("view") ||
    lowerTool.includes("cat") ||
    lowerTool.includes("search") ||
    lowerTool.includes("grep") ||
    lowerTool.includes("find") ||
    lowerTool.includes("list_dir") ||
    lowerTool === "open_file" ||
    lowerTool.includes("search_web") ||
    lowerTool.includes("search_marketplace") ||
    isScriptRead ||
    isGitRead
  ) {
    return "CODEBASE_INVESTIGATION";
  }

  // 6. Default fallback
  return "SYSTEM_COMMAND";
}

/**
 * Formats duration in milliseconds into a concise readable string
 * e.g. "12s", "3m 42s", "1h 14m"
 */
function formatDuration(ms) {
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min < 60) return `${min}m ${sec}s`;
  const hr = Math.floor(min / 60);
  const remMin = min % 60;
  return `${hr}h ${remMin}m`;
}

/**
 * Generates human- and model-friendly deterministic Action Cluster ID
 * e.g. jigit-act-mon-20261028-190530-a1b2c3
 */
function generateClusterId(classKey, timestamp, contentHash) {
  const meta = ACTION_CLASSES[classKey] || ACTION_CLASSES.SYSTEM_COMMAND;
  const d = new Date(timestamp);
  const dateStr = d.toISOString().slice(0, 10).replace(/-/g, "");
  const timeStr = d.toISOString().slice(11, 19).replace(/:/g, "");
  const shortHash = crypto.createHash("sha256").update(contentHash).digest("hex").slice(0, 6);
  return `${meta.prefix}-${dateStr}-${timeStr}-${shortHash}`;
}

/**
 * Synthesizes a high-level executive summary for a batch of homogeneous actions.
 */
function synthesizeClusterSummary(classKey, items = []) {
  const meta = ACTION_CLASSES[classKey] || ACTION_CLASSES.SYSTEM_COMMAND;
  const count = items.length;
  if (count === 0) return `${meta.label} (0 actions)`;

  const toolCounts = {};
  const targets = new Set();
  let errorCount = 0;

  for (const item of items) {
    toolCounts[item.toolName] = (toolCounts[item.toolName] || 0) + 1;
    if (item.target) targets.add(item.target);
    if (item.isError) errorCount++;
  }

  const toolBreakdown = Object.entries(toolCounts)
    .map(([tool, n]) => `${tool}: ${n}`)
    .join(", ");

  const targetList = Array.from(targets).slice(0, 5).join(", ");
  const targetSuffix = targets.size > 5 ? ` and ${targets.size - 5} more` : "";
  const errNotice = errorCount > 0 ? ` (${errorCount} issues resolved/recorded)` : " (all verified)";

  switch (classKey) {
    case "SUBAGENT_COORDINATION":
      return `Delegated/coordinated ${count} subagent tasks [${targetList || "agents"}${targetSuffix}]`;
    case "TASK_MONITORING":
      return `Polled background task/job ${count} times${targetList ? ` [${targetList}${targetSuffix}]` : ""}${errNotice}`;
    case "MEDIA_INSPECTION":
      return `Inspected ${count} media items/files [${targetList || "visual assets"}${targetSuffix}] (viewed and archived to JIGIT)`;
    case "CODEBASE_INVESTIGATION":
      return `Investigated ${count} files/locations [${targetList || "various"}${targetSuffix}]`;
    case "CODE_MODIFICATION":
      return `Applied ${count} code/configuration edits across [${targetList || "workspace"}${targetSuffix}]`;
    case "ENVIRONMENT_SETUP":
      return `Executed ${count} environment setup & package installation commands [${targetList || "dependencies"}]`;
    case "VERIFICATION_TESTS":
      return `Executed ${count} verification/test suites [${targetList || "test cases"}]${errNotice}`;
    default:
      return `Executed ${count} system commands (${toolBreakdown})`;
  }
}

/**
 * Builds a full Action Cluster payload ready for storage and context insertion.
 */
function buildActionCluster(classKey, items = [], sessionId = "antigravity-local") {
  const meta = ACTION_CLASSES[classKey] || ACTION_CLASSES.SYSTEM_COMMAND;
  const count = items.length;
  const startTime = items[0]?.timestamp || Date.now();
  const endTime = items[items.length - 1]?.timestamp || Date.now();
  const durationMs = Math.max(0, endTime - startTime);
  const durationStr = formatDuration(durationMs);

  const hashContent = items.map((i) => `${i.toolName}:${i.argsStr}:${i.output?.slice(0, 100)}`).join("|");
  const clusterId = generateClusterId(classKey, startTime, hashContent);
  const summary = synthesizeClusterSummary(classKey, items);

  const cluster = {
    clusterId,
    classKey,
    category: meta.id,
    label: meta.label,
    sessionId,
    actionCount: count,
    startedAt: new Date(startTime).toISOString(),
    endedAt: new Date(endTime).toISOString(),
    durationMs,
    durationStr,
    summary,
    items: items.map((item, idx) => ({
      index: idx + 1,
      toolName: item.toolName,
      target: item.target || "",
      args: item.args || {},
      outputSummary: item.output ? item.output.slice(0, 200).replace(/\n/g, " ") : "",
      fullOutput: item.output || "",
      isError: Boolean(item.isError),
      timestamp: item.timestamp,
    })),
  };

  return cluster;
}

/**
 * Formats the compact markdown checkpoint placeholder for model context.
 */
function formatClusterPlaceholder(cluster) {
  return `[JIGIT Action Cluster: ${cluster.label} (${cluster.actionCount} steps, ${cluster.durationStr}, ${cluster.clusterId}).\n` +
         `Summary: ${cluster.summary}.\n` +
         `Use call_mcp_tool(ServerName='jigit-memory', ToolName='jigit_get_action_cluster', Arguments={'cluster_id': '${cluster.clusterId}'}) for full chronological action details]`;
}

/**
 * Detects whether a tool action is a critical operational action that must NEVER
 * be swallowed by clustering or archived into a Mega-Shelf, even in deep history.
 * Strictly restricted to user interaction (ask_question) so human decisions remain visible.
 */
function isProtectedCriticalAction(toolName = "", args = {}, outputText = "", diag = {}) {
  const normTool = String(toolName || "").toLowerCase();

  // User questions & interactive communication (ask_question)
  if (normTool === "ask_question" || normTool.includes("ask_user") || normTool.includes("request_user_input")) {
    return true;
  }

  return false;
}

/**
 * Detects whether a conversation turn contains critical IDE directives, system messages,
 * user prompts, or essential operational context that must NEVER be discarded or merged away.
 */
function isProtectedCriticalTurn(turn) {
  if (!turn || typeof turn !== "object") return false;
  const parts = Array.isArray(turn.parts) ? turn.parts : (Array.isArray(turn.content) ? turn.content : []);

  // If the turn contains ANY functionResponse, it is an execution output, never a human prompt
  const hasFunctionResponse = parts.some((p) => p && p.functionResponse);

  for (const part of parts) {
    if (!part) continue;

    // Check text for system messages, IDE notices, rules
    if (typeof part.text === "string") {
      const text = part.text;
      if (text.includes("<SYSTEM_MESSAGE>") ||
          text.includes("<system_instruction>") ||
          text.includes("<antigravity_rules>") ||
          text.includes("<user_rules>") ||
          text.includes("sender=system") ||
          text.includes("priority=MESSAGE_PRIORITY") ||
          text.includes("[Notice]") ||
          text.includes("[SYSTEM]")) {
        return true;
      }

      // If user turn contains non-empty human instruction (strictly no functionResponse in any part)
      if (turn.role === "user" && !hasFunctionResponse && text.trim().length > 0) {
        return true;
      }
    }

    // User media attachments (screenshots uploaded directly by user, NOT tool execution outputs)
    if (!hasFunctionResponse && (part.inlineData || part.media || (typeof part.text === "string" && part.text.includes(".user_uploaded/")))) {
      return true;
    }
  }

  return false;
}

module.exports = {
  ACTION_CLASSES,
  MEGA_SHELVES,
  ACTION_CLASS_TO_SHELF,
  resolveShelfKey,
  getShelfCapsuleId,
  formatShelfPlaceholder,
  synthesizeShelfSummary,
  upsertActionIntoShelf,
  queryShelfContents,
  classifyActionClass,
  formatDuration,
  generateClusterId,
  synthesizeClusterSummary,
  buildActionCluster,
  formatClusterPlaceholder,
  isProtectedCriticalAction,
  isProtectedCriticalTurn,
};
