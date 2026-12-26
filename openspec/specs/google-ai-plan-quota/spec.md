# google-ai-plan-quota Specification

## Purpose

Описывает поведение расширения-сервиса квот OpenChamber для провайдера OpenCode `google-ai-plan` (Google AI Ultra): объявление манифеста, протокол взаимодействия с хостом OpenChamber, чтение месячного лимита из Google Generative Language API и нормализацию ответа в строгом формате OpenChamber Quota Provider v1.

## Requirements

### Requirement: Манифест и установка расширения OpenChamber
Расширение SHALL объявлять валидный манифест OpenChamber v1 в `package.json` и поставлять готовый к запуску ESM-файл сервиса без runtime-зависимостей, чтобы установка напрямую из GitHub-репозитория работала без `npm install` и шага сборки на машине пользователя.

#### Scenario: Валидный манифест quota-провайдера
- **WHEN** OpenChamber читает `package.json` установленного расширения
- **THEN** поле `openchamber` содержит `apiVersion: 1`, `engines.openchamber: ">=2.6.0"`, `contributes.panel` (`id: "google-ai-plan"`, `name: "Google AI Ultra"`, `icon: "assets/icon.svg"`), `contributes.service` (`entry: "service/main.js"`, `runtime: "host"`, `provides: ["quota"]`) и `contributes.quota` (`providers: ["google-ai-plan"]`)
- **AND** `package.json` не объявляет `dependencies`, а `service/main.js` и `assets/icon.svg` присутствуют в репозитории и готовы к исполнению напрямую

### Requirement: Авторизация и жизненный цикл HTTP-сервиса хоста
Локальный HTTP-сервис расширения MUST слушать порт `OPENCHAMBER_SERVICE_PORT` на `127.0.0.1`, проверять `Authorization: Bearer <OPENCHAMBER_SERVICE_TOKEN>` на всех эндпоинтах и корректно обслуживать `GET /health` и `POST /quota`.

#### Scenario: Проверка готовности сервиса через `/health`
- **WHEN** хост OpenChamber отправляет `GET /health` с валидным заголовком `Authorization: Bearer <OPENCHAMBER_SERVICE_TOKEN>`
- **THEN** сервис отвечает HTTP `200` с JSON-подтверждением готовности

#### Scenario: Отклонение неавторизованных запросов
- **WHEN** запрос к `/health` или `/quota` приходит без заголовка `Authorization` или с неверным токеном
- **THEN** сервис отвечает HTTP `401` и не обращается к внешнему Google API

#### Scenario: Отклонение некорректного тела запроса `/quota`
- **WHEN** клиент отправляет `POST /quota` с невалидным JSON, неверной версией протокола (`v !== 1`), неподдерживаемым `method !== "usage.read"` или отсутствующим объектом `input.credentials`
- **THEN** сервис отвечает HTTP `400` с JSON-ошибкой

### Requirement: Обработка учётных данных `google-ai-plan`
Сервис MUST использовать только OAuth access-токен `google-ai-plan`, переданный хостом OpenChamber в `input.credentials["google-ai-plan"]`, и MUST NOT читать локальные файлы учётных данных OpenCode напрямую.

#### Scenario: Отсутствующий или не-OAuth токен `google-ai-plan`
- **WHEN** в `input.credentials["google-ai-plan"]` отсутствует запись, либо её `type !== "oauth"`, либо `access` пустой
- **THEN** сервис отвечает HTTP `200` с `{ ok: true, data: { ok: false, configured: false, error: "Not configured", usage: null } }` без обращения к Google API

#### Scenario: Истёкший или отклонённый Google OAuth-токен (HTTP 401)
- **WHEN** Google API возвращает HTTP `401` на запрос с переданным `access`-токеном
- **THEN** сервис отвечает HTTP `200` с `{ ok: true, data: { ok: false, configured: true, error: "<понятное сообщение об истечении токена и его обновлении через OpenCode>", usage: null } }`
- **AND** результат ошибки не сохраняется в кэш

### Requirement: Запрос к Google Generative Language API и нормализация ответа
Сервис SHALL запрашивать `GET https://generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota` с заголовками `Accept: application/json`, `Authorization: Bearer <access>` и `User-Agent: opencode/<semver>` (без заголовка `DPoP`), таймаутом 5 секунд, и преобразовывать ответ в объект, строго соответствующий `quotaProviderSchemasV1` (без лишних полей и пустых строк в `error`).

#### Scenario: Успешное чтение месячного лимита и долей моделей
- **WHEN** Google API возвращает HTTP `200` с валидным числовым `remainingPercentage` (например `90.24`), `resetTime` (ISO-8601) и непустым массивом `modelUsages`
- **THEN** сервис вычисляет `remainingPercent = clamp(0..100, round(remainingPercentage * 10) / 10)` и `usedPercent = round((100 - remainingPercent) * 10) / 10`
- **AND** возвращает HTTP `200` с `{ ok: true, data }` где `data.ok === true`, `data.configured === true`, `data.planLabel === "Google AI Ultra"`, `data.usage.windows.monthly` содержит `{ usedPercent, resetAt }` (где `resetAt` — epoch ms из `resetTime`, если дата валидна)
- **AND** при `usedPercent > 0` заполняет `data.usage.models` записями по убыванию доли, где каждая запись имеет окно `monthly: { usedPercent: null, valueLabel: "<share>% of usage" }` и человекочитаемое имя модели (для известных моделей Google AI Ultra, иначе исходный `modelId`)

#### Scenario: Нулевой расход за период (`usedPercent === 0`)
- **WHEN** Google API возвращает `remainingPercentage: 100` (итоговый `usedPercent === 0`), даже если в `modelUsages` присутствуют элементы
- **THEN** сервис возвращает окно `monthly` с `usedPercent: 0` и опускает `usage.models` (или возвращает пустой список моделей без ложных долей)

#### Scenario: Пустое тело ответа `{}` или отсутствие `remainingPercentage`
- **WHEN** Google API возвращает HTTP `200`, но `remainingPercentage` отсутствует или не является конечным числом
- **THEN** сервис MUST NOT возвращать `0%` или `100%`, а отвечает HTTP `200` с `{ ok: true, data: { ok: false, configured: true, error: "<сообщение о недоступности данных>", usage: null } }`

#### Scenario: Сетевая ошибка, таймаут или неуспешный HTTP-статус Google API
- **WHEN** запрос к Google API завершается таймаутом (> 5 с), сетевой ошибкой, невалидным JSON или HTTP-статусом отличным от `200` и `401` (например `403`, `429`, `500`, `503`)
- **THEN** сервис отвечает HTTP `200` с `{ ok: true, data: { ok: false, configured: true, error: "<краткое описание ошибки>", usage: null } }` без утечки токена в тексте ошибки и без кэширования ошибки

### Requirement: Кэширование успешных ответов в памяти
Сервис SHALL кэшировать только успешные ответы Google API в памяти на 60 секунд с ключом по `access`-токену, чтобы снизить число лишних запросов при частых обновлениях UI и мгновенно учитывать смену токена.

#### Scenario: Повторный запрос в пределах TTL с тем же токеном
- **WHEN** в течение 60 секунд после успешного ответа приходит повторный `POST /quota` с тем же `access`-токеном
- **THEN** сервис возвращает кэшированный `QuotaProviderUsageData` без нового HTTP-запроса к Google API

#### Scenario: Смена токена или истечение TTL
- **WHEN** проходит 60 секунд либо приходит `POST /quota` с другим `access`-токеном
- **THEN** сервис выполняет новый запрос к Google API и обновляет запись кэша только при успешном ответе
