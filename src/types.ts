export const QUOTA_PROVIDER_WIRE_VERSION = 1 as const;
export const QUOTA_PROVIDER_METHOD = 'usage.read' as const;
export const QUOTA_PROVIDER_PATH = '/quota' as const;

export const QUOTA_PROVIDER_ERROR_MESSAGE_MAX = 2_000;
export const QUOTA_PROVIDER_LABEL_MAX = 128;
export const QUOTA_PROVIDER_NAME_MAX = 128;
export const QUOTA_PROVIDER_WINDOWS_MAX = 32;
export const QUOTA_PROVIDER_MODELS_MAX = 64;

export interface QuotaProviderOAuthCredential {
  type: 'oauth';
  access: string;
  refresh?: string;
  expires?: number;
  methodID?: string;
  [key: string]: unknown;
}

export type QuotaProviderCredential = Record<string, unknown>;

export interface QuotaProviderRequest {
  v: typeof QUOTA_PROVIDER_WIRE_VERSION;
  requestId: string;
  method: typeof QUOTA_PROVIDER_METHOD;
  provider: string;
  input: {
    credentials: Record<string, QuotaProviderCredential>;
  };
}

export interface QuotaProviderWindow {
  usedPercent: number | null;
  windowSeconds?: number | null;
  resetAt?: number | null;
  valueLabel?: string | null;
  creditsUsed?: number;
}

export interface QuotaProviderModelUsage {
  windows: Record<string, QuotaProviderWindow>;
}

export interface QuotaProviderUsage {
  windows: Record<string, QuotaProviderWindow>;
  models?: Record<string, QuotaProviderModelUsage>;
}

export interface QuotaProviderUsageData {
  ok: boolean;
  configured: boolean;
  error?: string;
  planLabel?: string | null;
  usage: QuotaProviderUsage | null;
}

export interface QuotaProviderErrorBody {
  message: string;
  status?: number;
  code?: string;
}

export type QuotaProviderResult =
  | { ok: true; data: QuotaProviderUsageData }
  | { ok: false; error: QuotaProviderErrorBody };

export interface GoogleModelUsageRaw {
  modelId?: unknown;
  usedPercentage?: unknown;
}

export interface GooglePerUserQuotaResponseRaw {
  remainingPercentage?: unknown;
  resetTime?: unknown;
  modelUsages?: unknown;
}
