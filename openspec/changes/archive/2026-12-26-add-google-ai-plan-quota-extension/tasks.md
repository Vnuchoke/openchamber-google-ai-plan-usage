# Tasks

## 1. Манифест расширения, ассеты и инфраструктура TypeScript

- [x] 1.1 Создать `package.json` (с манифестом `openchamber` v1, нулевыми `dependencies`, `devDependencies`: `typescript`, `@types/node`, `esbuild`, и скриптами `typecheck`, `build`, `check:bundle`, `test`), `tsconfig.json`, `.gitignore` (`node_modules/`) и установить dev-зависимости; проверить, что `npm run typecheck` завершается без ошибок на стартовой конфигурации.
- [x] 1.2 Создать SVG-иконку `assets/icon.svg` и unit-тест валидации манифеста (`test/manifest.test.mjs`), проверяющий обязательные поля `openchamber` (`apiVersion`, `engines.openchamber`, `panel.id` <= 28 символов, `service.entry`, `service.provides`, `quota.providers`), наличие `assets/icon.svg` и отсутствие `dependencies`; убедиться, что тест проходит.

## 2. Клиент Google API, нормализация и кэширование

- [x] 2.1 Реализовать `src/types.ts` (строгие типы протокола OpenChamber Quota Provider v1 и сырого ответа Google API) и `src/google-quota.ts` (запрос `GET https://generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota` с Bearer без DPoP, `User-Agent: opencode/0.0.0`, таймаутом 5 с, округлением до 0.1%, маппингом известных моделей, `usage.models` с `usedPercent: null` и `valueLabel`, усечением лимитов схемы и 60-секундным кэшем только успешных ответов по `access`-токену); проверить `npm run typecheck`.
- [x] 2.2 Добавить unit-тесты `test/google-quota.test.mjs`, покрывающие: успешный ответ с `resetTime` и сортировкой `modelUsages`, `usedPercent === 0` (опускание моделей), отсутствие/невалидный `remainingPercentage` и пустое `{}` (запрет на `0%/100%`), HTTP `401` (истёкший токен, `configured: true`, без кэша), `403`/`429`/`500`/таймаут/сетевую ошибку (без утечки токена и без кэша), хит кэша в пределах 60 с, истечение TTL и смену токена, а также проверку `.strict()`-ограничений схемы; убедиться, что все тесты проходят.

## 3. Локальный HTTP-сервис OpenChamber (`GET /health`, `POST /quota`)

- [x] 3.1 Реализовать `src/server.ts` (`createQuotaServer` на `node:http` с проверкой `Authorization: Bearer <OPENCHAMBER_SERVICE_TOKEN>`, валидацией тела `POST /quota` по v1 / `usage.read`, обработкой отсутствующего или не-OAuth `google-ai-plan` как `configured: false`, защитой от невалидного JSON и слишком больших тел) и `src/main.ts` (запуск на `127.0.0.1:${OPENCHAMBER_SERVICE_PORT}` с обработкой `SIGINT`/`SIGTERM`); проверить `npm run typecheck`.
- [x] 3.2 Добавить интеграционные HTTP-тесты `test/server.test.mjs` (поднятие локального сервера на эфемерном порту с моком Google API), проверяющие `GET /health` (200 и 401), `POST /quota` (401 при неверном токене, 400 при битом JSON / неверном `v` / `method`, `configured: false` без креденшала `google-ai-plan`, полный успешный ответ и 401 от Google); убедиться, что тесты проходят.

## 4. Сборка бандла, документация и сквозная проверка

- [x] 4.1 Собрать самодостаточный ESM-бандл `service/main.js` через `npm run build`, добавить скрипт проверки актуальности бандла (`npm run check:bundle`) и smoke-тест запуска собранного `service/main.js` как дочернего процесса с `OPENCHAMBER_SERVICE_PORT` и `OPENCHAMBER_SERVICE_TOKEN` (аналогично хосту OpenChamber); убедиться, что `npm run check:bundle` и smoke-тест проходят.
- [x] 4.2 Обновить `README.md` инструкциями по установке расширения в OpenChamber по GitHub URL (`https://github.com/Vnuchoke/openchamber-google-ai-plan-usage`), описанием поведения (месячный лимит, доли моделей, поведение при истечении OAuth-токена) и командами разработки (`npm run build`, `npm test`, `npm run check:bundle`); проверить, что все описанные команды выполняются без ошибок.
- [x] 4.3 Прогнать полный набор проверок (`npm run typecheck`, `npm run build`, `npm run check:bundle`, `npm test`) и убедиться, что все проверки зелёные и `service/main.js` синхронен с `src/`.

## Workflow follow-up

- После реализации всех задач в свежей сессии (`/openspec-apply-change`) выполнить проверку `/openspec-verify-change` и архивацию `/openspec-archive-change`.
