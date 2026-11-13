"use strict";

const crypto = require("node:crypto");
const path = require("node:path");

function getToolCallId(item) {
  return item?.call_id || item?.tool_call_id || item?.tool_use_id || item?.id || null;
}

function getToolName(item) {
  return item?.function?.name || item?.name || "";
}

function isToolOutput(item) {
  return ["function_call_output", "custom_tool_call_output", "tool_call_output", "function_output", "tool_result"].includes(item?.type) ||
    item?.role === "tool" || item?.role === "function" || Boolean(item?.tool_call_id);
}

function normalizeCodePath(value) {
  if (typeof value !== "string") return null;
  const raw = value.trim().replace(/\\/g, "/");
  if (!raw || raw.includes("\0") || /[\r\n$`*?{}|;&<>]/.test(raw)) return null;
  const normalized = path.posix.normalize(raw);
  if (normalized === ".") return null;
  // Windows paths are case-insensitive; POSIX paths may not be.
  return /^[a-z]:\//i.test(normalized) ? normalized.toLowerCase() : normalized;
}

function sameCodePath(left, right) {
  const a = normalizeCodePath(left);
  const b = normalizeCodePath(right);
  return Boolean(a && b && a === b);
}

function parseArguments(call) {
  const raw = call?.function?.arguments ?? call?.arguments ?? call?.input;
  if (raw && typeof raw === "object") return raw;
  if (typeof raw !== "string") return {};
  try { return JSON.parse(raw); } catch { return { command: raw }; }
}

function pathsFromPatch(text) {
  if (typeof text !== "string") return [];
  const paths = [];
  for (const line of text.split(/\r?\n/)) {
    const diff = line.match(/^diff --git a\/(.+) b\/(.+)$/) ||
      line.match(/^diff --git "a\/(.+)" "b\/(.+)"$/);
    if (diff) {
      paths.push(...[diff[1], diff[2]].map(normalizeCodePath).filter(Boolean));
      continue;
    }
    let match = line.match(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/);
    if (!match) match = line.match(/^\*\*\* Move to: (.+)$/);
    if (!match) match = line.match(/^--- a\/(.+)$/);
    if (!match) match = line.match(/^\+\+\+ b\/(.+)$/);
    if (!match) match = line.match(/^rename (?:from|to) (.+)$/);
    if (match) {
      const path = normalizeCodePath(match[1]);
      if (path) paths.push(path);
    }
  }
  return [...new Set(paths)];
}

function shellTokens(command) {
  const tokens = [];
  // Preserve POSIX backslash-escaped spaces before splitting shell words.
  const escapedSpaces = command.replace(/\\ /g, "\u0001");
  for (const match of escapedSpaces.matchAll(/'[^']*'|"(?:[^"\\]|\\.)*"|\S+/g)) {
    const token = match[0];
    const unquoted = /^['"]/.test(token) && token.at(-1) === token[0] ? token.slice(1, -1) : token;
    tokens.push(unquoted.replace(/\u0001/g, " "));
  }
  return tokens;
}

function shellPath(token) {
  if (!token || /[$`*?{}|;&<>]/.test(token)) return null;
  return normalizeCodePath(token);
}

function describeShellCommand(command) {
  const patchPaths = pathsFromPatch(command);
  if (patchPaths.length && /(?:apply_patch|git\s+apply)/i.test(command)) return { kind: "edit", paths: patchPaths };
  const tokens = shellTokens(command);
  const verb = tokens[0]?.toLowerCase();
  if (!verb) return { kind: "other", paths: [] };
  if ((verb === "sed" || verb === "perl") && tokens.some((token) => /^-[a-z]*i[a-z]*$/i.test(token))) {
    const target = shellPath(tokens.at(-1));
    return target ? { kind: "edit", paths: [target] } : { kind: "other", paths: [] };
  }
  if (["cat", "type", "get-content", "head", "tail", "nl"].includes(verb) ||
      (verb === "sed" && tokens.includes("-n"))) {
    const target = shellPath(tokens.at(-1));
    return target ? { kind: "read", paths: [target] } : { kind: "other", paths: [] };
  }
  if (/\b(?:python|python3|node)\b/i.test(command)) {
    const pyWriteMatch = command.match(/open\s*\(\s*['"]([^'"]+)['"]\s*,\s*['"][wa]/i);
    if (pyWriteMatch) {
      const target = shellPath(pyWriteMatch[1]);
      if (target) return { kind: "edit", paths: [target] };
    }
    const pyReadMatch = command.match(/open\s*\(\s*['"]([^'"]+)['"]/i);
    if (pyReadMatch) {
      const target = shellPath(pyReadMatch[1]);
      if (target) return { kind: "read", paths: [target] };
    }
  }
  const gcMatch = command.match(/(?:Get-Content|Select-String|gc)\s+(?:-Path\s+)?['"]?([^'"\s;&|]+)['"]?/i);
  if (gcMatch) {
    const target = shellPath(gcMatch[1]);
    if (target) return { kind: "read", paths: [target] };
  }
  if (["tee", "mv", "cp", "rm", "touch"].includes(verb)) {
    const targets = verb === "mv" ? tokens.slice(-2) : verb === "rm" || verb === "touch" ? tokens.slice(1) : [tokens.at(-1)];
    const paths = targets.map(shellPath).filter(Boolean);
    return paths.length === targets.length ? { kind: "edit", paths } : { kind: "other", paths: [] };
  }
  const redirect = command.match(/(?:^|\s)>{1,2}\s*('([^']+)'|"([^"]+)"|([^\s;&|]+))\s*$/);
  const redirectedPath = redirect && shellPath(redirect[2] || redirect[3] || redirect[4]);
  return redirectedPath ? { kind: "edit", paths: [redirectedPath] } : { kind: "other", paths: [] };
}

function pathsFromArgs(args) {
  const paths = [];
  for (const key of ["path", "file_path", "filepath", "target_file", "filename", "file"]) {
    const path = normalizeCodePath(args?.[key]);
    if (path) paths.push(path);
  }
  for (const key of ["patch", "diff", "input", "content", "command", "cmd"]) {
    paths.push(...pathsFromPatch(args?.[key]));
  }
  return [...new Set(paths)];
}

function callsIn(item) {
  const calls = [];
  if (item?.type === "function_call" || item?.type === "custom_tool_call" || item?.type === "tool_use") calls.push(item);
  if (Array.isArray(item?.tool_calls)) calls.push(...item.tool_calls);
  if (Array.isArray(item?.content)) calls.push(...item.content.filter((part) => part?.type === "tool_use"));
  return calls;
}

function outputsIn(item) {
  const results = [];
  if (isToolOutput(item) && !Array.isArray(item?.content)) results.push({ id: getToolCallId(item), value: item });
  if (Array.isArray(item?.content)) {
    for (const part of item.content) {
      if (["tool_result", "tool_call_output", "function_output"].includes(part?.type)) {
        results.push({ id: part.tool_use_id || part.tool_call_id, value: part });
      }
    }
  }
  return results;
}

function isFailedResult(result) {
  if (result?.is_error === true || result?.isError === true) return true;
  const exitCode = result?.exit_code ?? result?.exitCode ?? result?.structuredContent?.exit_code ?? result?.structuredContent?.exitCode;
  if (typeof exitCode === "number" && exitCode !== 0) return true;
  const content = result?.content;
  const contentText = Array.isArray(content)
    ? content.map((part) => typeof part === "string" ? part : part?.text || "").join("\n")
    : typeof content === "string" ? content : "";
  const text = `${result?.output ?? ""}\n${contentText}`;
  return /(?:^|\n)(?:error:|patch rejected|failed to apply|exit code: [1-9])/i.test(text) ||
    /\]\s*Result:\s*(?:error|failed|patch rejected)/i.test(text);
}

function describeCall(call) {
  const name = String(getToolName(call) || "").toLowerCase();
  const args = parseArguments(call);
  const paths = pathsFromArgs(args);
  const command = String(args.command ?? args.cmd ?? "");
  if (/(?:read_file|view_file|open_file)/.test(name)) return { kind: "read", paths };
  if (/(?:edit|write|patch|replace|str_replace|create_file|notebookeditcell|apply_diff)/.test(name)) {
    return { kind: "edit", paths };
  }
  if (/(?:exec|shell|terminal|execute_command|run_command)/.test(name)) {
    return describeShellCommand(command);
  }
  return { kind: "other", paths: [] };
}

function collectCodeEvents(items) {
  const pending = new Map();
  const events = [];
  if (!Array.isArray(items)) return events;
  for (const [index, item] of items.entries()) {
    // Cline/Roo encode tool results as user text instead of call IDs.
    const pseudo = typeof item?.content === "string" && item?.role === "user"
      ? item.content.match(/^\[(write_to_file|replace_in_file|apply_diff|edit_file) for ['"]([^'"]+)['"]\]\s*Result:/i)
      : null;
    if (pseudo && !isFailedResult(item)) {
      const codePath = normalizeCodePath(pseudo[2]);
      if (codePath) {
        const eventId = crypto.createHash("sha256").update(`${index}\0${item.content}`).digest("hex");
        events.push({ id: eventId, kind: "edit", paths: [codePath], eventId });
      }
    }
    for (const call of callsIn(item)) {
      const id = getToolCallId(call);
      if (id) pending.set(id, { id, ...describeCall(call) });
    }
    for (const result of outputsIn(item)) {
      const call = pending.get(result.id);
      if (!call || call.kind === "other") continue;
      pending.delete(result.id);
      if (isFailedResult(result.value)) continue;
      if (call.kind === "edit" && call.paths.length === 0) continue;
      const eventId = call.id || crypto.createHash("sha256").update(JSON.stringify(result.value)).digest("hex");
      events.push({ ...call, eventId });
    }
  }
  return events;
}

function codeSnapshotId(sessionId, path, readId, content) {
  const hash = crypto.createHash("sha256").update(`${sessionId}\0${path}\0${readId}\0${content}`).digest("hex").slice(0, 32);
  return `memo-${hash}`;
}

module.exports = { normalizeCodePath, sameCodePath, pathsFromPatch, describeCall, collectCodeEvents, codeSnapshotId };
