# Proposal

## Why

Пользователи OpenCode с подпиской Google AI Ultra (`google-ai-plan`) могут подключать этот провайдер в OpenChamber, но на странице Settings → Usage, в Work Status, системном трее и инструменте `openchamber_usage` нет карточки с остатком их отдельного месячного лимита. Расширение OpenChamber для quota-провайдера закрывает этот пробел через публичный API `generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota` без ожидания изменений в ядре OpenChamber или мержа upstream PR `anomalyco/opencode#70283`.

## What Changes

- Добавить манифест расширения OpenChamber в `package.json` (`apiVersion: 1`, `engines.openchamber: ">=2.6.0"`, `contributes.panel`, `contributes.service` с `provides: ["quota"]`, `contributes.quota.providers: ["google-ai-plan"]`) и SVG-иконку `assets/icon.svg`.
- Реализовать на TypeScript (`src/`) локальный HTTP-сервис quota-провайдера, обрабатывающий `GET /health` и `POST /quota` (`method: "usage.read"`) с проверкой `OPENCHAMBER_SERVICE_TOKEN` и возвращающий ответ, строго совместимый с `quotaProviderSchemasV1`.
- Реализовать клиент для `GET https://generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota` (Bearer-авторизация без `DPoP`, `User-Agent: opencode/<semver>`, таймаут 5 с, 60-секундный кэш только успешных ответов по access-токену) с нормализацией общего месячного окна (`monthly`) и долей по моделям (`usage.models` с `usedPercent: null` и `valueLabel`).
- Настроить сборку TypeScript в самодостаточный закоммиченный ESM-бандл `service/main.js` без runtime-зависимостей и проверку синхронности бандла с `src/`.
- Добавить автоматические тесты (unit и HTTP-контракт) и обновить `README.md` инструкциями по установке и разработке.

## Out of Scope

- Интеграция с Google Antigravity (`agy` CLI / `cloudcode-pa`) и отображение его 5-часовых/недельных окон (это отдельный независимый бакет квот, для которого уже есть сторонние расширения).
- Отображение расходов по Gemini API-ключу через Google Cloud Billing / BigQuery.
- Самостоятельное обновление OAuth-токенов Google (DPoP-ключи не передаются расширению через `readOpenCodeCredentials`, прямое чтение приватных файлов OpenCode и запрос права `provides: ["opencode"]` исключены).
- Поддержка VS Code-версии OpenChamber (она не загружает расширения OpenChamber).

## Capabilities

### New Capabilities

- `google-ai-plan-quota`: сервис квот OpenChamber для провайдера `google-ai-plan`, получающий OAuth-токен от хоста, запрашивающий `v1alpha:getUsagePerUserQuota` и возвращающий месячный лимит, время сброса и доли расхода по моделям в строгом формате OpenChamber Quota Provider v1.

### Modified Capabilities

<!-- Новых изменений в существующих спеках нет -->

## Impact

- Новые файлы в репозитории: `package.json`, `tsconfig.json`, `src/*`, закоммиченный бандл `service/main.js`, `assets/icon.svg`, `test/*`, обновление `README.md`.
- Внешний API: read-only `GET https://generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota` (Google Generative Language API).
- Зависимости: нулевые runtime-зависимости (`dependencies` отсутствуют); только `devDependencies` для TypeScript, типов Node и сборки бандла.
