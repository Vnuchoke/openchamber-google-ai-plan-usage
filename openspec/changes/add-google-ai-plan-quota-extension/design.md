# Design

## Context

См. `proposal.md` (раздел Why) для мотивации и `specs/google-ai-plan-quota/spec.md` для нормативного контракта поведения.

Ключевые технические ограничения среды OpenChamber:
- Установка расширения по GitHub URL выполняется через `git clone` без `npm install` и без сборки TypeScript.
- Хост запускает `service/main.js` встроенным Node/Electron-рантаймом (`ELECTRON_RUN_AS_NODE`), передавая `OPENCHAMBER_SERVICE_PORT`, `OPENCHAMBER_SERVICE_TOKEN` и очищенное окружение.
- Хост валидирует тело ответа `POST /quota` строгими Zod-схемами `quotaProviderSchemasV1` (`.strict()`): любые лишние поля, `error: ""` или `error: null` приводят к `502 MALFORMED_PROVIDER_RESPONSE`.
- `readOpenCodeCredentials()` передаёт для OAuth только `{ type, access, refresh, expires, methodID }`, без `metadata.dpopKey` и `metadata.dpopNonce`, поэтому расширение не может самостоятельно обновлять DPoP-токен Google.

## Goals / Non-Goals

**Goals:**
- Спроектировать простую, типобезопасную архитектуру на TypeScript (`src/`) с нулевыми runtime-зависимостями, компилируемую в один самодостаточный закоммиченный ESM-бандл `service/main.js`.
- Гарантировать строгое соблюдение протокола OpenChamber Quota Provider v1 и предсказуемую деградацию при всех ошибках (401, `{}`, 5xx, таймауты).
- Обеспечить воспроизводимую проверку: `typecheck`, `build`, `test` и проверку синхронности `service/main.js` с `src/`.

**Non-Goals:**
- Поддержка Antigravity (`agy` CLI), Cloud Billing или обход модели безопасности OpenChamber для обновления OAuth-токена.
- Реализация собственной UI-панели расширения (`panel.entry` не нужен для `provides: ["quota"]`).

## Decisions

### 1. Структура исходников на TypeScript и сборка в один ESM-файл `service/main.js`
- **Решение:** исходники разделяются на компактные модули в `src/`:
  - `src/types.ts` — локальные типы контракта OpenChamber Quota Provider v1 (`QuotaProviderRequest`, `QuotaProviderUsageData`, `QuotaProviderResult`) и сырого ответа Google API (`GooglePerUserQuotaResponse`).
  - `src/google-quota.ts` — HTTP-клиент `v1alpha:getUsagePerUserQuota` (таймаут 5 с через `AbortSignal.timeout`, заголовки `Accept`, `Authorization`, `User-Agent`), маппинг известных моделей Google AI Ultra, округление до 0.1%, нормализация в `QuotaProviderUsageData` и 60-секундный in-memory кэш по `access`-токену (с поддержкой инъекции `fetch` и `now` для детерминированных тестов).
  - `src/server.ts` — фабрика `createQuotaServer({ token, fetchImpl, now, userAgent })` на `node:http`, реализующая bearer-проверку, `GET /health`, `POST /quota`, ограничение размера тела запроса и аккуратное закрытие.
  - `src/main.ts` — тонкая точка входа, читающая `OPENCHAMBER_SERVICE_PORT` / `OPENCHAMBER_SERVICE_TOKEN` и запускающая сервер на `127.0.0.1` с обработкой `SIGINT`/`SIGTERM`.
- **Сборка:** `esbuild` в `devDependencies` (вместе с `typescript` и `@types/node`) собирает `src/main.ts` в один ESM-файл `service/main.js` (`--bundle --platform=node --format=esm --target=node20`). Использование `esbuild` вместо только `bun build` гарантирует одинаковую сборку в Node/npm, Bun и GitHub Actions без привязки к одному рантайму.
- **Альтернативы:**
  - Чистый JS без TS: меньше шагов сборки, но пользователь выбрал TypeScript ради строгой типизации.
  - Зависимость от `@openchamber/sdk` в runtime: потребует инлайнить внешний пакет и следить за его версией при установке; протокол `/quota` состоит из 4 небольших структур и легко типизируется локально с тестами на `.strict()`-совместимость.

### 2. Представление `modelUsages` через `usedPercent: null` и `valueLabel`
- **Решение:** основное окно `usage.windows.monthly` содержит `{ usedPercent, resetAt }`. Для каждой модели из `modelUsages` (при `usedPercent > 0`, с сортировкой по убыванию доли и лимитом до 64 моделей по контракту OpenChamber) создаётся запись в `usage.models[displayName]` с окном `monthly: { usedPercent: null, valueLabel: "<share>% of usage" }`.
- **Обоснование:** `modelUsages[].usedPercentage` у Google — это доля модели от уже потраченного объёма (сумма 100%), а не независимый лимит модели. В `UsageCard.tsx` OpenChamber любое числовое `usedPercent` рисует прогресс-бар и инвертируется в `100 - usedPercent` в режиме «Remaining», что создавало бы ложные красные бары 100%/0% при малом общем расходе. При `usedPercent: null` OpenChamber скрывает прогресс-бар и выводит `valueLabel` как есть (`formatQuotaValueLabel`).
- **Маппинг имён моделей:** таблица официальных имён из OpenCode (`gemini-helium`, `gemini-4-hydrogen`, `gemini-4-neon`, `gemini-4-carbon`, `gemini-3.5-flash-lite`, `gemini-flash-lite-latest`) с fallback на исходный `modelId` для будущих моделей.

### 3. Обработка истёкшего OAuth-токена и ошибок Google API
- **Решение:** не отклонять токен заранее по локальному `expires` (защита от рассинхрона часов), а делать запрос к Google API.
  - Нет записи `google-ai-plan` / `type !== "oauth"` / пустой `access` → `{ ok: true, data: { ok: false, configured: false, error: "Not configured", usage: null } }`.
  - HTTP `401` от Google → `{ ok: true, data: { ok: false, configured: true, error: "Google AI Ultra access token expired. Send a message on a Google AI Ultra model or reconnect in OpenCode to refresh it.", usage: null } }`.
  - Пустой ответ `{}` / отсутствует `remainingPercentage` → `{ ok: true, data: { ok: false, configured: true, error: "Google AI Ultra usage is temporarily unavailable.", usage: null } }`.
  - Таймаут / сетевая ошибка / 403 / 429 / 5xx → `{ ok: true, data: { ok: false, configured: true, error: "...", usage: null } }`, без кэширования.
- **Альтернатива:** возвращать `{ ok: false, error }` на уровне конверта для всех сбоев upstream. Отклонено: OpenChamber использует `{ ok: true, data: { ok: false, configured, error, usage: null } }` для штатных состояний провайдера (в том числе чтобы различать `configured: false` и `configured: true`), а конверт `{ ok: false, error }` оставляет для необработанных сбоев самого сервиса.

### 4. Заголовок `User-Agent`
- **Решение:** передавать `opencode/0.0.0` (константа формата `opencode/<semver>`, как в `anomalyco/opencode#70283` при отсутствии версии приложения), переопределяемая через опцию в тестах.

### 5. Тестирование и защита от рассинхрона бандла
- **Решение:** тесты пишутся с использованием встроенного `node:test` + `node:assert/strict` (запуск на собранном `service/main.js` и/или через TypeScript strip-types в Node 22+ / `tsx` / собранный ESM). Отдельный скрипт `npm run check:bundle` пересобирает во временный буфер/файл и сравнивает с закоммиченным `service/main.js`, чтобы нельзя было забыть пересобрать бандл после правки `src/`.

## Risks / Trade-offs

- **[Истечение OAuth-токена при простое > 1 часа]** → Расширение не может обновить DPoP-токен самостоятельно; карточка покажет понятную ошибку рядом с последним сохранённым значением, а после первого же сообщения на модели `google-ai-plan` в OpenCode токен обновится и карточка оживёт автоматически.
- **[Изменение экспериментального эндпоинта `v1alpha:getUsagePerUserQuota` или завершение 30-дневного пилота Google]** → Защитный парсинг ответа (проверка типов, трактовка отсутствующего `remainingPercentage` как `unavailable`, отсутствие крэшей и ложных `0%/100%`) минимизирует поломку UI.
- **[Рассинхрон `src/` и закоммиченного `service/main.js`]** → Скрипт `check:bundle` (и шаг проверки перед коммитом) ловит устаревший бандл.
- **[Ограничение длины `planLabel`, `valueLabel`, ключей моделей (128 символов) и количества моделей (64)]** → Явное усечение/ограничение в нормализаторе гарантирует, что сервис никогда не нарушит `quotaProviderSchemasV1` и не вернёт `502 MALFORMED_PROVIDER_RESPONSE`.
