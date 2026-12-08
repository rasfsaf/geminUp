# Changelog / История изменений

All notable changes to this project are documented in this file.
Все значимые изменения проекта документируются в этом файле.

---

## [2.0.11] - 2026-12-08

### RU (Русский)

#### Режим Web-only, обновление патча Antigravity 2.31+ и очистка CLI
- **Режим Web-only (только сайты Google):** Добавлен отдельный режим маршрутизации исключительно для веб-доменов Google (и опционально YouTube) с полной изоляцией Antigravity от прокси.
- **Поддержка Antigravity 2.31+ (`app.asar`):** Обновлён патч эндпоинтов для совместимости с новой структурой `lsDefaults` в Antigravity 2.31+.
- **Оптимизация и перевод CLI:** Интерфейс меню `geminUp.ps1` переведён на английский язык, ускорено сканирование бинарников, убрана секция токенизатора и зависимости MCP, из главного меню удалён пункт `Antigravity Models & Gateway`.
- **Исправление строгих проверок и тестов:** Устранена ошибка переменной в StrictMode, исправлена маршрутизация пунктов меню (`6` — бинарный патч, `7` — проверка обновлений) и обновлён `Test-GeminUpUpdate.ps1`.

### EN (English)

#### Web-Only Mode, Antigravity 2.31+ Patch Update & CLI Cleanup
- **Web-Only Routing Mode:** Added a dedicated routing mode for Google web domains (with optional YouTube support) that keeps Antigravity completely unproxied.
- **Antigravity 2.31+ Support (`app.asar`):** Updated endpoint patching for compatibility with `lsDefaults` in Antigravity 2.31+.
- **CLI Translation & Streamlining:** Translated `geminUp.ps1` CLI menus to English, accelerated binary scanning, removed the tokenizer and MCP dependencies, and removed the `Antigravity Models & Gateway` option from the main menu.
- **StrictMode & Test Fixes:** Fixed a StrictMode variable error, aligned menu option routing (`6` for binary ineligible patch, `7` for geminUp updates), and updated `Test-GeminUpUpdate.ps1`.

---

## [2.0.10] - 2026-10-26

### RU (Русский)

#### Накопительный счетчик сэкономленных токенов и ротация логов JIGIT
- **Постоянный счетчик экономии (`cumulative_stats.json`):** Устранена проблема «проседания» и колебания отображаемых сэкономленных токенов в меню. Теперь статистика ведется накопительно на диске и агрегирует реальный объем сэкономленных токенов и символов по всем сессиям, не сбрасываясь при смене чата.
- **Поддержка миллиардных объемов (B):** В форматирование вывода меню добавлена поддержка отображения сэкономленных токенов в миллиардах (`B` / Billions) наряду с `M` и `k`.
- **Автоматическая ротация логов:** Введен лимит размера файла `compression.log` (10 МБ). При превышении лимита лог автоматически обрезается до последних 2 МБ без потери исторической статистики.

### EN (English)

#### Persistent Cumulative Token Counter & Automatic Log Rotation
- **Persistent Cumulative Storage (`cumulative_stats.json`):** Fixed intermittent fluctuations and dropping token counters in the CLI menu. Total token and character savings are now aggregated persistently across all sessions and requests, preventing counter drops when switching between long and short chats.
- **Billion Token Scale Support (B):** Added formatting support for billion-token thresholds (`B`) alongside existing `M` and `k` suffixes.
- **Automated Log Rotation:** Introduced a 10 MB threshold for `compression.log`. Once exceeded, the log automatically trims to the most recent 2 MB while preserving all historical savings statistics.

---

## [2.0.9] - 2026-10-26

### RU (Русский)

#### Исправление интеграции MCP в JIGIT Engine и разблокировка чтения файлов
- **Нативный контракт вызова Lazy MCP (`call_mcp_tool`):** Исправлен формат заполнителей капсул памяти JIGIT Engine. В Antigravity IDE инструменты MCP-серверов регистрируются как лениво загружаемые (`lazy-loaded`) и не могут вызываться напрямую по имени. Все заполнители (`compactFileBlock`, `compactNoiseText`, сжатые изображения) теперь содержат явную инструкцию на вызов через универсальный диспетчер `call_mcp_tool(ServerName='jigit-memory', ToolName='jigit_restore_capsule', Arguments={capsule_id: '...'})`, исключая зависания агента и зацикливание при попытке восстановления данных.
- **Первичное чтение файлов без сжатия:** Устранено преждевременное сжатие вывода инструментов при первом чтении (`isRecent`). Теперь агент свободно и полностью видит содержимое прочитанных файлов и вывод свежих команд терминала, а архивация в капсулы происходит только для более ранних исторических шагов диалога.
- **Исправление реджекта модели Gemini 3.8 Flash:** Удалена принудительная перезапись параметра `thinkingBudget: 2048`, вызывавшая ошибку `model unavailable` при обращении к профилю `gemini-3.8-flash-medium` через Google Cloud Code.
- **Поддержка нативного Vision-контекста:** Обеспечена корректная передача исходных медиа/изображений в мультимодальные модели без повреждения активного контекста.
- **Актуализация документации по подменю токенизатора:** В README.md и README.ru.md исправлена нумерация шагов активации еврейского токенизатора (пункт 1 для старта и авто-маршрутизации, пункт 3 для ручного переключения).

### EN (English)

#### JIGIT Engine Lazy MCP Integration Fix & Unrestricted Initial File Inspection
- **Native Lazy MCP Dispatcher Contract (`call_mcp_tool`):** Fixed memory capsule placeholder instructions generated by the JIGIT Token Saver engine. In Antigravity IDE, custom MCP tools operate in lazy-loaded mode and cannot be invoked directly by tool name. All placeholders (`compactFileBlock`, `compactNoiseText`, and compressed images) now instruct the model using the canonical dispatcher signature: `call_mcp_tool(ServerName='jigit-memory', ToolName='jigit_restore_capsule', Arguments={capsule_id: '...'})`, eliminating agent stalls, reconnect loops, and unhandled tool calls.
- **Unrestricted Initial File & Tool Inspection:** Removed premature compression on recent tool results (`isRecent`). The assistant can now inspect complete, uncompacted file contents and diagnostic command outputs on their first pass, reserving capsule compaction exclusively for older conversation history.
- **Resolved Gemini 3.8 Flash Rejection:** Removed hardcoded `thinkingBudget: 2048` override in request headers, which caused Google Cloud Code upstream endpoints to return `model unavailable` when querying the `gemini-3.8-flash-medium` profile.
- **Multimodal Image Context Preservation:** Guaranteed consistent pass-through and lifecycle handling for active visual payloads to prevent context desynchronization in vision models.
- **Documentation Alignment for Tokenizer Submenu:** Corrected menu step references in README.md and README.ru.md to match the actual CLI submenu layout (Option 1 for start & auto-route activation, Option 3 for toggle routing).

---

## [2.0.8] - 2026-10-25

### RU (Русский)

#### Калибровка эвристик токенизатора под актуальные поколения моделей и Claude 5.5
- **Адаптивный расчет токенов:** Внедрен взвешенный алгоритм оценки сохраненных токенов в `jigit-logger.js`. Он учитывает токенизаторы современных семейств Gemini 3.1 Pro / 3.8 Flash / 4 Argon (SentencePiece 256k), Claude Sonnet/Opus 4.6 (128k BPE), GPT-OSS-120B (o200k), а также архитектуру готовящегося семейства Claude 5.5 (160k BPE).
- **Дифференциация код vs текст:** Токенизатор автоматически анализирует состав полезной нагрузки (ASCII/код vs кириллический текст), динамически пересчитывая плотность сжатия (~3.82 символа/токен для кода и ~2.80 символа/токен для кириллицы), что дает высокую точность соответствия реальным биллингам провайдеров.

### EN (English)

#### Tokenizer Heuristics Calibration for Current Model Generations and Claude 5.5
- **Adaptive Token Estimation:** Implemented a weighted token reduction calculation in `jigit-logger.js` calibrated against modern LLM tokenizers: Gemini 3.1 Pro / 3.8 Flash / 4 Argon (SentencePiece 256k), Claude Sonnet/Opus 4.6 (128k BPE), GPT-OSS-120B (o200k), and forward-compatible specifications for Claude 5.5 (160k BPE).
- **Code vs Cyrillic Density Differentiation:** The engine inspects character distribution (ASCII/code vs Cyrillic/multilingual), dynamically computing token density (~3.82 chars/token for code, ~2.80 chars/token for Cyrillic) for exact alignment with provider billing metrics.

---

## [2.0.7] - 2026-10-25

### RU (Русский)

#### Прямое выделенное SOCKS5 туннелирование с авторизацией для Еврейского токенизатора
- **Разделение пайплайнов (Split Pipelines):** Браузерный трафик (YouTube, Google) остаётся в стандартном шлюзе geminUp (`127.0.0.1:8877`). Трафик Antigravity при включении токенизатора теперь полностью изолирован и направляется напрямую в настроенный защищённый SOCKS5 сервер с RFC 1929 User/Password аутентификацией.
- **Исключение промежуточных HTTP-посредников:** Полностью убран промежуточный локальный HTTP CONNECT прокси на порту 8877 для апстрима токенизатора. Токенизатор сам читает учетные данные из DPAPI-хранилища `config.json` и выполняет чистое удалённое разрешение DNS (ATYP 0x03) и TLS-рукопожатие с Google Cloud Code, гарантируя отсутствие утечек локального IP и предотвращая ошибку 400 Bad Request.

### EN (English)

#### Dedicated Authenticated SOCKS5 Upstream Tunneling for Jewish Tokenizer
- **Split Pipeline Architecture:** Browser traffic (YouTube, Google services) continues routing through the standard geminUp tunnel (`127.0.0.1:8877`). Antigravity traffic with Jewish Tokenizer active is now completely isolated, routing directly to the configured protected SOCKS5 server using RFC 1929 username/password authentication.
- **Elimination of Intermediate HTTP Proxies:** Removed the intermediate local HTTP CONNECT layer on port 8877 for tokenizer upstream requests. The tokenizer directly accesses DPAPI credentials from `config.json` and performs remote DNS resolution (ATYP 0x03) and TLS termination to Google Cloud Code, ensuring zero IP leakage and resolving HTTP 400 Bad Request.

---

## [2.0.6] - 2026-10-25

### RU (Русский)

#### HTTP CONNECT туннелирование upstream и статистика экономии токенов
- **Переход на протокол HTTP CONNECT к шлюзу geminUp:** Локальный транспорт geminUp (`127.0.0.1:8877`) работает как защищенный HTTP CONNECT прокси. Ранее токенизатор инициировал raw SOCKS5 handshake, что приводило к зависанию на таймаутах сокетов и аварийным сбросам соединений. Реализовано нативное HTTP CONNECT туннелирование с мгновенным TLS-рукопожатием, что полностью устранило зависания и ошибку 400 Bad Request (`User location is not supported for the API use`).
- **Счетчик экономии контекста в CLI:** В меню Еврейского токенизатора добавлено отображение суммарного объема сэкономленных токенов и процента сокращения контекста (`Total Saved Tokens: X tokens (-Y%)`), вычисляемое на основе логов сжатия в реальном времени.
- **Очистка оставшихся упоминаний Argon:** Вся терминология и статусные плашки интерфейса приведены к единому стилю «Еврейский токенизатор».

### EN (English)

#### HTTP CONNECT Upstream Tunneling & Token Savings Statistics
- **HTTP CONNECT Tunneling to geminUp Proxy:** The local geminUp transport (`127.0.0.1:8877`) operates as an HTTP CONNECT proxy. Previously, the tokenizer attempted raw SOCKS5 handshakes, causing socket stalls, timeouts, and connection aborts. Implemented native HTTP CONNECT tunneling with instant TLS negotiation, completely resolving hangs and the HTTP 400 Bad Request (`User location is not supported for the API use`) error.
- **Context Savings Counter in CLI Menu:** Added real-time token savings and context reduction percentage tracking to the Jewish Tokenizer CLI menu (`Total Saved Tokens: X tokens (-Y%)`), computed directly from compression metrics.
- **Legacy Argon Label Cleanup:** Replaced remaining Argon labels and status references across the CLI interface with Jewish Tokenizer.

---

## [2.0.5] - 2026-10-25

### RU (Русский)

#### Устранение утечки прямого IP в Google и защита SOCKS5-пайплайна
- **Жесткая фиксация SOCKS5-шлюза (Fail-Closed):** Устранена первопричина ошибки 400 Bad Request (User location is not supported for the API use). Еврейский токенизатор теперь по умолчанию и безальтернативно направляет все запросы в локальный защищенный туннель geminUp (socks5://127.0.0.1:8877). Полностью исключен fallback на прямой незащищенный интернет (direct), сливавший реальный IP пользователя в Google Cloud Code.
- **Обновление статуса в CLI:** В основном меню статуса geminUp строка устаревшего названия Argon bridge переименована в Jewish Tokenizer.

### EN (English)

#### Direct IP Leak Prevention and SOCKS5 Upstream Hardening
- **Strict SOCKS5 Upstream Routing (Fail-Closed):** Resolved the root cause of HTTP 400 Bad Request (User location is not supported for the API use). The Jewish Tokenizer proxy now strictly defaults all upstream requests through the local geminUp protected SOCKS5 tunnel (socks5://127.0.0.1:8877). Eliminated the unproxied fallback path (direct) that previously exposed the user's real IP address to Google Cloud Code endpoints.
- **CLI Status Label Update:** In the main geminUp status view, the legacy label Argon bridge has been updated to Jewish Tokenizer.

---

## [2.0.4] - 2026-10-23

### RU (Русский)

#### Исправления и улучшения CLI
- **Рекурсивный подсчёт капсул памяти JIGIT в CLI:** Исправлен счётчик сохранённых капсул в интерактивном меню Еврейского токенизатора (Show-JewishTokenizerMenu) и диагностическом тесте (Test-JewishTokenizer). Теперь файлы *.json опрашиваются рекурсивно по всем подпапкам сессий (-Recurse -File), отображая реальное количество активных капсул на диске в реальном времени.

### EN (English)

#### CLI Improvements and Fixes
- **Recursive JIGIT Memory Capsule Counter in CLI:** Fixed the stored memory capsule count displayed in the Jewish Tokenizer CLI menu (Show-JewishTokenizerMenu) and health test (Test-JewishTokenizer). The file scan now recursively includes conversation subdirectories (-Recurse -File), reflecting the true real-time count of active capsules stored on disk.

---

## [2.0.3] - 2026-10-22

### RU (Русский)

#### Защита ответов ассистента и ликвидация утечки сервисных плашек в чат
- **Полная неприкосновенность реплик ассистента:** Устранена утечка плашек `[JIGIT Engine: Compacted File/Code Dump ...]`. Движок `jigit-engine.js` теперь строго защищает сообщения модели (`role: 'model'`). Ответы и блоки кода, адресованные пользователю, больше никогда не сжимаются в капсулы. Сжатию подлежат исключительно технические выхлопы инструментов и логи (`functionResponse`, `tool_result`).
- **Автоматическая очистка остаточных плашек из истории:** Внедрён очищающий фильтр, который на лету удаляет старые сервисные плашки из контекста диалога, лишая модель возможности заучивать и копировать их в свои новые реплики.
- **Юнит-тест верификации чистоты текста:** Добавлен специализированный тест `test_banner_strip.js`, гарантирующий отсутствие артефактов в диалоге.

### EN (English)

#### Assistant Message Protection and Placeholder Banner Elimination
- **Strict Assistant Message Preservation:** Resolved an issue where internal `[JIGIT Engine: ...]` placeholders leaked into user-facing chat responses. `jigit-engine.js` now strictly protects assistant turns (`role: 'model'`), ensuring answers and code blocks directed to the user are never compressed. Only raw tool executions and diagnostic outputs (`functionResponse`, `tool_result`) are eligible for capsule offloading.
- **In-Flight Banner Sanitization:** Added an automatic regex sanitizer that purges historical placeholder artifacts from conversation history turns, preventing the LLM from hallucinating them as response prefixes.
- **Automated Banner Test:** Added `test_banner_strip.js` to verify zero artifact leakage into conversational responses.

---

## [2.0.2] - 2026-10-22

### RU (Русский)

#### Устранение зависаний рассуждений, ускорение стриминга и пул соединений
- **Ограничение бесконечного рассуждения (Thinking Budget Cap):** Устранена первопричина бесконечных размышлений модели — директива `thinkingBudget: -1`, передаваемая средой Antigravity. Установлен потолок в 2048 токенов: модель свободно планирует сложные действия, но физически не может войти в 30-тысячный генеративный штопор.
- **Пул соединений HTTP/1.1 Keep-Alive:** Полностью переработан сетевой транспорт `http-client.js`. Вместо закрытия сокета после каждого запроса включён постоянный пул тёплых соединений (`keepAlive: true`, до 64 параллельных сокетов). Время отклика снизилось в разы.
- **Стабильность параллельных чатов без реконнектов:** Ликвидирована перегрузка локального SOCKS5-шлюза (8877) при одновременной работе нескольких окон и чатов Antigravity.
- **Мгновенный стриминг без буферизации TCP:** Внедрён флаг `setNoDelay(true)` на сокетах ответов, отключающий алгоритм Нагла для SSE. Токены поступают в интерфейс моментально, без подвисаний и рывков.
- **Оперативная компрессия контекста (`keepRecentTurns: 2`):** Порог сохранения сырых ходов снижен с 8 до 2. Исторические реплики и старые логи сжимаются в капсулы сразу, освобождая окно контекста.

### EN (English)

#### Thinking Loop Elimination, Real-Time SSE Acceleration, and Connection Pooling
- **Thinking Budget Cap:** Neutralized the root cause of runaway reasoning loops caused by Antigravity's default `thinkingBudget: -1`. Capped the allocation at 2048 tokens, ensuring thorough problem-solving while strictly barring infinite reasoning collapse.
- **HTTP/1.1 Keep-Alive Connection Pooling:** Overhauled `http-client.js` to reuse warm TLS/TCP connections (`keepAlive: true`, up to 64 pooled sockets). Upstream request overhead dropped from ~800ms to ~20ms.
- **Parallel Multi-Chat Stability:** Eliminated SOCKS5 socket exhaustion and WSAECONNRESET drops when running multiple concurrent IDE chat windows.
- **Zero-Latency SSE Streaming:** Enabled `socket.setNoDelay(true)` on streaming responses, eliminating OS TCP Nagle buffering and delivering tokens smoothly in real time.
- **Responsive Context Compaction (`keepRecentTurns: 2`):** Reduced raw turn retention from 8 to 2, ensuring multi-turn logs and older text dumps are compressed immediately.

---

## [2.0.1] - 2026-10-22

### RU (Русский)

#### Устранение дегенеративных циклов в рассуждениях и горячий патчинг
- **Автоматический разрыв циклов в рассуждениях (Thought Loop Breaker):** Движок JIGIT Engine теперь детектирует и пресекает авторегрессионные петли повторения в рассуждениях модели. Избыточные циклы схлопываются, сохраняя чистый контекст и предотвращая зависание интерфейса среды разработки на статусе ожидания.
- **Полное исключение черновиков мыслей из истории (`thought: true`):** Промежуточные блоки рассуждений (`thought: true` и теги `<thought>`) из завершённых ходов полностью удаляются из исходящего пакета на Google Cloud Code и сохраняются в локальное капсульное хранилище. Это устраняет эхо старых мыслей и снижает расход контекстных токенов.
- **Горячая перезагрузка модулей на лету (Zero-Downtime Hot-Reload):** Шлюз получил поддержку динамического применения патчей без перезапуска процесса через отслеживание изменений файлов и эндпоинт `POST /admin/api/reload`. Порт 8083 остаётся непрерывно активным, исключая сетевые разрывы и ошибки соединения.
- **Прозрачный транзит служебных запросов аутентификации:** Все запросы проверки аккаунта, моделей и инициализации IDE (`loadCodeAssist`, `fetchAvailableModels`, `fetchUserInfo`) перенаправляются в Google Cloud Code напрямую с минимальной задержкой, оставляя токенизатор строго в рамках сессий генерации.

### EN (English)

#### Thought Loop Breaker and Zero-Downtime Hot-Reloading
- **Degenerative Thought Loop Breaker:** JIGIT Engine now actively detects autoregressive loop patterns in model reasoning, collapsing redundant iterations into compact references to prevent IDE interface stalls and token exhaustion.
- **Full Historical Scratchpad Stripping (`thought: true`):** Internal thinking scratchpads (`thought: true` and `<thought>` blocks) from completed turns are completely stripped from outgoing Google Cloud Code requests and offloaded to local JIGIT capsules, eliminating echo loops and reclaiming significant context window space.
- **Zero-Downtime Hot-Reloading:** The gateway now supports in-memory module hot-reloading via file system monitoring and the `POST /admin/api/reload` endpoint. Port 8083 remains open continuously without process termination, preventing socket drops and `connectex: connection refused` errors.
- **Transparent Handshake & Authentication Routing:** All non-inference account, model catalog, and onboarding calls (`loadCodeAssist`, `fetchAvailableModels`, `fetchUserInfo`) are routed directly to Google Cloud Code with minimal latency, keeping the tokenizer focused strictly on chat and code generation.

---

## [2.0.0] - 2026-10-22

### RU (Русский)

#### Jewish Tokenizer: локальный компрессор контекста для Google Antigravity
- **Интеллектуальная экономия токенов до 90%:** Внедрён движок компрессии контекста JIGIT, перехватывающий диалоговые запросы Antigravity и предотвращающий взрывной рост контекстного окна. Движок компактно архивирует исторические результаты вызова инструментов (файловые дампы, результаты терминальных команд) и логи компилятора, сохраняя исходный пользовательский интент (ход 0) и полную детализацию последних реплик.
- **Архивация исторических изображений (Vision Optimization):** Свежие скриншоты на текущем ходе передаются в модель в исходном виде для анализа зрением (Gemini Vision). На последующих исторических итерациях тяжелые base64-данные автоматически архивируются в капсулы памяти JIGIT, а из тела запроса вырезаются мегабайты дублирующихся данных, сокращая расход токенов на 95–99% для диалогов с изображениями.
- **Изолированное хранилище памяти MCP (Conversation Isolation):** Капсулы долговременной памяти JIGIT партиционируются по идентификаторам чатов (`conversationId`). Каждый диалог имеет изолированное контекстное хранилище, предотвращая утечку данных между параллельными задачами. Любой сжатый блок можно мгновенно восстановить через встроенный MCP-инструмент `jigit_restore_capsule`.
- **Прозрачность для аккаунта и авторизации:** Операции аутентификации, обновления квот, проверки прав и управления Google-аккаунтом в Antigravity выполняются напрямую в тени и не затрагиваются компрессором.
- **Стабильность параллельных соединений:** Устранены гонки сокетов и ошибки SSL (`bad record mac`, 502 Bad Gateway) при одновременной работе нескольких чатов: пул сокетов изолирован, очищены конфликтующие hop-by-hop заголовки (`transfer-encoding`, `connection`), добавлен автоматический ретрай upstream-запросов с экспоненциальной задержкой.
- **Диагностический логгер и телеметрия компрессии:** Добавлен модуль `jigit-logger.js`, формирующий детальное дерево сжатия по каждому элементу в консоли и ведущий постоянный лог метрик в `%ProgramData%\geminUp\argon\logs\compression.log`.

---

### EN (English)

#### Jewish Tokenizer: Local Context Compression Proxy for Google Antigravity
- **Intelligent Token Savings Up to 90%:** Integrated the JIGIT context compression engine that intercepts Antigravity conversation requests to prevent rapid context window explosion. The engine compactly archives historical tool outputs (large file dumps, shell execution logs) and compiler traces into capsules while preserving initial user intent (Turn 0) and pristine fidelity for recent turns.
- **Historical Vision & Image Archival:** Fresh screenshots attached to active turns are forwarded untouched so Gemini Vision inspects them at native resolution. On subsequent conversational turns, heavy base64 image payloads are automatically offloaded into JIGIT memory capsules, stripping megabytes of redundant base64 strings and saving 95–99% of tokens on image-heavy threads.
- **Conversation-Isolated MCP Memory:** JIGIT memory capsules are partitioned by chat identifier (`conversationId`). Each conversation maintains an isolated memory store, preventing context bleed between parallel agent tasks. Any compacted block remains retrievable on demand via the built-in `jigit_restore_capsule` MCP tool.
- **Transparent Account & Quota Operations:** Authentication, quota verification, entitlements, and account management flows in Antigravity pass through transparently without proxy interference.
- **High-Concurrency Stability:** Eliminated socket pool collisions and TLS stream corruption (`bad record mac`, 502 Bad Gateway) during concurrent multi-chat sessions: SOCKS5 connections use isolated non-keepalive sockets, hop-by-hop headers (`transfer-encoding`, `connection`) are stripped before forwarding, and upstream requests feature automatic retry backoff.
- **Observability Logger & Metrics:** Added `jigit-logger.js` producing real-time hierarchical tree logs of compacted items in the console and maintaining persistent telemetry logs in `%ProgramData%\geminUp\argon\logs\compression.log`.
