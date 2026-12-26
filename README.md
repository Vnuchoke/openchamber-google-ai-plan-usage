# OpenChamber Google AI Plan Usage

An [OpenChamber](https://openchamber.dev/) quota provider extension that displays the remaining monthly allowance, reset time, and per-model usage shares for OpenCode's `google-ai-plan` (Google AI Ultra) provider.

## Install

Requires OpenChamber `>=2.6.0` (Web or Desktop; VS Code builds do not load OpenChamber extensions) and an active `google-ai-plan` OAuth login in OpenCode.

1. Open OpenChamber **Settings → Extensions**.
2. Install from GitHub URL:

```text
https://github.com/Vnuchoke/openchamber-google-ai-plan-usage
```

3. Approve the `quota` service permission for `google-ai-plan`.

`service/main.js` is committed as a self-contained ESM bundle with zero runtime dependencies, so installation does not run `npm install` or a build step.

## Behavior

- Calls `GET https://generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota` using only the `google-ai-plan` OAuth access token supplied by OpenChamber (`Authorization: Bearer <access>`, `User-Agent: opencode/0.0.0`, no `DPoP` header, 5 s timeout). Never reads private OpenCode credential files or uses internal `cloudcode-pa`/Antigravity APIs.
- Reports the monthly window (`usage.windows.monthly`) with `usedPercent` rounded to `0.1%` and `resetAt` parsed from `resetTime`.
- When `usedPercent > 0`, lists per-model shares in `usage.models` sorted descending with `usedPercent: null` and `valueLabel: "<share>% of usage"` (omitted when `usedPercent === 0`).
- Caches only successful responses in memory for 60 seconds keyed by access token; token changes and errors bypass the cache.
- If the payload is empty or lacks a valid `remainingPercentage`, reports usage as temporarily unavailable instead of returning `0%` or `100%`.
- OpenChamber does not pass DPoP keys to quota extensions, so the extension cannot refresh expired OAuth tokens itself. On Google HTTP `401`, it reports that the token expired; sending a message on a Google AI Ultra model or reconnecting in OpenCode refreshes it.

## Development

```bash
npm install
npm run typecheck
npm run build
npm run check:bundle
npm test
```

Always commit the rebuilt `service/main.js` whenever files in `src/` change. `npm run check:bundle` verifies it is up to date.

## Related

- Feature request in OpenChamber: [openchamber/openchamber#9512](https://github.com/openchamber/openchamber/issues/9512)
- Upstream OpenCode PR: [anomalyco/opencode#70283](https://github.com/anomalyco/opencode/pull/70283)
