/**
 * CLI Noise Stripper for Reagent Antigravity
 * Детерминированная очистка платформенного мусора в терминальных выводах (run_command):
 * - Баннеры обновлений npm/pip
 * - Предупреждения устаревания библиотек (npm WARN deprecated)
 * - Списки десятков успешных тестов (✔ test_name), если весь сьют успешен и нет ни одной ошибки.
 * 
 * ВАЖНО: Трассировки ошибок, AssertionError, падения тестов (✖, FAIL) и логи упавших шагов
 * сохраняются строго нетронутыми для диагностики агентом.
 */

function cleanCliNoise(text, commandLine = "") {
  if (typeof text !== "string" || text.length < 20) return text;

  let cleaned = text;

  // 1. Очистка баннеров npm notice
  cleaned = cleaned.replace(/npm notice[\s\S]*?(?:To update run:[^\n]*|npm notice\s*)/gi, "");
  cleaned = cleaned.replace(/^npm notice.*$/gim, "");

  // 2. Очистка npm WARN deprecated и npm WARN
  cleaned = cleaned.replace(/^npm WARN.*$/gim, "");

  // 3. Очистка pip notice об обновлении
  cleaned = cleaned.replace(/\[notice\]\s+A new release of pip is available:[\s\S]*?To update, run:[^\n]*/gi, "");
  cleaned = cleaned.replace(/^\[notice\]\s+.*$/gim, "");

  // 4. Очистка успешных тест-ранов при отсутствии ошибок
  const hasError = /✖|\bAssertionError\b|\bTraceback\b|\bException\b/i.test(cleaned);
  const hasFailStatus = /\bfail(?:ed|ures?)?\s*(?::\s*|\s+)[1-9]\d*/i.test(cleaned);
  const hasFailWord = /\bFAIL\b/.test(cleaned) && !/\bfail\s+0\b/i.test(cleaned);
  const hasFailure = hasError || hasFailStatus || hasFailWord;

  const isTestOutput = /ℹ\s+tests|tests\s+\d+|passed\s+in|\bpass\s+\d+|\bpassed\b/i.test(cleaned) ||
                       /(?:npm\s+test|node\s+--test|pytest|jest|vitest|cargo\s+test)/i.test(commandLine);

  if (!hasFailure && isTestOutput) {
    const lines = cleaned.split(/\r?\n/);
    const filteredLines = lines.filter((line) => {
      const trimmed = line.trim();
      // Вырезаем строки отдельных успешных тестов
      if (trimmed.startsWith("✔ ")) return false;
      if (trimmed.startsWith("ok ") && /\d+\s+-/.test(trimmed)) return false;
      if (/^PASS\s+.*(?:\.js|\.ts|\.py|\.rs)/.test(trimmed)) return false;
      return true;
    });
    cleaned = filteredLines.join("\n");
  }

  // 5. Дедупликация пустых строк
  cleaned = cleaned.replace(/\n{3,}/g, "\n\n").trim();

  return cleaned;
}

module.exports = {
  cleanCliNoise,
};
