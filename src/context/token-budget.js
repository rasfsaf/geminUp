const KIB = 1024;
const CONSERVATIVE_BYTES_PER_TOKEN = 2.2;
const DEFAULT_PROTOCOL_RESERVE_RATIO = 0.125;
const MIN_TARGET_BYTES = 32 * KIB;

function contextBytePolicyFromTargetKiB(targetKiB, options = {}) {
  const target = Number(targetKiB);
  const reserveRatio = Number(options.reserveRatio ?? DEFAULT_PROTOCOL_RESERVE_RATIO);
  if (!Number.isSafeInteger(target) || target * KIB < MIN_TARGET_BYTES) {
    throw new Error('Target KiB должен оставлять не меньше 32 KiB');
  }
  if (!Number.isFinite(reserveRatio) || reserveRatio <= 0 || reserveRatio >= 1) {
    throw new Error('reserveRatio должен быть числом между 0 и 1');
  }
  let promptBudgetKiB = Math.ceil(target / (1 - reserveRatio));
  while (promptBudgetKiB - Math.ceil(promptBudgetKiB * reserveRatio) < target) {
    promptBudgetKiB += 1;
  }
  while (promptBudgetKiB - Math.ceil(promptBudgetKiB * reserveRatio) > target) {
    promptBudgetKiB -= 1;
  }
  const protocolReserveKiB = Math.ceil(promptBudgetKiB * reserveRatio);
  const promptBudgetBytes = promptBudgetKiB * KIB;
  const protocolReserveBytes = protocolReserveKiB * KIB;
  return { promptBudgetBytes, protocolReserveBytes, targetBytes: promptBudgetBytes - protocolReserveBytes };
}

// Золотой стандарт Reagent: 200 KiB чистыми (204,800 байт)
// promptBudgetBytes = 234,496, protocolReserveBytes = 29,696
const REAGENT_200K_POLICY = contextBytePolicyFromTargetKiB(200);

// Средний эмпирический коэффициент (смешанный код/JSON/промпты): ~3.7 байта на токен (200 KiB = ~55.3k токенов)
// Фиксированная стоимость одного изображения при подсчёте токенов.
// Base64-данные картинки НЕ должны тарифицироваться как текст (bytes/4),
// иначе один скриншот «весит» сотни тысяч токенов. Реальная цена vision-токенов
// у провайдеров зависит от разрешения и обычно составляет сотни–тысячи токенов,
// поэтому используем безопасный фиксированный верхний лимит.
const IMAGE_TOKEN_COST = 12_000;

const BYTES_PER_TOKEN = 4;

function bytesToTokens(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n / BYTES_PER_TOKEN);
}

function tokensFromBytesWithImages({ bytes = 0, imageBytes = 0, imageCount = 0 } = {}) {
  const total = Number(bytes);
  if (!Number.isFinite(total) || total <= 0) return 0;
  const imgBytes = Number(imageBytes);
  const imgCount = Number(imageCount);
  const safeImageBytes = Number.isFinite(imgBytes) && imgBytes > 0 ? Math.min(imgBytes, total) : 0;
  const safeImageCount = Number.isFinite(imgCount) && imgCount > 0 ? Math.floor(imgCount) : 0;
  const textTokens = bytesToTokens(total - safeImageBytes);
  const imageTokens = safeImageCount * IMAGE_TOKEN_COST;
  return textTokens + imageTokens;
}

function measureImageUsage(value) {
  const usage = { imageBytes: 0, imageCount: 0 };

  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }

    const isImage = node.type === "image" || node.type === "image_url" || node.type === "input_image"
      || Object.prototype.hasOwnProperty.call(node, "image_url");
    if (isImage) {
      usage.imageCount += 1;
      const imagePayload = typeof node.image_url === "string"
        ? node.image_url
        : node.image_url?.url || node.source?.data || node.data || node.url || "";
      if (typeof imagePayload === "string" && !/^https?:\/\//i.test(imagePayload)) {
        usage.imageBytes += Buffer.byteLength(imagePayload, "utf8");
      }
      return;
    }

    Object.values(node).forEach(visit);
  };

  visit(value);
  return usage;
}

function tokensForPayloadBytes(bytes, payload) {
  return tokensFromBytesWithImages({ bytes, ...measureImageUsage(payload) });
}

module.exports = {
  KIB,
  CONSERVATIVE_BYTES_PER_TOKEN,
  DEFAULT_PROTOCOL_RESERVE_RATIO,
  IMAGE_TOKEN_COST,
  REAGENT_200K_POLICY,
  measureImageUsage,
  tokensForPayloadBytes,
  tokensFromBytesWithImages,
  BYTES_PER_TOKEN,
  bytesToTokens,
  contextBytePolicyFromTargetKiB,
};
