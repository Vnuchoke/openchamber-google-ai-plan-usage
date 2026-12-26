# OpenChamber Google AI Plan Usage

An [OpenChamber](https://openchamber.dev/) quota extension that displays the remaining monthly allowance, reset time, and per-model breakdown for OpenCode's `google-ai-plan` (Google AI Ultra) provider.

> **Status:** Work in progress. Initial repository setup only — extension implementation has not been added yet.

## Planned Behavior

- Declares an OpenChamber quota provider service for `google-ai-plan`.
- Uses the `google-ai-plan` OAuth credential already stored in OpenCode (no separate login or Antigravity/`cloudcode-pa` API).
- Queries `https://generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota` and returns `QuotaProviderUsageData` so OpenChamber renders the card in **Settings → Usage**, **Work Status**, desktop tray, and `openchamber_usage`.

## Related

- Feature request in OpenChamber: [openchamber/openchamber#9512](https://github.com/openchamber/openchamber/issues/9512)
- Upstream OpenCode PR: [anomalyco/opencode#70283](https://github.com/anomalyco/opencode/pull/70283)
