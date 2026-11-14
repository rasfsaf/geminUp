[🇷🇺 Русский](#geminup) | [🇬🇧 English](#geminup---english)

# geminUp

[![Telegram Channel](https://img.shields.io/badge/Telegram-Канал%20Разработчика-blue?logo=telegram)](https://t.me/iqsklad20)

`geminUp` — открытый проект для доступа к Google Gemini через пользовательский SOCKS5-прокси и локальный компрессор контекста Jewish Tokenizer.

В проект входят два разных компонента:

- Windows 10/11: машинный транспорт для Gemini и Antigravity, работающий с обычными браузерами и приложениями, плюс отдельный маршрут YouTube и патч бинарника Antigravity той же длины для клиентских ошибок вроде ineligible account;
- Android 7+: отдельный WebView-клиент Gemini с собственным локальным HTTP→SOCKS5-мостом.

Android-приложение не является VPN и не перехватывает трафик других приложений. Пользователь может одновременно сохранить системный VPN и отдельно направить встроенный Gemini через SOCKS5.

## Возможности

- один BAT с меню включения, замены SOCKS5, опциональной маршрутизации YouTube, патча и отката бинарников Antigravity, применения обновления и полного отключения;
- единая установка для всех пользователей компьютера;
- автозапуск фонового транспорта от `SYSTEM` при старте Windows;
- удалённое разрешение DNS для защищённых направлений через SOCKS5;
- fail-closed: при отказе SOCKS5 защищённое соединение получает HTTP 502 без прямого fallback;
- поддержка SOCKS5-аутентификации;
- шифрование конфигурации через Windows DPAPI `LocalMachine`;
- ACL каталога данных: полный доступ только для `SYSTEM` и администраторов, запуск и чтение для пользователей;
- сохранение и восстановление прежних системных proxy/browser policies;
- отключение непроксированного WebRTC и QUIC в поддерживаемых браузерах;
- отдельный bootstrap для загрузки проверенного release ZIP;
- fallback установки официального .NET Framework 4.8 при отсутствии компилятора.

## Быстрый запуск

### Android

1. Скачай единственный `geminUp.apk` со страницы [Releases](https://github.com/rasfsaf/geminUp/releases).
2. При желании сверь `geminUp.apk.sha256` и [сертификат подписи](android/signing-certificate.pem).
3. Разреши установку APK из выбранного браузера или файлового менеджера.
4. Открой geminUp, нажми `+`, введи SOCKS5 и включи его.

Публичный package ID: `io.github.rasfsaf.geminup`. APK подписан постоянным release-ключом проекта. Ранняя debug-сборка `com.gemini.fulldostup` не обновляется поверх release-версии: её нужно один раз удалить.

Приложение запрашивает только `INTERNET` и `ACCESS_NETWORK_STATE`. Доступ к реальной геолокации не запрашивается.

### Полный архив — рекомендуемый способ

1. Скачай `geminUp.zip` со страницы [Releases](https://github.com/rasfsaf/geminUp/releases).
2. Сверь SHA-256 с файлом `geminUp.zip.sha256` либо используй bootstrap.
3. Распакуй архив полностью.
4. Запусти `geminUp.bat` и подтверди UAC.
5. Выбери пункт `1` и введи SOCKS5.

Поддерживаются форматы:

```text
host:port:username:password
socks5://username:password@host:port
```

Если логин или пароль содержит двоеточие либо специальные символы, используй URL-форму с percent-encoding.

После зелёного `SUCCESSFUL` полностью перезапусти открытые браузеры и Antigravity, чтобы оборвать старые прямые соединения.

Не скачивай один `geminUp.bat` из исходников: рядом с ним нужны PowerShell-контроллер, C#-ядро и список доменов.

### Один bootstrap-файл

Скачай и запусти `geminUp-bootstrap.bat`. Он:

1. загрузит последний `geminUp.zip` из GitHub Releases;
2. загрузит опубликованный SHA-256;
3. проверит архив;
4. распакует версию в `%LOCALAPPDATA%\geminUp\releases`;
5. запустит проверенный `geminUp.bat`.

## Меню

```text
--- [ 1. PROXY & NETWORK ] ---
1. Start full proxy (Web + Antigravity)
2. Web-only mode (Google sites only, Antigravity unproxied)
3. Change SOCKS5 server / credentials
4. Stop proxy and disable autostart
5. Toggle YouTube routing [Status: ENABLED/DISABLED]

--- [ 2. ANTIGRAVITY & MODELS ] ---
6. Unlock Gemini 4 models (Hydrogen, Carbon, Argon) [ACTIVE/OFF]
7. Jewish Tokenizer (context compression & token savings) [ACTIVE/OFF]
8. Binary ineligible patch (regional bypass) [APPLIED/NOT APPLIED]

--- [ 3. SYSTEM ] ---
9. Check for geminUp updates
0. Exit
```

Пункт 5 переключает маршрутизацию YouTube. Настройка по умолчанию выключена, сохраняется между обновлениями и применяется без повторного ввода SOCKS5. После переключения перезапустите открытые браузеры.

Пункт 6 включает разблокировку моделей Gemini 4 (Hydrogen, Carbon, Argon) в интерфейсе Antigravity IDE:
- **Нативный выбор уровня рассуждения (Reasoning Level):** модели Gemini 4 поддерживают переключатель Thinking Level (Off / Low / Medium / High) прямо в интерфейсе Antigravity.
- **Полная изоляция дефолтных моделей:** стандартные модели Google (`Gemini 3.8 Flash`, `Gemini 3.1 Pro` и др.) остаются в своих исходных группах, работают без вмешательства и не подменяются прокси.
- **Отказоустойчивость (404 Failover):** если Google Cloud Code временно ограничивает прямой вызов канареечных строк Gemini 4, шлюз на лету переключается на доступный upstream-уровень без прерывания генерации и без ошибки HTTP 404.

Пункт 8 правит `language_server*.exe` и `agy.exe`: поле protobuf `ineligible` заменяется на `inexigible`. Длина строки та же, размер и структура файла не меняются. Enable и Refresh применяют патч сами при необходимости; пункт 8 позволяет применить или откатить патч в один клик. Поиск бинарников выполняется строго при выборе пункта 8.

### 8. Jewish Tokenizer: Context Compression Proxy (Еврейский Токенизатор)

Автономный локальный прокси-компрессор контекста для Google Antigravity IDE, сохраняющий до 90% токенов в диалоговых сессиях.

- **Экономия до 90% токенов:** автоматически предотвращает взрывное раздувание контекста при длительных итерациях диалога, оптимизируя объём передаваемых данных без потери сути.
- **Полная прозрачность для аккаунта:** авторизация, проверка квот и операции с аккаунтом в Antigravity выполняются напрямую и не затрагиваются компрессором.
- **Контекстный прунинг на лету:** оптимизирует историю диалогов и удаляет отработанный мусор без раздувания контекста.
- **100% локально и конфиденциально:** работает на `127.0.0.1:8150` без внешних сервисов, cookies и сторонних аккаунтов.
- **Двойной API-интерфейс:** поддерживает нативный протокол Antigravity Cloud Code и OpenAI-совместимый API (`http://127.0.0.1:8150/v1`) для сторонних клиентов (Roo Code, Cline, Cursor, Continue и др.).
- **Канал разработчика в Telegram:** новости, обновления и инсайты публикуются в [https://t.me/iqsklad20](https://t.me/iqsklad20).

#### Подключение и использование

1. **Нативное подключение Antigravity и Standalone режим:**
   - Запустите `geminUp.bat` -> выберите пункт `8` (`Jewish Tokenizer: Context Compression Proxy`);
   - Выберите пункт `1` (`Start & Activate Jewish Tokenizer`) для запуска шлюза с автоматической маршрутизацией Antigravity или пункт `2` (`Start Proxy Only`) для запуска шлюза без маршрутизации Antigravity (в автономном режиме);
   - Перезапустите Antigravity IDE (если была включена маршрутизация).
2. **OpenAI-совместимые клиенты (Roo Code / Cline / Cursor / OpenCode):**
   - Base URL: `http://127.0.0.1:8150/v1`
   - API Key: `geminup` (любая строка)
   - Model ID: `gemini-2.5-pro` (или любая доступная модель)

## Как применить обновление Windows-версии

Просто скачать и заменить файлы недостаточно. Работающий transport запускается из уже скомпилированного `%ProgramData%\geminUp\geminUp.exe` и сам от замены исходников не обновится.

Для обновления:

1. запусти `geminUp.bat` и подтверди UAC;
2. выбери пункт `4. Download/apply latest update and restart`;
3. полностью закрой и заново открой Antigravity и браузеры.

Пункт 4 скачивает последний release ZIP и опубликованный SHA-256, проверяет архив и запрещает downgrade. Проверенные релизы хранятся в `%LOCALAPPDATA%\geminUp\releases`. Исходная папка, из которой запущен `geminUp.bat`, не перезаписывается.

После проверки обновления контроллер пересобирает EXE, перечитывает `transport/domains.txt` и, если включён YouTube, `transport/youtube-domains.txt`, переустанавливает задачу автозапуска, обновляет ярлыки Antigravity и перезапускает transport с уже сохранённой DPAPI-конфигурацией. Повторно вводить SOCKS5 не нужно. Если GitHub недоступен, checksum не совпал или архив повреждён, контроллер показывает предупреждение и выполняет пересборку из текущих локальных файлов.

## Как устроена маршрутизация Windows

Windows направляет proxy-aware приложения на локальный HTTP/CONNECT transport `127.0.0.1:8877`.

```mermaid
flowchart LR
    A["Браузер через Windows proxy"] --> B["geminUp 127.0.0.1:8877"]
    AG["Antigravity launcher"] --> B
    B -->|"Gemini / Antigravity hostname"| C["SOCKS5 + удалённый DNS"]
    B -->|"YouTube hostname, если опция включена"| C
    B -->|"Остальной hostname"| D["Текущий Windows route / VPN"]
    C --> E["Google Gemini / YouTube"]
```

Обязательные маршруты задаются в [`transport/domains.txt`](transport/domains.txt), а опциональные YouTube-маршруты — в [`transport/youtube-domains.txt`](transport/youtube-domains.txt). YouTube-опция покрывает основной сайт, Music, Shorts, встроенные плееры, API, `googlevideo.com` и `ytimg.com`. Широкой маски `*.google.com` нет. Общие зависимости вроде `accounts.google.*`, `gstatic` и `googleusercontent` могут использоваться другими продуктами Google: различить продукты внутри одного hostname невозможно.

При недоступности SOCKS5 только защищённый маршрут блокируется без прямого соединения. Локальный transport запускается при старте Windows и входе пользователя, а пропущенный запуск подхватывается Task Scheduler. Watchdog раз в минуту проверяет `127.0.0.1:8877` и пытается восстановить transport. После трёх последовательных неудач geminUp переходит в fail-open: восстанавливает прежние Windows proxy/browser settings и ярлыки Antigravity, пишет ошибку в `transport.log` и показывает пользователю системное сообщение. Обычный интернет продолжает работать, но защита маршрутов Gemini и YouTube в этом состоянии отключена до повторного включения geminUp.

## Браузеры и приложения

- Chrome, Edge и Brave используют машинный Windows proxy; политики отключают QUIC и непроксированный WebRTC UDP.
- Firefox получает машинные enterprise policies: системный proxy и отключённый WebRTC.
- Antigravity запускается через изменённые ярлыки. Только его процесс и дочерние `language_server.exe`, `node.exe` и sidecar получают локальные proxy-переменные; глобальные environment variables не создаются.
- Прямой запуск оригинального `Antigravity.exe` в обход управляемого ярлыка не поддерживается и обходит process-scoped настройку.
- Приложения с собственным proxy, `--no-proxy-server`, встроенным VPN или игнорированием WinINET не поддерживаются.
- Статус `Fail-safe: OPEN` означает, что автоматическое восстановление transport не удалось и Windows возвращена к прежней сетевой конфигурации. Запусти geminUp повторно, чтобы восстановить защищённую маршрутизацию.

## Как устроен Android-клиент

Android-приложение открывает `gemini.google.com` только во встроенном WebView. Внутри процесса поднимается loopback HTTP proxy на случайном порту `127.0.0.1`, который преобразует запросы WebView в SOCKS5 с удалённым разрешением DNS.

Системный VPN Android при этом не выключается и не заменяется. Другие приложения, браузеры и системный трафик через geminUp не проходят.

Приложение определяет страну, часовой пояс и примерные координаты выходного IP через `ipwho.is`, а при его недоступности определяет хотя бы страну через Cloudflare Trace. Оба запроса идут только через выбранный SOCKS5. Отказ обоих GeoIP-сервисов не отключает SOCKS5: WebView продолжает работать через него с кэшированным или стандартным профилем GB. Если сам SOCKS5-мост не запускается или системный WebView не поддерживает `PROXY_OVERRIDE`, приложение показывает локальную страницу `FAIL-CLOSED` и не открывает Gemini напрямую. Полученный профиль локально подставляется в geolocation, locale и timezone WebView. Реальную геолокацию устройства приложение не запрашивает. Настройки SOCKS5, их история и кэш профиля шифруются ключом из Android Keystore и остаются на устройстве.

Подробнее: [политика конфиденциальности](PRIVACY.md).

## Автозапуск и хранение

После включения создаётся задача `geminUp` с boot-trigger и учётной записью `SYSTEM`. Репозиторий после этого не нужен для фонового запуска.

Рабочие файлы находятся в:

```text
%ProgramData%\geminUp
```

Там хранятся скомпилированный `geminUp.exe`, DPAPI-конфигурация, install-state, PID и журнал. Пароль не передаётся через аргументы процесса и не пишется в журнал.

## Зависимости и fallback

Runtime не требует Visual Studio, .NET SDK, NuGet, Node.js или Python. Используются штатные компоненты Windows 10/11:

- Windows PowerShell 5.1;
- .NET Framework 4.8+ и `csc.exe`;
- системные модули Scheduled Tasks, Registry и TCP/IP.

Контроллер ищет `csc.exe` в 64- и 32-битных каталогах .NET Framework. Если компилятор отсутствует, geminUp запросит разрешение, скачает официальный установщик .NET Framework 4.8 с домена Microsoft, проверит цифровую подпись Microsoft и запустит установку. Возможна перезагрузка.

Windows PowerShell автоматически не восстанавливается: его отсутствие означает повреждённую или сильно урезанную Windows, которая не поддерживается.

## Отключение

Запусти `geminUp.bat` и выбери пункт `3`. Контроллер:

1. остановит только проверенный процесс geminUp;
2. удалит задачу автозапуска;
3. восстановит прежний машинный proxy;
4. восстановит исходные Chrome, Edge, Brave и Firefox policies;
5. удалит DPAPI-конфигурацию и install-state.

Скомпилированный EXE и журнал могут остаться в `%ProgramData%\geminUp`, но без задачи и конфигурации они неактивны.

## Совместимость и ограничения

Поддерживаются стандартные настольные редакции Windows 10 и Windows 11 с правами локального администратора. Windows 7, Windows Server, ARM-системы, модифицированные сборки без PowerShell/.NET и UDP-only приложения не обещаются.

`geminUp` защищает сетевой маршрут. Он не подменяет геолокацию браузера, часовой пояс, SIM, историю аккаунта, cookies или fingerprint. Качество и география SOCKS5 остаются ответственностью пользователя.

Android-клиент поддерживает Android 7.0 (API 24) и новее при наличии системного WebView с поддержкой `PROXY_OVERRIDE`. Он работает только со встроенным Gemini и не обещает маршрутизацию других Android-приложений.

## Разработка и тесты

Runtime-файлы:

```text
geminUp.bat
geminUp.ps1
transport/GeminUp.cs
transport/domains.txt
transport/youtube-domains.txt
geminUp.apk
android/
```

Python нужен только интеграционному тесту и не нужен пользователям:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tests\Test-GeminUp.ps1
```

Тест компилирует ядро, поднимает loopback SOCKS5, проверяет direct-route, маршруты Gemini и YouTube, endpoint языка Antigravity, наследование proxy только дочерним процессом launcher и fail-closed. Он не меняет реальные ярлыки, системный proxy, registry или Scheduled Tasks.

Android собирается фиксированным Gradle Wrapper без системного Gradle:

```powershell
cd android
.\gradlew.bat :app:assembleRelease
```

Без release-keystore получится неподписанный результат для проверки компиляции. Подписанный `geminUp.apk` создаёт release workflow из зашифрованных GitHub Actions Secrets. Приватный ключ и пароли никогда не хранятся в репозитории.

## Лицензия

[MIT](LICENSE)

---

# geminUp - English

[🇷🇺 Русский](#geminup) | [🇬🇧 English](#geminup---english)

[![Telegram Channel](https://img.shields.io/badge/Telegram-Developer%20Channel-blue?logo=telegram)](https://t.me/iqsklad20)

`geminUp` is an open-source project for accessing Google Gemini through a user-provided SOCKS5 proxy and the local Jewish Tokenizer context compression proxy.

The project includes two independent components:

- Windows 10/11: a system-level transport for Gemini and Antigravity that works with standard browsers and applications, plus an optional YouTube route and a same-length binary patch for Antigravity client errors such as an ineligible account;
- Android 7+: a standalone Gemini WebView client with its own local HTTP-to-SOCKS5 bridge.

The Android app is not a VPN and does not intercept traffic from other applications. Users can keep their system VPN enabled while routing only the built-in Gemini client through SOCKS5.

## Features

- a single BAT launcher for enabling the transport, replacing the SOCKS5 proxy, optionally routing YouTube, patching or rolling back the Antigravity binaries, applying updates, and fully disabling the installation;
- one machine-wide installation for all users;
- automatic startup of the background transport as `SYSTEM` when Windows boots;
- remote DNS resolution through SOCKS5 for protected destinations;
- fail-closed behavior: when SOCKS5 is unavailable, protected connections receive HTTP 502 with no direct fallback;
- SOCKS5 authentication;
- configuration encryption with Windows DPAPI `LocalMachine`;
- data-directory ACLs: full control restricted to `SYSTEM` and administrators, with read and execute access for users;
- preservation and restoration of previous system proxy and browser policies;
- disabling of unproxied WebRTC and QUIC in supported browsers;
- a separate bootstrap script for downloading a verified release ZIP;
- fallback installation of the official .NET Framework 4.8 package when no compiler is available.

## Quick start

### Android

1. Download the single `geminUp.apk` file from [Releases](https://github.com/rasfsaf/geminUp/releases).
2. Optionally verify it against `geminUp.apk.sha256` and the [signing certificate](android/signing-certificate.pem).
3. Allow APK installation from the selected browser or file manager.
4. Open geminUp, tap `+`, enter a SOCKS5 proxy, and enable it.

The public package ID is `io.github.rasfsaf.geminup`. The APK is signed with the project's permanent release key. The early debug build, `com.gemini.fulldostup`, cannot be upgraded in place to the release version and must be uninstalled once.

The app requests only `INTERNET` and `ACCESS_NETWORK_STATE`. It does not request access to the device's real location.

### Full archive — recommended

1. Download `geminUp.zip` from [Releases](https://github.com/rasfsaf/geminUp/releases).
2. Verify its SHA-256 against `geminUp.zip.sha256`, or use the bootstrap script.
3. Extract the complete archive.
4. Run `geminUp.bat` and approve the UAC prompt.
5. Select option `1` and enter a SOCKS5 proxy.

Supported formats:

```text
host:port:username:password
socks5://username:password@host:port
```

If the username or password contains a colon or special characters, use the URL form with percent-encoding.

After the green `SUCCESSFUL` message appears, fully restart all open browsers and Antigravity to terminate existing direct connections.

Do not download only `geminUp.bat` from the source tree: it requires the adjacent PowerShell controller, C# core, and domain lists.

### Single-file bootstrap

Download and run `geminUp-bootstrap.bat`. It will:

1. download the latest `geminUp.zip` from GitHub Releases;
2. download the published SHA-256 checksum;
3. verify the archive;
4. extract the version into `%LOCALAPPDATA%\geminUp\releases`;
5. launch the verified `geminUp.bat`.

## Menu

```text
--- [ 1. PROXY & NETWORK ] ---
1. Start full proxy (Web + Antigravity)
2. Web-only mode (Google sites only, Antigravity unproxied)
3. Change SOCKS5 server / credentials
4. Stop proxy and disable autostart
5. Toggle YouTube routing [Status: ENABLED/DISABLED]

--- [ 2. ANTIGRAVITY & MODELS ] ---
6. Unlock Gemini 4 models (Hydrogen, Carbon, Argon) [ACTIVE/OFF]
7. Jewish Tokenizer (context compression & token savings) [ACTIVE/OFF]
8. Binary ineligible patch (regional bypass) [APPLIED/NOT APPLIED]

--- [ 3. SYSTEM ] ---
9. Check for geminUp updates
0. Exit
```

Option 5 toggles YouTube routing. It is disabled by default, persists across updates, and can be changed without entering the SOCKS5 proxy again. After changing it, fully restart all open browsers so they close existing connections.

Option 6 activates Gemini 4 Frontier model unlocking (Hydrogen, Carbon, Argon) in the Antigravity IDE UI:
- **Native Reasoning Level Controls:** unlocked Gemini 4 models fully support the Thinking Level selector (Off / Low / Medium / High) directly in the Antigravity interface.
- **Uncompromised Default Models:** standard Google models (`Gemini 3.8 Flash`, `Gemini 3.1 Pro`, etc.) remain in their native default groups with zero proxy interception or modifications.
- **Robust 404 Failover:** if Google Cloud Code restricts direct canary model identifiers, the gateway automatically falls back to the eligible upstream tier within the same generation stream, completely eliminating HTTP 404 interruptions.

Option 8 patches `language_server*.exe` and `agy.exe`: the protobuf field `ineligible` is rewritten as `inexigible`. The strings are the same length, so the file size and layout do not change. Enable and Refresh apply the patch automatically; item 8 runs it on its own or rolls back. Binary scanning is executed exclusively when selecting Option 8.

### 8. Jewish Tokenizer: Context Compression Proxy

An autonomous local context compression proxy for Google Antigravity IDE that saves up to 90% of tokens across long multi-turn sessions.

- **Saves Up to 90% of Tokens:** automatically prevents context window explosion during extended coding iterations, eliminating redundant payload overhead while preserving conversational coherence.
- **Transparent Account Handling:** authentication, quota monitoring, and account operations in Antigravity pass directly through without interference.
- **On-the-fly Context Pruning:** prunes completed scratchpads and redundant loops in dialogue history without external dependencies.
- **100% Local & Confidential:** runs locally on `127.0.0.1:8150` with zero external service dependencies, zero cookies, and no third-party accounts required.
- **Dual API Surface:** supports both native Antigravity Cloud Code protocol and standard OpenAI-compatible endpoints (`http://127.0.0.1:8150/v1`) for external coding assistants (Roo Code, Cline, Cursor, Continue, etc.).
- **Developer Telegram Channel:** announcements and updates are shared at [https://t.me/iqsklad20](https://t.me/iqsklad20).

#### Setup & Usage

1. **Native Antigravity & Standalone Connection:**
   - Launch `geminUp.bat` -> select Option `8` (`Jewish Tokenizer: Context Compression Proxy`);
   - Select Option `1` (`Start & Activate Jewish Tokenizer`) to run gateway with automatic Antigravity proxy routing, or Option `2` (`Start Proxy Only`) to run gateway in standalone mode without Antigravity interception;
   - Restart Antigravity IDE (if IDE routing was toggled).
2. **OpenAI-Compatible Tools (Roo Code / Cline / Cursor / OpenCode):**
   - Base URL: `http://127.0.0.1:8150/v1`
   - API Key: `geminup` (any string)
   - Model ID: `gemini-2.5-pro` (or any available model)

## Updating the Windows version

Downloading and replacing the files is not sufficient. The active transport runs from the already compiled `%ProgramData%\geminUp\geminUp.exe`; replacing the source files does not update that executable.

To update:

1. run `geminUp.bat` and approve the UAC prompt;
2. select `4. Download/apply latest update and restart`;
3. completely close and reopen Antigravity and all browsers.

Option 4 downloads the latest release ZIP and its published SHA-256, verifies the archive, and prevents downgrades. Verified releases are stored in `%LOCALAPPDATA%\geminUp\releases`. The source directory from which `geminUp.bat` was launched is never overwritten.

After verification, the controller rebuilds the executable, reloads `transport/domains.txt` and, if YouTube routing is enabled, `transport/youtube-domains.txt`, reinstalls the startup task, updates the Antigravity shortcuts, and restarts the transport with the saved DPAPI-protected configuration. The SOCKS5 proxy does not need to be entered again. If GitHub is unavailable, the checksum does not match, or the archive is corrupt, the controller shows a warning and rebuilds from the current local files.

## Windows routing architecture

Windows directs proxy-aware applications to the local HTTP/CONNECT transport at `127.0.0.1:8877`.

```mermaid
flowchart LR
    A["Browser using Windows proxy"] --> B["geminUp 127.0.0.1:8877"]
    AG["Antigravity launcher"] --> B
    B -->|"Gemini / Antigravity hostname"| C["SOCKS5 + remote DNS"]
    B -->|"YouTube hostname, when enabled"| C
    B -->|"Other hostname"| D["Current Windows route / VPN"]
    C --> E["Google Gemini / YouTube"]
```

Required routes are defined in [`transport/domains.txt`](transport/domains.txt), while optional YouTube routes are defined in [`transport/youtube-domains.txt`](transport/youtube-domains.txt). The YouTube option covers the main site, Music, Shorts, embedded players, APIs, `googlevideo.com`, and `ytimg.com`. There is no broad `*.google.com` wildcard. Shared dependencies such as `accounts.google.*`, `gstatic`, and `googleusercontent` may be used by other Google products; products cannot be distinguished within a single hostname.

When SOCKS5 is unavailable, only protected routes are blocked and no direct connection is attempted. The local transport starts at Windows boot and user sign-in, while Task Scheduler catches missed launches. A watchdog checks `127.0.0.1:8877` once per minute and attempts to recover the transport. After three consecutive failures, geminUp enters fail-open mode: it restores the previous Windows proxy/browser settings and Antigravity shortcuts, writes an error to `transport.log`, and displays a system notification. Normal internet access continues, but protected Gemini and YouTube routing remains disabled until geminUp is enabled again.

## Browsers and applications

- Chrome, Edge, and Brave use the machine-wide Windows proxy; policies disable QUIC and unproxied WebRTC UDP.
- Firefox receives machine-wide enterprise policies that enable the system proxy and disable WebRTC.
- Antigravity runs through modified shortcuts. Only its process and the child `language_server.exe`, `node.exe`, and sidecar processes receive local proxy environment variables; no global environment variables are created.
- Launching the original `Antigravity.exe` directly instead of using the managed shortcut is unsupported and bypasses the process-scoped configuration.
- Applications that use their own proxy, pass `--no-proxy-server`, include a built-in VPN, or ignore WinINET are unsupported.
- `Fail-safe: OPEN` means automatic transport recovery failed and Windows was restored to its previous network configuration. Run geminUp again to restore protected routing.

## Android client architecture

The Android app opens `gemini.google.com` only inside its built-in WebView. A loopback HTTP proxy on a random `127.0.0.1` port runs inside the app process and converts WebView requests to SOCKS5 connections with remote DNS resolution.

The Android system VPN is neither disabled nor replaced. Other apps, browsers, and system traffic do not pass through geminUp.

The app determines the exit IP's country, time zone, and approximate coordinates through `ipwho.is`; if that service is unavailable, it obtains at least the country through Cloudflare Trace. Both requests are sent only through the selected SOCKS5 proxy. If both GeoIP services fail, SOCKS5 remains active: the WebView continues through the proxy using a cached profile or the default GB profile. If the SOCKS5 bridge cannot start or the system WebView does not support `PROXY_OVERRIDE`, the app displays a local `FAIL-CLOSED` page and does not open Gemini directly. The resulting profile is locally applied to the WebView's geolocation, locale, and time zone. The app never requests the device's real location. SOCKS5 settings, their history, and the cached profile are encrypted with a key from Android Keystore and remain on the device.

See the [privacy policy](PRIVACY.md) for details.

## Startup and storage

After the transport is enabled, a `geminUp` scheduled task is created with a boot trigger and the `SYSTEM` account. The repository is no longer needed for background operation.

Runtime files are stored in:

```text
%ProgramData%\geminUp
```

This directory contains the compiled `geminUp.exe`, DPAPI-protected configuration, installation state, PID, and log. The password is never passed through process arguments or written to the log.

## Dependencies and fallback

The runtime does not require Visual Studio, the .NET SDK, NuGet, Node.js, or Python. It uses standard Windows 10/11 components:

- Windows PowerShell 5.1;
- .NET Framework 4.8+ and `csc.exe`;
- built-in Scheduled Tasks, Registry, and TCP/IP modules.

The controller searches for `csc.exe` in both the 64-bit and 32-bit .NET Framework directories. If the compiler is missing, geminUp asks for permission, downloads the official .NET Framework 4.8 installer from a Microsoft domain, verifies its Microsoft digital signature, and starts the installation. A reboot may be required.

Windows PowerShell is not restored automatically: its absence indicates a damaged or heavily stripped-down Windows installation, which is unsupported.

## Disabling

Run `geminUp.bat` and select option `3`. The controller will:

1. stop only the verified geminUp process;
2. remove the startup task;
3. restore the previous machine-wide proxy;
4. restore the original Chrome, Edge, Brave, and Firefox policies;
5. remove the DPAPI-protected configuration and installation state.

The compiled executable and log may remain in `%ProgramData%\geminUp`, but without the task and configuration they are inactive.

## Compatibility and limitations

Standard desktop editions of Windows 10 and Windows 11 with local administrator privileges are supported. Windows 7, Windows Server, ARM systems, modified builds without PowerShell/.NET, and UDP-only applications are not supported.

`geminUp` protects the network route. It does not spoof browser geolocation, time zone, SIM data, account history, cookies, or browser fingerprint. SOCKS5 quality and location remain the user's responsibility.

The Android client supports Android 7.0 (API 24) and later when the system WebView supports `PROXY_OVERRIDE`. It works only with its built-in Gemini client and does not promise routing for other Android applications.

## Development and tests

Runtime files:

```text
geminUp.bat
geminUp.ps1
transport/GeminUp.cs
transport/domains.txt
transport/youtube-domains.txt
geminUp.apk
android/
```

Python is required only by the integration test and is not required by end users:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tests\Test-GeminUp.ps1
```

The test compiles the core, starts a loopback SOCKS5 server, and verifies direct routing, Gemini and YouTube routes, the Antigravity language endpoint, launcher-only proxy inheritance by child processes, and fail-closed behavior. It does not modify real shortcuts, the system proxy, the registry, or Scheduled Tasks.

Android is built with the pinned Gradle Wrapper and does not require a system Gradle installation:

```powershell
cd android
.\gradlew.bat :app:assembleRelease
```

Without the release keystore, the result is unsigned and suitable only for compilation checks. The signed `geminUp.apk` is produced by the release workflow using encrypted GitHub Actions Secrets. The private key and passwords are never stored in the repository.

## License

[MIT](LICENSE)
