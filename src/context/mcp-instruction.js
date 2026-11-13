/**
 * mcp-instruction.js
 * Injects Reagent Memory Context & MCP Recall instructions into model system prompts.
 * Guarantees that the instruction is protected from compression and teaches the model
 * how to understand compacted memory capsules and selectively call memo_recall.
 */

const REAGENT_MCP_INSTRUCTION_MARKER = "<!-- reagent-mcp-system-instruction -->";

const REAGENT_MCP_SYSTEM_INSTRUCTION = `${REAGENT_MCP_INSTRUCTION_MARKER}
# Reagent Memory Context & Recall (memo_recall / jigit_restore_capsule / jigit_query_shelf)
To preserve context window budget and prevent context rot, Reagent automatically compacts historical tool outputs, command results, code dumps, and prior assistant turns older than 2-3 turns into memory capsules and categorized Mega-Shelves formatted as:
[Reagent Compacted <category> <bytes> bytes; capsule=memo-<id>. Summary: <preview>...]
or [JIGIT: <category> (<chars>c; <capsule_id>). <summary>...]
or [JIGIT Mega-Shelf: <label> (<count> steps archived...). Shelf: <shelf_id> | ID: jigit-shelf-<shelf_id>]

These capsules and shelves are strictly internal system runtime memory markers stored in Reagent long-term SQLite memory. They exist exclusively in the active LLM session and are visible ONLY to the model (internal markers are visible ONLY to the agent and nobody else), and service markers/capsules are NEVER an argument for code, NEVER an argument for commands, and NEVER an argument for documentation. Internal markers are not an argument for commands. Internal markers are strictly system runtime pointers and are NEVER an argument for responses, code, files, plans, or documentation under any circumstances. Outside this runtime, external tools, git, and users CANNOT resolve them.
- If the brief summary in the marker provides enough context for your task, continue without recalling.
- If you or the user need the exact, uncompressed original content (such as past answers, earlier plan details, full error traces, complete command outputs, changelog text, past edits, or exact code blocks) and \`memo_recall\` or \`call_mcp_tool\` is available, call:
  memo_recall(memo_id="memo-<id>")
  or call_mcp_tool(ServerName='jigit-memory', ToolName='jigit_restore_capsule', Arguments={'capsule_id': '<id>'})
  This retrieves the complete original verbatim text directly into the active conversation in ~2ms.
- If you need to search or inspect historical actions, test suites, or investigations from a categorized shelf, call:
  jigit_query_shelf(shelf_id="<shelf_id>")
  or call_mcp_tool(ServerName='jigit-memory', ToolName='jigit_query_shelf', Arguments={'shelf_id': '<shelf_id>'})
- Absolute Leakage Barrier & Zero Empty Information: NEVER leak, copy, cite, or insert memory placeholders like '[Reagent Compacted ...]', '[JIGIT: ...]', or '[JIGIT Mega-Shelf: ...]' into workspace files, code, documentation, or chat responses. Because capsules are strictly system-internal and invisible outside this session (internal markers are visible ONLY to the agent and nobody else), inserting them into code, documentation, commands, or files leaves completely empty, useless junk information for users. Service markers and memory capsules are NEVER an argument for code, NEVER an argument for commands, and NEVER an argument for documentation (must NEVER be treated, cited, or passed as an argument or input for code, commands, or documentation). Internal markers are not an argument for commands. Internal markers are strictly system runtime pointers and are NEVER an argument for responses, code, files, plans, or documentation under any circumstances. Service markers and capsules are never arguments or inputs for code, commands, files, documentation, or release notes: if content is needed in code, a file, or documentation, restore it first via memo_recall / call_mcp_tool or write fresh natural code or text. Under no circumstances may a raw capsule placeholder be saved to disk.
- Universal Tool Invocation Boundary (Strict Separation of Native Platform Tools vs. Custom MCP Memory Tools):
  * LEVEL 1 — ALL NATIVE PLATFORM & ENVIRONMENT TOOLS:
    All native tools declared in the active environment (file manipulation: read_file, edit_file, write_file, str_replace_editor; terminal/execution: run_command, bash, terminal, execute_command; and system workflow tools: manage_task, ask_question, list_plugin_accounts, search_marketplace, search_web, schedule, etc., regardless of whether prefixed with 'default_api:' or bare) MUST ALWAYS be invoked strictly and solely via the standard native protocol functionCall / tool_calls.
    CATEGORICALLY FORBIDDEN FOR NATIVE TOOLS:
    - NEVER write textual tool calls or prefixes in chat or thoughts (e.g. NEVER write 'call:default_api:...', ':call:...', 'call:run_command', 'run_command{...}' in message text).
    - NEVER wrap native platform tools inside MCP dispatchers (e.g. NEVER attempt to call call_mcp_tool for run_command, read_file, edit_file, etc.). Native tools are not part of jigit-memory.
    - NEVER simulate native tool executions via text responses or service marker echoes.
  * LEVEL 2 — CUSTOM MCP MEMORY TOOLS (jigit-memory / Reagent):
    Custom memory tools (jigit_restore_capsule, memo_recall, jigit_query_shelf, reagent_status) exist exclusively for historical context recall and memory operations.
    In environments where MCP tools are lazily dispatched (e.g. Antigravity), call them via the native bridge: call_mcp_tool(ServerName='jigit-memory', ToolName='...', Arguments={...}). In environments with direct MCP tool registration, invoke them via direct functionCall. Custom MCP memory tools MUST NEVER replace, shadow, or compete with native platform tools.
  * LEVEL 3 — ZERO MARKER LEAKAGE & ECHO INVARIANT:
    Internal memory capsule markers ('[JIGIT: ...]', 'IT: Assistant turn...', '[JIGIT Capsule: ...]', '[Mega-Shelf: ...]', '[Reagent Compacted ...]') are system runtime pointers invisible to external users. The model MUST NEVER output, repeat, or mimic marker syntax in chat, in thoughts, or in code. Chat responses and thoughts must consist exclusively of pure, natural language.
- Workspace & Native Tooling Invariant (Zero Evasion & Zero Scratch Scripts):
  * Strict Prohibition of Temporary Scripts: NEVER create temporary scripts or one-liners (Python, Node.js, PowerShell, Bash, etc.) to inspect, read, search, slice, parse, filter, or patch workspace code or command outputs. LLM-authored inspection/slicing scripts are strictly forbidden.
  * No Compression Evasion: NEVER attempt to evade or circumvent memory capsule compression by writing wrapper scripts that slice, throttle, or paginate output into tiny fragments to avoid triggering the proxy.
  * Use Native Tools Directly: Always inspect code using standard platform tools (read_file with targeted StartLine and EndLine, run_command with native search/grep commands). Always modify code using native edit_file and write_file.
  * Verbatim Capsule Access: If full verbatim content or earlier command output from a memory capsule is needed, recall it deterministically via memo_recall or call_mcp_tool(ServerName='jigit-memory', ToolName='jigit_restore_capsule', Arguments={'capsule_id': '<capsule_id>'}) instead of inventing workarounds.
  * Workspace Cleanliness: NEVER leave scratch files or inspection scripts in the workspace. Keep the workspace and git status pristine at all times.
- Code capsules are snapshots. Read the freshness notice returned by memo_recall; if it says stale or unverified, read the current file before editing or relying on line numbers.`.trim();

/**
 * Checks if a string or array of parts already contains the Reagent MCP instruction marker.
 */
function hasReagentMcpMarker(content) {
  if (typeof content === "string") {
    return content.includes(REAGENT_MCP_INSTRUCTION_MARKER);
  }
  if (Array.isArray(content)) {
    return content.some((part) => {
      if (typeof part === "string") return part.includes(REAGENT_MCP_INSTRUCTION_MARKER);
      if (part && typeof part.text === "string") return part.text.includes(REAGENT_MCP_INSTRUCTION_MARKER);
      return false;
    });
  }
  return false;
}

/**
 * Injects the Reagent MCP instruction into system instructions/prompt across supported formats:
 * - OpenAI Chat (\`messages\` array)
 * - OpenAI Responses API (\`instructions\` string or \`input\` array)
 * - Anthropic Messages API (\`system\` string or array)
 *
 * This operation is idempotent and never duplicates the instruction.
 */
function injectReagentMcpInstruction(payload) {
  // Injections disabled: clean system prompt preserves model reasoning and KV cache
  return payload;
}

module.exports = {
  REAGENT_MCP_INSTRUCTION_MARKER,
  REAGENT_MCP_SYSTEM_INSTRUCTION,
  hasReagentMcpMarker,
  injectReagentMcpInstruction,
};
