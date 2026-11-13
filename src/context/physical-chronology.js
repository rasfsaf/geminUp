/**
 * physical-chronology.js
 * Модуль-определитель дельты по физическому добавлению элементов в контекст.
 * 
 * Назначение:
 * Выстраивает сквозную хронологическую цепочку всех физических сущностей (блоков),
 * поступивших в контекст диалога:
 *   - 'reasoning' (thought / CoT / thinking)
 *   - 'action_call' (functionCall)
 *   - 'action_response' (functionResponse)
 *   - 'assistant_text' (текстовые комментарии модели)
 *   - 'user_text' (промпты пользователя / системы)
 * 
 * Вычисляет абсолютную дельту (удаленность от конца контекста) по физическому порядку:
 * delta = 0  -> самое последнее физическое действие / мысль
 * delta = 1  -> предпоследнее физическое действие / мысль
 * delta >= 2 -> элементы за пределами активного 2-шагового волнореза (подлежат зачистке / капсулированию)
 */

/**
 * Анализирует массив ходов (turns) и размечает каждый внутренний part
 * точной физической дельтой и типом сущности.
 * 
 * @param {Array} turns Массив ходов Gemini contents
 * @returns {{
 *   entities: Array<{ index: number, delta: number, type: string, turnIndex: number, part: Object, turn: Object }>,
 *   totalPhysicalEntities: number,
 *   reasoningCount: number,
 *   actionCount: number
 * }}
 */
function analyzePhysicalChronology(turns = []) {
  if (!Array.isArray(turns) || turns.length === 0) {
    return {
      entities: [],
      totalPhysicalEntities: 0,
      reasoningCount: 0,
      actionCount: 0,
    };
  }

  const physicalEntities = [];
  let reasoningCount = 0;
  let actionCount = 0;

  turns.forEach((turn, turnIdx) => {
    if (!turn) return;
    const parts = Array.isArray(turn.parts) ? turn.parts : (Array.isArray(turn.content) ? turn.content : []);
    const role = turn.role || "unknown";

    parts.forEach((part, partIdx) => {
      if (!part) return;

      // 1. Физический блок рассуждений (CoT / thought)
      const isReasoning = Boolean(
        part.thought === true ||
        part.type === "thinking" ||
        part.type === "thought" ||
        part.role === "reasoning" ||
        (typeof part.text === "string" && (
          part.text.startsWith("<think>") ||
          part.text.startsWith("<thinking>") ||
          part.text.startsWith("<thought>")
        ))
      );

      if (isReasoning) {
        reasoningCount++;
        physicalEntities.push({
          type: "reasoning",
          turnIndex: turnIdx,
          partIndex: partIdx,
          role,
          part,
          turn,
        });
        return;
      }

      // 2. Вызов инструмента (functionCall)
      if (part.functionCall) {
        actionCount++;
        physicalEntities.push({
          type: "action_call",
          turnIndex: turnIdx,
          partIndex: partIdx,
          role,
          toolName: part.functionCall.name || "tool",
          part,
          turn,
        });
        return;
      }

      // 3. Результат выполнения инструмента (functionResponse)
      if (part.functionResponse) {
        physicalEntities.push({
          type: "action_response",
          turnIndex: turnIdx,
          partIndex: partIdx,
          role,
          toolName: part.functionResponse.name || "tool",
          part,
          turn,
        });
        return;
      }

      // 4. Текстовые сообщения
      if (typeof part.text === "string" && part.text.length > 0) {
        physicalEntities.push({
          type: role === "user" ? "user_text" : "assistant_text",
          turnIndex: turnIdx,
          partIndex: partIdx,
          role,
          part,
          turn,
        });
      }
    });
  });

  const total = physicalEntities.length;

  // Разметка дельты от конца: 0 = самый свежий физический элемент
  physicalEntities.forEach((item, seq) => {
    const delta = (total - 1) - seq;
    item.index = seq;
    item.delta = delta;
    if (item.part && typeof item.part === "object") {
      try {
        Object.defineProperty(item.part, "__physicalDelta", {
          value: delta,
          enumerable: false,
          configurable: true,
          writable: true,
        });
        Object.defineProperty(item.part, "__physicalType", {
          value: item.type,
          enumerable: false,
          configurable: true,
          writable: true,
        });
      } catch {
        item.part.__physicalDelta = delta;
        item.part.__physicalType = item.type;
      }
    }
  });

  return {
    entities: physicalEntities,
    totalPhysicalEntities: total,
    reasoningCount,
    actionCount,
  };
}

/**
 * Проверяет, находится ли блок рассуждений (thought/CoT) в пределах допустимого волнореза.
 * По правилу 2 ходов: сохраняются ТОЛЬКО блоки с физической дельтой < liveBuffer.
 * Все блоки со старой физической дельтой (>= liveBuffer) вырезаются без остатка.
 * 
 * @param {Object} part Часть хода
 * @param {number} liveBuffer Буфер живых ходов (по умолчанию 2)
 * @returns {boolean} true если блок рассуждения устарел и должен быть удален
 */
function isExpiredReasoningByPhysicalDelta(part, liveBuffer = 2) {
  if (!part) return false;
  const isReasoning = Boolean(
    part.thought === true ||
    part.type === "thinking" ||
    part.type === "thought" ||
    part.role === "reasoning" ||
    (typeof part.text === "string" && (
      part.text.startsWith("<think>") ||
      part.text.startsWith("<thinking>") ||
      part.text.startsWith("<thought>")
    ))
  );
  if (!isReasoning) return false;

  // Если дельта размечена, ориентируемся на неё
  if (typeof part.__physicalDelta === "number") {
    return part.__physicalDelta >= liveBuffer;
  }
  // По умолчанию старые рассуждения без разметки вырезаются
  return true;
}

module.exports = {
  analyzePhysicalChronology,
  annotatePhysicalChronology: analyzePhysicalChronology,
  isExpiredReasoningByPhysicalDelta,
};
