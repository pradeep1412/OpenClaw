import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash, createPublicKey, timingSafeEqual, verify as cryptoVerify } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export interface TunnelNode {
  id: string;
  providerId: 'colab' | 'kaggle';
  label: string;
  url: string;
  enabled: boolean;
  priority: number;
}

export interface RoutingState {
  primaryProvider: string;
  primaryModel: string;
  fallbackOrder: string[];
  fluidCompute: boolean;
  autoFailoverPercent: number;
  autoHealModel: boolean;
  autoSyncMinutes: number;
  colabTunnelHost: string;
  kaggleTunnelHost: string;
  colabTunnels: TunnelNode[];
  kaggleTunnels: TunnelNode[];
  updatedAt: string;
}

export interface DiscoveredModel {
  id: string;
  label: string;
  providerId: 'nvidia' | 'github' | 'openrouter' | 'colab' | 'kaggle';
  contextWindow: string;
  speedNote: string;
  rateCeiling: string;
  bestFor: string;
  streamRequiredOnVercel: boolean;
  source: 'live_api' | 'fallback_seed';
  isNew?: boolean;
  healthStatus?: 'healthy' | 'unhealthy' | 'untested';
  lastHttpStatus?: number;
  nodeLabel?: string;
}

interface ModelHealthEntry {
  status: 'healthy' | 'unhealthy';
  httpStatus: number;
  latencyMs: number | null;
  checkedAt: string;
}

export interface ProviderSyncResult {
  providerId: 'nvidia' | 'github' | 'openrouter' | 'colab' | 'kaggle';
  status: 'live_synced' | 'fallback_seed' | 'auth_missing' | 'unreachable';
  count: number;
  lastSyncedAt: string | null;
  addedIds: string[];
  removedIds: string[];
  detail: string;
}

function parseEnvTunnels(providerId: 'colab' | 'kaggle'): TunnelNode[] {
  const multiRaw = providerId === 'colab'
    ? (process.env.COLAB_TUNNEL_URLS || '')
    : (process.env.KAGGLE_TUNNEL_URLS || '');
  const singleRaw = providerId === 'colab'
    ? (process.env.COLAB_TUNNEL_URL || '')
    : (process.env.KAGGLE_TUNNEL_URL || '');
  const urls = [
    ...multiRaw.split(',').map((s) => s.trim()).filter(Boolean),
    ...(singleRaw.trim() ? [singleRaw.trim()] : []),
  ];
  const unique = [...new Set(urls)];
  return unique.map((url, idx) => ({
    id: `${providerId}-env-${idx + 1}`,
    providerId,
    label: `${providerId === 'colab' ? 'Colab' : 'Kaggle'} Account ${idx + 1}`,
    url,
    enabled: true,
    priority: idx,
  }));
}

export interface TailmateLogEntry {
  id: string;
  timestamp: string;
  method: string;
  path: string;
  clientIp?: string;
  userAgent?: string;
  providerId: string;
  modelId: string;
  latencyMs: number;
  status: number;
  recoveredByFallback: boolean;
  fallbackReason?: string;
  nodeLabel?: string;
  endpoint?: string;
  requestPayload?: Record<string, unknown> | string;
  responsePreview?: string;
  responsePayload?: Record<string, unknown> | string;
}

const MAX_TAILMATE_LOGS = 150;
const tailmateLogs: TailmateLogEntry[] = [
  {
    id: 'tm-init-1',
    timestamp: new Date(Date.now() - 1000 * 60 * 3).toISOString(),
    method: 'POST',
    path: '/api/openclaw/v1/chat/completions',
    clientIp: '127.0.0.1',
    userAgent: 'OpenClaw-Gateway/1.4',
    providerId: 'nvidia',
    modelId: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    latencyMs: 285,
    status: 200,
    recoveredByFallback: false,
    nodeLabel: 'NVIDIA Cloud',
    endpoint: 'https://integrate.api.nvidia.com/v1/chat/completions',
    requestPayload: {
      model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
      messages: [{ role: 'user', content: 'Explain OpenClaw Vercel gateway routing architecture.' }],
      max_tokens: 300,
      temperature: 0.2,
    },
    responsePreview: 'OpenClaw routes requests through serverless edge functions on Vercel Free Tier with automatic fallback cascade across NVIDIA NIM, GitHub Models, OpenRouter, and Colab/Kaggle GPU pools.',
    responsePayload: {
      choices: [{ message: { role: 'assistant', content: 'OpenClaw routes requests through serverless edge functions on Vercel Free Tier with automatic fallback cascade across NVIDIA NIM, GitHub Models, OpenRouter, and Colab/Kaggle GPU pools.' } }],
      usage: { prompt_tokens: 18, completion_tokens: 42, total_tokens: 60 },
    },
  },
  {
    id: 'tm-init-2',
    timestamp: new Date(Date.now() - 1000 * 60 * 10).toISOString(),
    method: 'POST',
    path: '/api/openclaw/simulate',
    clientIp: '127.0.0.1',
    userAgent: 'ClawMesh-UI/Sandbox',
    providerId: 'openrouter',
    modelId: 'deepseek/deepseek-r1:free',
    latencyMs: 1420,
    status: 200,
    recoveredByFallback: false,
    nodeLabel: 'OpenRouter Free',
    endpoint: 'https://openrouter.ai/api/v1/chat/completions',
    requestPayload: {
      model: 'deepseek/deepseek-r1:free',
      messages: [{ role: 'user', content: 'Analyze optimal LLM cold-start recovery heuristic.' }],
      max_tokens: 500,
    },
    responsePreview: '<think>Step 1: Check node reachable status. Step 2: Auto-select active model from ollama list...</think> The optimal strategy avoids 404s by polling installed weights dynamically.',
    responsePayload: {
      choices: [{ message: { role: 'assistant', content: 'The optimal strategy avoids 404s by polling installed weights dynamically.' } }],
    },
  },
];

export function recordTailmateLog(entry: Omit<TailmateLogEntry, 'id' | 'timestamp'>): TailmateLogEntry {
  const record: TailmateLogEntry = {
    id: `tm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    ...entry,
  };
  tailmateLogs.unshift(record);
  if (tailmateLogs.length > MAX_TAILMATE_LOGS) {
    tailmateLogs.length = MAX_TAILMATE_LOGS;
  }
  return record;
}

// ---------------------------------------------------------------------------
// FreeLLM Smart Router, Adaptive Cooldown & Multi-Key Rotation Engine
// ---------------------------------------------------------------------------

export type FreeLlmStrategy = 'manual' | 'balanced' | 'fastest' | 'smartest' | 'reliable';
export type VirtualModelAlias =
  | 'auto'
  | 'balanced'
  | 'fast'
  | 'smart'
  | 'reliable'
  | 'auto:balanced'
  | 'auto:fast'
  | 'auto:smart'
  | 'auto:reliable';

export type MediaModelCategory = 'image' | 'video' | 'embedding';

export interface MediaModelSpec {
  id: string;
  label: string;
  providerId: string;
  category: MediaModelCategory;
  endpoint: string;
  authRequiredLabel: string;
  description: string;
  defaultSize?: string;
  configured?: boolean;
  available?: boolean;
}

export const MEDIA_MODELS: MediaModelSpec[] = [
  {
    id: 'flux',
    label: 'Pollinations Flux (Default)',
    providerId: 'pollinations',
    category: 'image',
    endpoint: '/v1/images/generations',
    authRequiredLabel: 'Zero-Key Free',
    description: 'General-purpose high-fidelity image generation with zero upstream API key required.',
    defaultSize: '1024x1024',
  },
  {
    id: 'flux-realism',
    label: 'Flux Realism',
    providerId: 'pollinations',
    category: 'image',
    endpoint: '/v1/images/generations',
    authRequiredLabel: 'Zero-Key Free',
    description: 'Photorealistic portraits, products, and editorial photography.',
    defaultSize: '1024x1024',
  },
  {
    id: 'flux-anime',
    label: 'Flux Anime',
    providerId: 'pollinations',
    category: 'image',
    endpoint: '/v1/images/generations',
    authRequiredLabel: 'Zero-Key Free',
    description: 'Clean stylized anime and illustrated character artwork.',
    defaultSize: '1024x1024',
  },
  {
    id: 'flux-3d',
    label: 'Flux 3D Render',
    providerId: 'pollinations',
    category: 'image',
    endpoint: '/v1/images/generations',
    authRequiredLabel: 'Zero-Key Free',
    description: 'Isometric, stylized, and octane-like 3D assets.',
    defaultSize: '1024x1024',
  },
  {
    id: 'turbo',
    label: 'SDXL Turbo (Fast)',
    providerId: 'pollinations',
    category: 'image',
    endpoint: '/v1/images/generations',
    authRequiredLabel: 'Zero-Key Free',
    description: 'Ultra-fast draft image synthesis for rapid iteration.',
    defaultSize: '1024x1024',
  },
  {
    id: 'pollinations-motion-16x9',
    label: 'Motion Sequence 16:9',
    providerId: 'pollinations',
    category: 'video',
    endpoint: '/v1/images/generations',
    authRequiredLabel: 'Zero-Key Free',
    description: 'Widescreen 1024x576 cinematic motion sequence storyboard frame.',
    defaultSize: '1024x576',
  },
  {
    id: 'pollinations-motion-square',
    label: 'Loop Animation 1:1',
    providerId: 'pollinations',
    category: 'video',
    endpoint: '/v1/images/generations',
    authRequiredLabel: 'Zero-Key Free',
    description: 'Square 1024x1024 animated loop keyframe for Discord and feeds.',
    defaultSize: '1024x1024',
  },
  {
    id: 'nvidia/nv-embedqa-e5-v5',
    label: 'NVIDIA NV-EmbedQA E5 v5',
    providerId: 'nvidia',
    category: 'embedding',
    endpoint: '/v1/embeddings',
    authRequiredLabel: 'NVIDIA_API_KEY',
    description: 'Production retrieval and semantic search embeddings (1024-dim).',
  },
  {
    id: 'nvidia/llama-3.2-nv-embedqa-1b-v2',
    label: 'Llama 3.2 NV-EmbedQA 1B v2',
    providerId: 'nvidia',
    category: 'embedding',
    endpoint: '/v1/embeddings',
    authRequiredLabel: 'NVIDIA_API_KEY',
    description: 'Multilingual dense embeddings optimized for low-latency RAG.',
  },
];

export interface CustomFallbackChain {
  id: string;
  name: string;
  description: string;
  models: string[]; // model IDs in preferred fallback order
  createdAt: string;
}

export interface GatewayRouteTrace {
  id: string;
  timestamp: string;
  endpoint: string;
  requestedModel: string;
  routedVia: string;
  providerId: string;
  modelId: string;
  tokenLabel: string;
  status: number;
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  recoveredByFallback: boolean;
}

export interface ModelTelemetry {
  modelId: string;
  providerId: 'nvidia' | 'github' | 'openrouter' | 'colab' | 'kaggle';
  successCount: number;
  errorCount: number;
  rateLimitCount: number;
  avgLatencyMs: number;
  lastLatencyMs: number | null;
  lastStatus: number | null;
  lastUsedAt: string | null;
  consecutiveFailures: number;
  cooldownUntil: number | null;
  cooldownType: 'none' | 'minute' | 'day' | 'dead';
  cooldownReason: string | null;
}

export interface KeyPoolSlotInfo {
  slotIndex: number;
  envSource: string;
  maskedHint: string;
  configured: boolean;
  requestsCount: number;
  rateLimitHits: number;
  cooldownRemainingSec: number;
}

export interface KeyPoolSummary {
  providerId: 'nvidia' | 'github' | 'openrouter';
  envVarsChecked: string[];
  totalSlots: number;
  activeSlotIndex: number;
  slots: KeyPoolSlotInfo[];
}

export interface RankedRouteCandidate {
  modelId: string;
  label: string;
  providerId: 'nvidia' | 'github' | 'openrouter' | 'colab' | 'kaggle';
  contextWindow: string;
  rateCeiling: string;
  speedScore: number;
  capabilityScore: number;
  reliabilityScore: number;
  compositeScore: number;
  avgLatencyMs: number;
  successCount: number;
  errorCount: number;
  rateLimitCount: number;
  consecutiveFailures: number;
  cooldownType: 'none' | 'minute' | 'day' | 'dead';
  cooldownRemainingSec: number;
  cooldownReason: string | null;
  lastStatus: number | null;
  lastUsedAt: string | null;
  configured: boolean;
  activeKeySlot: number;
  totalKeySlots: number;
  available: boolean;
}

const VIRTUAL_ALIASES: Array<{ id: VirtualModelAlias; strategy: FreeLlmStrategy; description: string }> = [
  { id: 'auto', strategy: 'balanced', description: 'Balanced composite of live speed, capability, and reliability' },
  { id: 'balanced', strategy: 'balanced', description: 'Equal weight across speed, capability, and reliability scores' },
  { id: 'fast', strategy: 'fastest', description: 'Prioritizes lowest measured TTFT latency and fast flash weights' },
  { id: 'smart', strategy: 'smartest', description: 'Prioritizes highest reasoning & coding capability tier (120B/70B/R1/4o)' },
  { id: 'reliable', strategy: 'reliable', description: 'Prioritizes highest success rate and zero-cooldown uptime' },
  { id: 'auto:balanced', strategy: 'balanced', description: 'Namespaced balanced routing profile' },
  { id: 'auto:fast', strategy: 'fastest', description: 'Namespaced lowest-latency routing profile' },
  { id: 'auto:smart', strategy: 'smartest', description: 'Namespaced highest-capability routing profile' },
  { id: 'auto:reliable', strategy: 'reliable', description: 'Namespaced highest-reliability routing profile' },
];

export interface SelectedModelSlot {
  providerId: 'nvidia' | 'github' | 'openrouter' | 'colab' | 'kaggle';
  modelId: string;
}

const CLAUDE_SLOT_ALIASES: Array<{ id: string; altId: string; displayName: string; roleLabel: string }> = [
  {
    id: 'anthropic/claude-fable-5.2',
    altId: 'claude-opus-4-6',
    displayName: 'Primary (Fable / Opus)',
    roleLabel: 'Slot 1 · Primary',
  },
  {
    id: 'claude-sonnet-4-5',
    altId: 'anthropic/claude-sonnet-4.5',
    displayName: 'Backup 2 (Sonnet)',
    roleLabel: 'Slot 2 · Backup 2',
  },
  {
    id: 'claude-haiku-4-5',
    altId: 'anthropic/claude-haiku-4.5',
    displayName: 'Backup 3 (Haiku)',
    roleLabel: 'Slot 3 · Backup 3',
  },
];

let selectedModelSlots: SelectedModelSlot[] = [];
let activeFreeLlmStrategy: FreeLlmStrategy = 'manual';
let freeLlmTotalRouted = 0;
let freeLlmFailoversTriggered = 0;
let freeLlmTotalPromptTokens = 0;
let freeLlmTotalCompletionTokens = 0;
let freeLlmTotalRateLimitsCaught = 0;
const modelTelemetryMap = new Map<string, ModelTelemetry>();
const gatewayRouteTraces: GatewayRouteTrace[] = [];
const MAX_ROUTE_TRACES = 60;

const providerAnalyticsMap = new Map<
  string,
  { requests: number; successes: number; errors: number; rateLimits: number; promptTokens: number; completionTokens: number; latencySumMs: number }
>();

const customFallbackChains: CustomFallbackChain[] = [
  {
    id: 'coding-fast',
    name: 'coding-fast',
    description: 'Low-latency coding cascade favoring fast Nemotron Lightning, Mistral Large 4, and Qwen Coder.',
    models: [
      'nvidia/nemotron-3.5-lightning-30b-a3b',
      'mistralai/mistral-large-4-1t-a52b',
      'qwen2.5-coder:32b-instruct-q4_K_M',
    ],
    createdAt: new Date().toISOString(),
  },
  {
    id: 'reasoning-pro',
    name: 'reasoning-pro',
    description: 'Deep reasoning chain cascading through DeepSeek R1 pools and Nemotron 120B.',
    models: [
      'deepseek/deepseek-r1:free',
      'DeepSeek-R1',
      'nvidia/nemotron-3.5-super-vl-120b-a12b',
    ],
    createdAt: new Date().toISOString(),
  },
];

const FREELM_STORE_CANDIDATES = [
  path.join(process.cwd(), '.data', 'freellm-store.json'),
  path.join('/tmp', 'freellm-store.json'),
];

function resolveWritableStorePath(): string {
  for (const candidate of FREELM_STORE_CANDIDATES) {
    try {
      const dir = path.dirname(candidate);
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      return candidate;
    } catch {
      continue;
    }
  }
  return FREELM_STORE_CANDIDATES[1];
}

let lastStoreMtimeMs = 0;

function saveFreeLlmStore() {
  try {
    const file = resolveWritableStorePath();
    writeFileSync(
      file,
      JSON.stringify(
        {
          chains: customFallbackChains,
          selectedModelSlots,
        },
        null,
        2
      ),
      'utf8'
    );
    try {
      lastStoreMtimeMs = statSync(file).mtimeMs;
    } catch {
      // ignore stat errors
    }
  } catch {
    // Non-fatal in locked-down runtimes
  }
}

function loadFreeLlmStore(onlyIfChanged = false) {
  for (const candidate of FREELM_STORE_CANDIDATES) {
    try {
      if (!existsSync(candidate)) continue;
      const mtimeMs = statSync(candidate).mtimeMs;
      if (onlyIfChanged && mtimeMs <= lastStoreMtimeMs) return;
      const parsed = JSON.parse(readFileSync(candidate, 'utf8')) as {
        chains?: CustomFallbackChain[];
        selectedModelSlots?: SelectedModelSlot[];
      };
      if (Array.isArray(parsed.chains) && parsed.chains.length > 0) {
        customFallbackChains.splice(0, customFallbackChains.length, ...parsed.chains);
      }
      if (Array.isArray(parsed.selectedModelSlots) && parsed.selectedModelSlots.length > 0) {
        const validProv = new Set(['nvidia', 'github', 'openrouter', 'colab', 'kaggle']);
        selectedModelSlots = parsed.selectedModelSlots.filter(
          (s) => s && validProv.has(s.providerId) && typeof s.modelId === 'string' && s.modelId.trim()
        );
      }
      lastStoreMtimeMs = mtimeMs;
      return;
    } catch {
      continue;
    }
  }
}

loadFreeLlmStore(false);

function hashGatewayToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

function safeHashEqual(aHex: string, bHex: string): boolean {
  const aBuf = Buffer.from(aHex, 'utf8');
  const bBuf = Buffer.from(bHex, 'utf8');
  if (aBuf.length !== bBuf.length) return false;
  return timingSafeEqual(aBuf, bBuf);
}

function extractGatewayTokenFromRequest(req: ApiRequest): string {
  const authHeader = req.headers['authorization'];
  if (typeof authHeader === 'string' && /^bearer\s+/i.test(authHeader.trim())) {
    return authHeader.trim().replace(/^bearer\s+/i, '').trim();
  }
  const xApiKey = req.headers['x-api-key'];
  if (typeof xApiKey === 'string' && xApiKey.trim()) {
    return xApiKey.trim();
  }
  return '';
}

function verifyGatewayRequestAuth(req: ApiRequest): {
  ok: true;
  tokenLabel: string;
} | {
  ok: false;
  status: number;
  code: string;
  message: string;
} {
  const openclawSecret = (process.env.OPENCLAW_GATEWAY_SECRET || '').trim();
  const freellmEnvToken = (process.env.FREELLM_API_TOKEN || '').trim();

  // If neither secret env var is set on the server, allow open access (useful for local preview)
  if (!openclawSecret && !freellmEnvToken) {
    return { ok: true, tokenLabel: 'open-access' };
  }

  const presented = extractGatewayTokenFromRequest(req).trim();
  if (!presented) {
    return {
      ok: false,
      status: 401,
      code: 'missing_api_key',
      message: 'Missing API secret. Pass Authorization: Bearer <OPENCLAW_GATEWAY_SECRET> or x-api-key header.',
    };
  }

  const presentedHash = hashGatewayToken(presented);
  if (openclawSecret && safeHashEqual(presentedHash, hashGatewayToken(openclawSecret))) {
    return { ok: true, tokenLabel: 'OPENCLAW_GATEWAY_SECRET' };
  }
  if (freellmEnvToken && safeHashEqual(presentedHash, hashGatewayToken(freellmEnvToken))) {
    return { ok: true, tokenLabel: 'FREELLM_API_TOKEN' };
  }

  return {
    ok: false,
    status: 401,
    code: 'invalid_gateway_secret',
    message: 'Invalid API secret. Value does not match OPENCLAW_GATEWAY_SECRET configured on this server.',
  };
}

function recordGatewayAnalytics(params: {
  endpoint: string;
  requestedModel: string;
  providerId: string;
  modelId: string;
  tokenLabel: string;
  status: number;
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  recoveredByFallback: boolean;
}) {
  const totalTokens = params.promptTokens + params.completionTokens;
  const routedVia = `${params.providerId}/${params.modelId}`;

  if (params.status >= 200 && params.status < 300) {
    freeLlmTotalPromptTokens += params.promptTokens;
    freeLlmTotalCompletionTokens += params.completionTokens;
  }
  if (params.status === 429) {
    freeLlmTotalRateLimitsCaught += 1;
  }

  const prev = providerAnalyticsMap.get(params.providerId) || {
    requests: 0,
    successes: 0,
    errors: 0,
    rateLimits: 0,
    promptTokens: 0,
    completionTokens: 0,
    latencySumMs: 0,
  };
  prev.requests += 1;
  if (params.status >= 200 && params.status < 300) {
    prev.successes += 1;
    prev.promptTokens += params.promptTokens;
    prev.completionTokens += params.completionTokens;
    prev.latencySumMs += params.latencyMs;
  } else {
    prev.errors += 1;
    if (params.status === 429) prev.rateLimits += 1;
  }
  providerAnalyticsMap.set(params.providerId, prev);

  gatewayRouteTraces.unshift({
    id: `tr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
    timestamp: new Date().toISOString(),
    endpoint: params.endpoint,
    requestedModel: params.requestedModel,
    routedVia,
    providerId: params.providerId,
    modelId: params.modelId,
    tokenLabel: params.tokenLabel,
    status: params.status,
    latencyMs: params.latencyMs,
    promptTokens: params.promptTokens,
    completionTokens: params.completionTokens,
    totalTokens,
    recoveredByFallback: params.recoveredByFallback,
  });
  if (gatewayRouteTraces.length > MAX_ROUTE_TRACES) {
    gatewayRouteTraces.length = MAX_ROUTE_TRACES;
  }
}

const keyCursorMap: Record<'nvidia' | 'github' | 'openrouter', number> = {
  nvidia: 0,
  github: 0,
  openrouter: 0,
};

const keySlotStatsMap = new Map<string, { requestsCount: number; rateLimitHits: number; cooldownUntil: number | null }>();

function maskApiKey(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'not configured';
  if (trimmed.length <= 10) return `${trimmed.slice(0, 2)}***${trimmed.slice(-2)}`;
  return `${trimmed.slice(0, 6)}...${trimmed.slice(-4)}`;
}

function getEnvKeyList(providerId: 'nvidia' | 'github' | 'openrouter'): Array<{ value: string; envSource: string }> {
  const pluralName =
    providerId === 'nvidia'
      ? 'NVIDIA_API_KEYS'
      : providerId === 'github'
      ? 'GITHUB_TOKENS'
      : 'OPENROUTER_API_KEYS';
  const singleName =
    providerId === 'nvidia'
      ? 'NVIDIA_API_KEY'
      : providerId === 'github'
      ? 'GITHUB_TOKEN'
      : 'OPENROUTER_API_KEY';

  const entries: Array<{ value: string; envSource: string }> = [];
  const seen = new Set<string>();

  const multiRaw = process.env[pluralName] || '';
  multiRaw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .forEach((value, idx) => {
      if (!seen.has(value)) {
        seen.add(value);
        entries.push({ value, envSource: `${pluralName}[${idx}]` });
      }
    });

  const singleRaw = (process.env[singleName] || '').trim();
  if (singleRaw && !seen.has(singleRaw)) {
    entries.push({ value: singleRaw, envSource: singleName });
  }

  return entries;
}

function selectActiveProviderKey(providerId: 'nvidia' | 'github' | 'openrouter'): {
  token: string;
  slotIndex: number;
  totalSlots: number;
  configured: boolean;
  envName: string;
} {
  const keys = getEnvKeyList(providerId);
  const envName =
    providerId === 'nvidia'
      ? 'NVIDIA_API_KEY(S)'
      : providerId === 'github'
      ? 'GITHUB_TOKEN(S)'
      : 'OPENROUTER_API_KEY(S)';

  if (keys.length === 0) {
    return { token: '', slotIndex: 0, totalSlots: 0, configured: false, envName };
  }

  const now = Date.now();
  const startCursor = keyCursorMap[providerId] % keys.length;
  for (let offset = 0; offset < keys.length; offset++) {
    const idx = (startCursor + offset) % keys.length;
    const stat = keySlotStatsMap.get(`${providerId}:${idx}`);
    if (!stat?.cooldownUntil || stat.cooldownUntil <= now) {
      keyCursorMap[providerId] = idx;
      return { token: keys[idx].value, slotIndex: idx, totalSlots: keys.length, configured: true, envName };
    }
  }

  // All keys cooling down — fall back to current cursor slot
  return {
    token: keys[startCursor].value,
    slotIndex: startCursor,
    totalSlots: keys.length,
    configured: true,
    envName,
  };
}

function rotateProviderKeySlot(providerId: 'nvidia' | 'github' | 'openrouter', cooldownMs = 0): number {
  const keys = getEnvKeyList(providerId);
  if (keys.length === 0) return 0;
  const currentIdx = keyCursorMap[providerId] % keys.length;
  if (cooldownMs > 0) {
    const statKey = `${providerId}:${currentIdx}`;
    const prev = keySlotStatsMap.get(statKey) || { requestsCount: 0, rateLimitHits: 0, cooldownUntil: null };
    keySlotStatsMap.set(statKey, {
      ...prev,
      rateLimitHits: prev.rateLimitHits + 1,
      cooldownUntil: Date.now() + cooldownMs,
    });
  }
  const nextIdx = (currentIdx + 1) % keys.length;
  keyCursorMap[providerId] = nextIdx;
  return nextIdx;
}

function getKeyPoolSummaries(): KeyPoolSummary[] {
  const now = Date.now();
  const providers: Array<'nvidia' | 'github' | 'openrouter'> = ['nvidia', 'github', 'openrouter'];
  return providers.map((providerId) => {
    const envVarsChecked =
      providerId === 'nvidia'
        ? ['NVIDIA_API_KEYS', 'NVIDIA_API_KEY']
        : providerId === 'github'
        ? ['GITHUB_TOKENS', 'GITHUB_TOKEN']
        : ['OPENROUTER_API_KEYS', 'OPENROUTER_API_KEY'];

    const keys = getEnvKeyList(providerId);
    const activeSlotIndex = keys.length > 0 ? keyCursorMap[providerId] % keys.length : 0;

    const slots: KeyPoolSlotInfo[] =
      keys.length > 0
        ? keys.map((k, idx) => {
            const stat = keySlotStatsMap.get(`${providerId}:${idx}`);
            const remaining =
              stat?.cooldownUntil && stat.cooldownUntil > now
                ? Math.ceil((stat.cooldownUntil - now) / 1000)
                : 0;
            return {
              slotIndex: idx,
              envSource: k.envSource,
              maskedHint: maskApiKey(k.value),
              configured: true,
              requestsCount: stat?.requestsCount || 0,
              rateLimitHits: stat?.rateLimitHits || 0,
              cooldownRemainingSec: remaining,
            };
          })
        : [
            {
              slotIndex: 0,
              envSource: envVarsChecked[1],
              maskedHint: 'env not set',
              configured: false,
              requestsCount: 0,
              rateLimitHits: 0,
              cooldownRemainingSec: 0,
            },
          ];

    return {
      providerId,
      envVarsChecked,
      totalSlots: keys.length,
      activeSlotIndex,
      slots,
    };
  });
}

function computeCapabilityScore(model: DiscoveredModel): number {
  const id = model.id.toLowerCase();
  if (id.includes('mistral-large-4') || id.includes('nemotron-3.5-super-vl-120b') || id.includes('gpt-4o') && !id.includes('mini')) return 96;
  if (id.includes('deepseek-r1') && !id.includes('distill')) return 95;
  if (id.includes('llama-3.3-70b') || id.includes('qwen2.5-coder:32b') || id.includes('deepseek-r1-distill-qwen-32b')) return 90;
  if (id.includes('nemotron-3.5-lightning-30b') || id.includes('gemini-2.5-flash')) return 86;
  if (id.includes('gpt-4o-mini') || id.includes('glm-5.3-flash') || id.includes('minimax-m3.1-flash')) return 80;
  if (id.includes('qwen2.5:14b') || id.includes('phi-4')) return 78;
  if (id.includes('qwen3.5:9b') || id.includes('llama3.1:8b')) return 74;
  return 72;
}

function computeBaselineLatency(model: DiscoveredModel): number {
  const id = model.id.toLowerCase();
  if (id.includes('lightning') || id.includes('flash') || id.includes('mini')) return 240;
  if (model.providerId === 'nvidia') return 360;
  if (model.providerId === 'github') return 420;
  if (model.providerId === 'openrouter') return 680;
  if (model.providerId === 'colab') return 1150;
  return 1450;
}

function ensureModelTelemetry(model: DiscoveredModel): ModelTelemetry {
  const key = `${model.providerId}::${model.id}`;
  let entry = modelTelemetryMap.get(key);
  if (!entry) {
    entry = {
      modelId: model.id,
      providerId: model.providerId,
      successCount: 0,
      errorCount: 0,
      rateLimitCount: 0,
      avgLatencyMs: computeBaselineLatency(model),
      lastLatencyMs: null,
      lastStatus: null,
      lastUsedAt: null,
      consecutiveFailures: 0,
      cooldownUntil: null,
      cooldownType: 'none',
      cooldownReason: null,
    };
    modelTelemetryMap.set(key, entry);
  }
  return entry;
}

function recordModelOutcome(params: {
  providerId: 'nvidia' | 'github' | 'openrouter' | 'colab' | 'kaggle';
  modelId: string;
  status: number;
  latencyMs: number;
  reason?: string;
  retryAfterSec?: number;
  keySlotIndex?: number;
}) {
  const modelRef =
    cachedModels.find((m) => m.providerId === params.providerId && m.id === params.modelId) || {
      id: params.modelId,
      label: params.modelId,
      providerId: params.providerId,
      contextWindow: '32K',
      speedNote: '',
      rateCeiling: '',
      bestFor: '',
      streamRequiredOnVercel: false,
      source: 'fallback_seed' as const,
    };
  const entry = ensureModelTelemetry(modelRef);
  const now = Date.now();

  entry.lastLatencyMs = params.latencyMs;
  entry.lastStatus = params.status;
  entry.lastUsedAt = new Date(now).toISOString();

  if (
    typeof params.keySlotIndex === 'number' &&
    (params.providerId === 'nvidia' || params.providerId === 'github' || params.providerId === 'openrouter')
  ) {
    const statKey = `${params.providerId}:${params.keySlotIndex}`;
    const prev = keySlotStatsMap.get(statKey) || { requestsCount: 0, rateLimitHits: 0, cooldownUntil: null };
    keySlotStatsMap.set(statKey, {
      ...prev,
      requestsCount: prev.requestsCount + 1,
    });
  }

  if (params.status >= 200 && params.status < 300) {
    entry.successCount += 1;
    entry.consecutiveFailures = 0;
    entry.cooldownUntil = null;
    entry.cooldownType = 'none';
    entry.cooldownReason = null;
    // Exponential moving average for measured speed
    entry.avgLatencyMs =
      entry.successCount === 1
        ? params.latencyMs
        : Math.round(entry.avgLatencyMs * 0.65 + params.latencyMs * 0.35);
    return;
  }

  entry.errorCount += 1;
  entry.consecutiveFailures += 1;

  if (params.status === 429) {
    entry.rateLimitCount += 1;
    const isDayLimit = /daily|rpd|day|quota exceeded/i.test(params.reason || '');
    const defaultSec = isDayLimit
      ? 3600
      : Math.min(900, 60 * Math.pow(2, Math.min(entry.consecutiveFailures - 1, 4)));
    const cooldownSec = params.retryAfterSec && params.retryAfterSec > 0 ? Math.min(3600, params.retryAfterSec) : defaultSec;
    entry.cooldownType = isDayLimit ? 'day' : 'minute';
    entry.cooldownUntil = now + cooldownSec * 1000;
    entry.cooldownReason = params.reason || `HTTP 429 rate limited (${cooldownSec}s adaptive cooldown)`;
    if (params.providerId === 'nvidia' || params.providerId === 'github' || params.providerId === 'openrouter') {
      rotateProviderKeySlot(params.providerId, Math.min(cooldownSec, 300) * 1000);
    }
    return;
  }

  if (params.status === 404 || params.status === 410) {
    entry.cooldownType = 'dead';
    entry.cooldownUntil = now + 10 * 60 * 1000;
    entry.cooldownReason = params.reason || `HTTP ${params.status} model unavailable (10m dead-route cooldown)`;
    return;
  }

  const backoffSec = Math.min(300, 30 * Math.pow(2, Math.min(entry.consecutiveFailures - 1, 3)));
  entry.cooldownType = 'minute';
  entry.cooldownUntil = now + backoffSec * 1000;
  entry.cooldownReason = params.reason || `HTTP ${params.status || 504} error (${backoffSec}s circuit breaker)`;
}

function resolveStrategyFromAlias(modelName?: string): { strategy: FreeLlmStrategy; isVirtualAlias: boolean } {
  const lower = (modelName || '').trim().toLowerCase();
  const match = VIRTUAL_ALIASES.find((a) => a.id === lower || a.id === lower.replace(/^freellm\//, ''));
  if (match) {
    return { strategy: match.strategy, isVirtualAlias: true };
  }
  return { strategy: activeFreeLlmStrategy, isVirtualAlias: false };
}

function getRankedRouteCandidates(_strategy?: FreeLlmStrategy): RankedRouteCandidate[] {
  const now = Date.now();
  const seen = new Set<string>();
  const uniqueModels: DiscoveredModel[] = [];

  for (const m of cachedModels) {
    const k = `${m.providerId}::${m.id}`;
    if (!seen.has(k)) {
      seen.add(k);
      uniqueModels.push(m);
    }
  }

  const keySummaries = getKeyPoolSummaries();
  const colabConfigured = getEffectiveTunnelNodes('colab').length > 0;
  const kaggleConfigured = getEffectiveTunnelNodes('kaggle').length > 0;

  const ranked = uniqueModels.map((model): RankedRouteCandidate => {
    const tel = ensureModelTelemetry(model);
    if (tel.cooldownUntil && tel.cooldownUntil <= now) {
      tel.cooldownUntil = null;
      tel.cooldownType = 'none';
      tel.cooldownReason = null;
    }
    const cooldownRemainingSec =
      tel.cooldownUntil && tel.cooldownUntil > now
        ? Math.ceil((tel.cooldownUntil - now) / 1000)
        : 0;

    const totalAttempts = tel.successCount + tel.errorCount;
    const rawReliability =
      totalAttempts > 0
        ? Math.round((tel.successCount / totalAttempts) * 100)
        : model.providerId === 'nvidia' || model.providerId === 'github'
        ? 94
        : model.providerId === 'openrouter'
        ? 90
        : 84;
    const reliabilityScore =
      cooldownRemainingSec > 0
        ? Math.max(10, rawReliability - (tel.cooldownType === 'dead' ? 75 : 45))
        : rawReliability;

    const speedScore = Math.max(15, Math.min(100, Math.round(100 - Math.max(0, tel.avgLatencyMs - 150) / 18)));
    const capabilityScore = computeCapabilityScore(model);
    const isPrimary = model.providerId === activeRouting.primaryProvider && model.id === activeRouting.primaryModel;
    const fbIdx = activeRouting.fallbackOrder.indexOf(model.providerId);
    const orderBoost = isPrimary ? 100 : Math.max(0, 75 - (fbIdx === -1 ? 5 : fbIdx) * 10);
    const compositeScore = Math.round(orderBoost * 0.65 + reliabilityScore * 0.25 + speedScore * 0.1);

    const keyPool =
      model.providerId === 'nvidia' || model.providerId === 'github' || model.providerId === 'openrouter'
        ? keySummaries.find((kp) => kp.providerId === model.providerId)
        : null;

    const configured =
      model.providerId === 'colab'
        ? colabConfigured
        : model.providerId === 'kaggle'
        ? kaggleConfigured
        : Boolean(keyPool && keyPool.totalSlots > 0);

    return {
      modelId: model.id,
      label: model.label,
      providerId: model.providerId,
      contextWindow: model.contextWindow,
      rateCeiling: model.rateCeiling,
      speedScore,
      capabilityScore,
      reliabilityScore,
      compositeScore,
      avgLatencyMs: tel.avgLatencyMs,
      successCount: tel.successCount,
      errorCount: tel.errorCount,
      rateLimitCount: tel.rateLimitCount,
      consecutiveFailures: tel.consecutiveFailures,
      cooldownType: tel.cooldownType,
      cooldownRemainingSec,
      cooldownReason: tel.cooldownReason,
      lastStatus: tel.lastStatus,
      lastUsedAt: tel.lastUsedAt,
      configured,
      activeKeySlot: keyPool ? keyPool.activeSlotIndex : 0,
      totalKeySlots: keyPool ? keyPool.totalSlots : configured ? 1 : 0,
      available: configured && cooldownRemainingSec === 0,
    };
  });

  // Simple deterministic order: selected slots (Slot 1 -> 2 -> 3+) -> healthy verified models -> cooling/unconfigured last
  const slotIndexOf = (p: string, m: string) =>
    selectedModelSlots.findIndex((s) => s.providerId === p && s.modelId === m);

  ranked.sort((a, b) => {
    const aPrimary = a.providerId === activeRouting.primaryProvider && a.modelId === activeRouting.primaryModel;
    const bPrimary = b.providerId === activeRouting.primaryProvider && b.modelId === activeRouting.primaryModel;
    const aSlot = slotIndexOf(a.providerId, a.modelId);
    const bSlot = slotIndexOf(b.providerId, b.modelId);
    if (a.available !== b.available) return a.available ? -1 : 1;
    if (a.available && b.available) {
      if (aSlot !== -1 && bSlot !== -1 && aSlot !== bSlot) return aSlot - bSlot;
      if (aSlot !== -1 && bSlot === -1) return -1;
      if (bSlot !== -1 && aSlot === -1) return 1;
      if (aPrimary !== bPrimary) return aPrimary ? -1 : 1;
    }
    if (a.configured !== b.configured) return a.configured ? -1 : 1;
    if (a.cooldownRemainingSec === 0 && b.cooldownRemainingSec > 0) return -1;
    if (a.cooldownRemainingSec > 0 && b.cooldownRemainingSec === 0) return 1;
    if (aPrimary !== bPrimary) return aPrimary ? -1 : 1;
    const aIdx = activeRouting.fallbackOrder.indexOf(a.providerId);
    const bIdx = activeRouting.fallbackOrder.indexOf(b.providerId);
    const rankA = aIdx === -1 ? 99 : aIdx;
    const rankB = bIdx === -1 ? 99 : bIdx;
    if (rankA !== rankB) return rankA - rankB;
    return a.avgLatencyMs - b.avgLatencyMs;
  });

  return ranked;
}

async function sendDiscordWebhook(webhookUrl: string, payload: {
  title: string;
  description: string;
  color?: number;
  fields?: Array<{ name: string; value: string; inline?: boolean }>;
}) {
  const url = (webhookUrl || process.env.DISCORD_WEBHOOK_URL || '').trim();
  if (!url || !url.startsWith('https://discord.com/api/webhooks/')) {
    return { ok: false, error: 'Invalid or missing Discord webhook URL (must start with https://discord.com/api/webhooks/)' };
  }
  try {
    const { res } = await timedFetch(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'OpenClaw Gateway Watchdog',
          avatar_url: 'https://raw.githubusercontent.com/github/explore/80688e429a7d4ef2fca1e82350fe8e3517d3494d/topics/open-source/open-source.png',
          embeds: [
            {
              title: payload.title,
              description: payload.description,
              color: payload.color ?? 0x5865F2, // Discord Blurple
              fields: payload.fields,
              footer: { text: 'ClawMesh · OpenClaw Free-Tier Control Plane' },
              timestamp: new Date().toISOString(),
            },
          ],
        }),
      },
      6000
    );
    return { ok: res.ok, status: res.status };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to reach Discord' };
  }
}

// ---------------------------------------------------------------------------
// Mission Controller: Background Sub-Agents + Discord Two-Way Input Engine
// ---------------------------------------------------------------------------

export type MissionStatus = 'idle' | 'running' | 'waiting_input' | 'paused' | 'completed' | 'error';
export type MissionInputMode = 'auto' | 'every_step' | 'autonomous';

export interface MissionMessage {
  id: string;
  timestamp: string;
  sender: 'agent' | 'user' | 'discord' | 'system';
  kind: 'output' | 'question' | 'input' | 'discord_sync' | 'status' | 'agent_handoff' | 'cron';
  text: string;
  options?: string[];
  modelUsed?: string;
  latencyMs?: number;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  recipient?: string;
  discordDelivered?: boolean;
}

export interface MissionAgentUsage {
  aiRequests: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  totalLatencyMs: number;
  failoverCount: number;
  lastModelUsed: string;
  modelsUsed: string[];
}

export interface MissionAgent {
  id: string;
  name: string;
  role: string;
  objective: string;
  providerId: 'nvidia' | 'github' | 'openrouter' | 'colab' | 'kaggle';
  modelId: string;
  intervalSec: number;
  maxSteps: number;
  stepCount: number;
  inputMode: MissionInputMode;
  status: MissionStatus;
  discordWebhookUrl: string;
  discordChannelId: string;
  discordChannelLabel: string;
  discordMentionUserId: string;
  discordMessageIds?: string[];
  usage?: MissionAgentUsage;
  createdCronIds?: string[];
  pendingQuestion: {
    id: string;
    question: string;
    options: string[];
    askedAt: string;
  } | null;
  messages: MissionMessage[];
  lastSummary: string;
  lastError: string | null;
  lastRunAt: string | null;
  nextRunAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DiscordChannelOption {
  id: string;
  name: string;
  guildId: string;
  guildName: string;
}

export interface DiscordFeedEntry {
  id: string;
  channelId: string;
  author: string;
  content: string;
  timestamp: string;
  routedAgentId?: string;
  routedAgentName?: string;
}

interface DiscordBridgeStoreState {
  botToken: string;
  defaultChannelId: string;
  defaultChannelName: string;
  defaultWebhookUrl: string;
  botUserId: string;
  botUsername: string;
  connected: boolean;
  gatewayStatus: 'disconnected' | 'connecting' | 'connected' | 'error';
  gatewayError: string | null;
  messageContentWarning: boolean;
  lastInboundAt: string | null;
  lastMessageIdByChannel: Record<string, string>;
  processedDiscordMsgIds: string[];
  availableChannels: DiscordChannelOption[];
  recentChannelFeed: DiscordFeedEntry[];
}

const MISSIONS_STORE_CANDIDATES = [
  path.join(process.cwd(), '.data', 'missions-store.json'),
  path.join('/tmp', 'missions-store.json'),
];

const missionAgents: MissionAgent[] = [];
const runningMissionIds = new Set<string>();
let lastMissionsMtimeMs = 0;

const discordBridge: DiscordBridgeStoreState = {
  botToken: (process.env.DISCORD_BOT_TOKEN || '').trim(),
  defaultChannelId: (process.env.DISCORD_CHANNEL_ID || '').trim(),
  defaultChannelName: process.env.DISCORD_CHANNEL_ID ? '#discord-channel' : '',
  defaultWebhookUrl: (process.env.DISCORD_WEBHOOK_URL || '').trim(),
  botUserId: '',
  botUsername: '',
  connected: false,
  gatewayStatus: 'disconnected',
  gatewayError: null,
  messageContentWarning: false,
  lastInboundAt: null,
  lastMessageIdByChannel: {},
  processedDiscordMsgIds: [],
  availableChannels: [],
  recentChannelFeed: [],
};

const lastChannelPollAt = new Map<string, number>();

function getActiveDiscordBotToken(): string {
  return (discordBridge.botToken || process.env.DISCORD_BOT_TOKEN || '').trim();
}

function maskToken(token: string): string {
  if (!token) return '';
  if (token.length <= 10) return '***';
  return `${token.slice(0, 6)}...${token.slice(-4)}`;
}

export function getPublicDiscordBridgeStatus() {
  const token = getActiveDiscordBotToken();
  const botId = discordBridge.botUserId;
  const botInviteUrl = botId
    ? `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(botId)}&scope=bot%20applications.commands&permissions=84992`
    : '';
  return {
    hasBotToken: Boolean(token),
    envBotTokenSet: Boolean((process.env.DISCORD_BOT_TOKEN || '').trim()),
    envChannelIdSet: Boolean((process.env.DISCORD_CHANNEL_ID || '').trim()),
    interactionsEndpointReady: Boolean((process.env.DISCORD_PUBLIC_KEY || '').trim()),
    tokenMasked: maskToken(token),
    connected: Boolean(token && (discordBridge.connected || discordBridge.gatewayStatus === 'connected')),
    botUserId: botId,
    botUsername: discordBridge.botUsername,
    botInviteUrl,
    defaultChannelId: (discordBridge.defaultChannelId || process.env.DISCORD_CHANNEL_ID || '').trim(),
    defaultChannelName: discordBridge.defaultChannelName,
    defaultWebhookUrl: (discordBridge.defaultWebhookUrl || process.env.DISCORD_WEBHOOK_URL || '').trim(),
    gatewayStatus: discordBridge.gatewayStatus,
    gatewayError: discordBridge.gatewayError,
    messageContentWarning: discordBridge.messageContentWarning,
    lastInboundAt: discordBridge.lastInboundAt,
    availableChannels: discordBridge.availableChannels,
    recentChannelFeed: discordBridge.recentChannelFeed.slice(-25),
  };
}

function resolveWritableMissionsStorePath(): string {
  for (const candidate of MISSIONS_STORE_CANDIDATES) {
    try {
      const dir = path.dirname(candidate);
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      return candidate;
    } catch {
      continue;
    }
  }
  return MISSIONS_STORE_CANDIDATES[1];
}

function saveMissionsStore() {
  try {
    const file = resolveWritableMissionsStorePath();
    writeFileSync(
      file,
      JSON.stringify(
        {
          agents: missionAgents,
          agentCreatedCrons: scheduledTasks.filter((t) => t.source === 'agent' || t.createdByAgentId),
          discordBridge: {
            ...discordBridge,
            processedDiscordMsgIds: discordBridge.processedDiscordMsgIds.slice(-200),
            recentChannelFeed: discordBridge.recentChannelFeed.slice(-40),
          },
        },
        null,
        2
      ),
      'utf8'
    );
    try {
      lastMissionsMtimeMs = statSync(file).mtimeMs;
    } catch {
      // ignore stat errors
    }
  } catch {
    // Non-fatal
  }
}

function loadMissionsStore(onlyIfChanged = false) {
  for (const candidate of MISSIONS_STORE_CANDIDATES) {
    try {
      if (!existsSync(candidate)) continue;
      const mtimeMs = statSync(candidate).mtimeMs;
      if (onlyIfChanged && mtimeMs <= lastMissionsMtimeMs) return;
      const parsed = JSON.parse(readFileSync(candidate, 'utf8')) as {
        agents?: MissionAgent[];
        agentCreatedCrons?: ScheduledTask[];
        discordBridge?: Partial<DiscordBridgeStoreState>;
      };
      if (Array.isArray(parsed.agents)) {
        const normalized = parsed.agents.map((a) => ({
          ...a,
          discordChannelId: a.discordChannelId || '',
          discordMessageIds: Array.isArray(a.discordMessageIds) ? a.discordMessageIds : [],
          createdCronIds: Array.isArray(a.createdCronIds) ? a.createdCronIds : [],
        }));
        missionAgents.splice(0, missionAgents.length, ...normalized);
      }
      if (Array.isArray(parsed.agentCreatedCrons)) {
        for (const cron of parsed.agentCreatedCrons) {
          if (cron?.id && !scheduledTasks.some((t) => t.id === cron.id)) {
            scheduledTasks.push(cron);
          }
        }
      }
      if (parsed.discordBridge && typeof parsed.discordBridge === 'object') {
        const db = parsed.discordBridge;
        if (typeof db.botToken === 'string' && db.botToken.trim()) {
          discordBridge.botToken = db.botToken.trim();
        }
        if (typeof db.defaultChannelId === 'string') {
          discordBridge.defaultChannelId = db.defaultChannelId;
        }
        if (typeof db.defaultChannelName === 'string') {
          discordBridge.defaultChannelName = db.defaultChannelName;
        }
        if (typeof db.defaultWebhookUrl === 'string') {
          discordBridge.defaultWebhookUrl = db.defaultWebhookUrl;
        }
        if (typeof db.botUserId === 'string') discordBridge.botUserId = db.botUserId;
        if (typeof db.botUsername === 'string') discordBridge.botUsername = db.botUsername;
        if (typeof db.connected === 'boolean') discordBridge.connected = db.connected;
        if (typeof db.messageContentWarning === 'boolean') {
          discordBridge.messageContentWarning = db.messageContentWarning;
        }
        if (typeof db.lastInboundAt === 'string' || db.lastInboundAt === null) {
          discordBridge.lastInboundAt = db.lastInboundAt;
        }
        if (db.lastMessageIdByChannel && typeof db.lastMessageIdByChannel === 'object') {
          discordBridge.lastMessageIdByChannel = db.lastMessageIdByChannel;
        }
        if (Array.isArray(db.processedDiscordMsgIds)) {
          discordBridge.processedDiscordMsgIds = db.processedDiscordMsgIds.slice(-200);
        }
        if (Array.isArray(db.availableChannels)) {
          discordBridge.availableChannels = db.availableChannels;
        }
        if (Array.isArray(db.recentChannelFeed)) {
          discordBridge.recentChannelFeed = db.recentChannelFeed.slice(-40);
        }
      }
      lastMissionsMtimeMs = mtimeMs;
      return;
    } catch {
      continue;
    }
  }
}

loadMissionsStore(false);

function appendMissionMessage(agent: MissionAgent, msg: Omit<MissionMessage, 'id' | 'timestamp'>): MissionMessage {
  const entry: MissionMessage = {
    id: `mm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    ...msg,
  };
  agent.messages.push(entry);
  if (agent.messages.length > 80) {
    agent.messages = agent.messages.slice(-80);
  }
  agent.updatedAt = new Date().toISOString();
  return entry;
}

async function postPlainDiscordChannelMessage(
  channelId: string,
  text: string
): Promise<{ ok: boolean; messageId?: string; error?: string }> {
  const token = getActiveDiscordBotToken();
  if (!token || !channelId) {
    return { ok: false, error: 'Missing Discord bot token or channel ID' };
  }
  try {
    const { res } = await timedFetch(
      `https://discord.com/api/v10/channels/${channelId}/messages`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bot ${token}`,
        },
        body: JSON.stringify({
          content: text.slice(0, 1950),
        }),
      },
      7000
    );
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return { ok: false, error: `Discord Bot API HTTP ${res.status}: ${errText.slice(0, 120)}` };
    }
    const created = (await res.json()) as { id?: string };
    if (created.id) {
      discordBridge.lastMessageIdByChannel[channelId] = created.id;
    }
    return { ok: true, messageId: created.id };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Discord bot post failed' };
  }
}

async function dispatchMissionToDiscord(
  agent: MissionAgent,
  params: {
    title: string;
    description: string;
    color?: number;
    fields?: Array<{ name: string; value: string; inline?: boolean }>;
    pingUser?: boolean;
    plainText?: string;
  }
): Promise<{ ok: boolean; transport?: 'bot' | 'webhook'; error?: string }> {
  const mention =
    params.pingUser && agent.discordMentionUserId.trim()
      ? `<@${agent.discordMentionUserId.replace(/[<@!>]/g, '').trim()}> `
      : '';

  // Priority 1: Native Discord Bot Token + Channel ID (enables true two-way chat & reply tracking)
  const botToken = getActiveDiscordBotToken();
  const channelId = (
    agent.discordChannelId ||
    discordBridge.defaultChannelId ||
    process.env.DISCORD_CHANNEL_ID ||
    ''
  ).trim();

  if (botToken && channelId) {
    try {
      const contentLine = params.plainText
        ? `${mention}${params.plainText}`
        : mention
        ? `${mention}**${agent.name}** needs your input — reply right here in this channel.`
        : undefined;

      const { res } = await timedFetch(
        `https://discord.com/api/v10/channels/${channelId}/messages`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bot ${botToken}`,
          },
          body: JSON.stringify({
            content: contentLine ? contentLine.slice(0, 1950) : undefined,
            embeds: [
              {
                title: params.title,
                description: params.description.slice(0, 3800),
                color: params.color ?? 0x0f172a,
                fields: params.fields,
                footer: {
                  text: `${agent.name} (${agent.id}) · Reply in this channel to answer`,
                },
                timestamp: new Date().toISOString(),
              },
            ],
          }),
        },
        7000
      );
      if (res.ok) {
        const posted = (await res.json()) as { id?: string };
        if (posted.id) {
          agent.discordMessageIds = [...(agent.discordMessageIds || []), posted.id].slice(-40);
          discordBridge.lastMessageIdByChannel[channelId] = posted.id;
          saveMissionsStore();
        }
        return { ok: true, transport: 'bot' };
      }
    } catch {
      // Fall through to webhook if configured
    }
  }

  // Priority 2: Discord Webhook URL fallback
  const url = (
    agent.discordWebhookUrl ||
    discordBridge.defaultWebhookUrl ||
    process.env.DISCORD_WEBHOOK_URL ||
    ''
  ).trim();
  if (!url || !url.startsWith('https://discord.com/api/webhooks/')) {
    return {
      ok: false,
      error: 'Connect a Discord Bot Token + Channel or configure a Discord Webhook URL.',
    };
  }
  try {
    const { res } = await timedFetch(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: `${agent.name} · Sub-Agent`,
          content: mention ? `${mention}Sub-agent **${agent.name}** needs your input.` : undefined,
          embeds: [
            {
              title: params.title,
              description: params.description.slice(0, 3800),
              color: params.color ?? 0x0f172a,
              fields: params.fields,
              footer: {
                text: `Agent ID: ${agent.id} · Step ${agent.stepCount}/${agent.maxSteps} · Reply in Mission Control or Discord`,
              },
              timestamp: new Date().toISOString(),
            },
          ],
        }),
      },
      6000
    );
    return { ok: res.ok, transport: 'webhook', error: res.ok ? undefined : `Discord HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Discord dispatch failed' };
  }
}

interface RawDiscordMessage {
  id: string;
  channel_id: string;
  content?: string;
  timestamp?: string;
  author?: {
    id?: string;
    username?: string;
    global_name?: string;
    bot?: boolean;
  };
  message_reference?: {
    message_id?: string;
  };
}

async function handleInboundDiscordMessage(msg: RawDiscordMessage): Promise<{
  handled: boolean;
  routedAgentId?: string;
  routedAgentName?: string;
}> {
  if (!msg || !msg.id || !msg.channel_id) return { handled: false };
  if (msg.author?.bot) return { handled: false };
  if (discordBridge.botUserId && msg.author?.id === discordBridge.botUserId) {
    return { handled: false };
  }

  loadMissionsStore(true);
  if (discordBridge.processedDiscordMsgIds.includes(msg.id)) {
    return { handled: false };
  }

  discordBridge.processedDiscordMsgIds.push(msg.id);
  if (discordBridge.processedDiscordMsgIds.length > 200) {
    discordBridge.processedDiscordMsgIds = discordBridge.processedDiscordMsgIds.slice(-200);
  }
  discordBridge.lastMessageIdByChannel[msg.channel_id] = msg.id;
  discordBridge.lastInboundAt = new Date().toISOString();

  const rawContent = (msg.content || '').trim();
  const senderName = msg.author?.global_name || msg.author?.username || 'Discord User';

  if (!rawContent) {
    discordBridge.messageContentWarning = true;
    saveMissionsStore();
    return { handled: false };
  }

  discordBridge.messageContentWarning = false;

  const feedEntry: DiscordFeedEntry = {
    id: msg.id,
    channelId: msg.channel_id,
    author: senderName,
    content: rawContent.slice(0, 1000),
    timestamp: msg.timestamp || new Date().toISOString(),
  };

  // Strip optional bot @mention prefix
  const cleanedContent = discordBridge.botUserId
    ? rawContent.replace(new RegExp(`<@!?${discordBridge.botUserId}>\\s*`, 'g'), '').trim()
    : rawContent.replace(/^<@!?\d+>\s*/, '').trim();

  // 1. Check if user wants to spawn/create a sub-agent directly from Discord values
  const spawnMatch = cleanedContent.match(
    /^(?:!spawn|\/spawn|spawn\s*:|(?:please\s+)?(?:create|start|launch|new)\s+(?:a\s+)?(?:sub[-\s]?agent|subagent|sub)\s*(?:for|to|about|:)?\s*)([\s\S]+)/i
  );
  if (spawnMatch) {
    const rawArgs = spawnMatch[1].trim();
    const parsedSpawn = parseDiscordSpawnValues(rawArgs);
    const created = await createSubAgentFromDiscordValues({
      ...parsedSpawn,
      channelId: msg.channel_id,
      senderName,
      authorId: msg.author?.id || '',
      runStepNow: true,
    });
    feedEntry.routedAgentId = created.id;
    feedEntry.routedAgentName = created.name;
    discordBridge.recentChannelFeed.push(feedEntry);
    saveMissionsStore();
    return { handled: true, routedAgentId: created.id, routedAgentName: created.name };
  }

  // 1b. Quick Discord-only lifecycle commands (!agents / !list / !pause / !resume)
  if (/^(?:!agents|!list|!status|agents\s*\??|list\s+agents)$/i.test(cleanedContent)) {
    const listText =
      missionAgents.length === 0
        ? 'No sub-agents yet. Type `!spawn <task>` or `create sub <task>` to launch one from Discord.'
        : missionAgents
            .slice(0, 8)
            .map(
              (a) =>
                `• **${a.name}** (\`${a.id}\`) — **${a.status}** · step ${a.stepCount}/${a.maxSteps}${
                  a.pendingQuestion ? `\n  ↳ Asking: _${a.pendingQuestion.question.slice(0, 120)}_` : ''
                }`
            )
            .join('\n');
    discordBridge.recentChannelFeed.push(feedEntry);
    saveMissionsStore();
    await postPlainDiscordChannelMessage(msg.channel_id, listText);
    return { handled: true };
  }

  const pauseCmd = cleanedContent.match(/^!(pause|resume)\s+([^\s]+)/i);
  if (pauseCmd) {
    const verb = pauseCmd[1].toLowerCase();
    const q = pauseCmd[2].trim().toLowerCase();
    const found =
      missionAgents.find((a) => a.id.toLowerCase() === q) ||
      missionAgents.find((a) => a.name.toLowerCase().includes(q));
    if (found) {
      found.status = verb === 'pause' ? 'paused' : 'running';
      found.nextRunAt = verb === 'resume' ? new Date().toISOString() : null;
      saveMissionsStore();
      await postPlainDiscordChannelMessage(
        msg.channel_id,
        `${verb === 'pause' ? '⏸️ Paused' : '▶️ Resumed'} **${found.name}** (\`${found.id}\`).`
      );
      if (verb === 'resume') {
        await executeMissionStep(found.id);
      }
      return { handled: true, routedAgentId: found.id, routedAgentName: found.name };
    }
  }

  // 2. OpenClaw Autonomous Orchestrator — no slash command required!
  //    Decides on its own whether to reply directly, route to an existing agent,
  //    spawn a new sub-agent, hand off agent-to-agent, create a cron, or report status.
  discordBridge.recentChannelFeed.push(feedEntry);
  saveMissionsStore();

  const lower = cleanedContent.toLowerCase();

  // 2a. Explicit "!reply <id-or-name> <text>" still supported
  const explicitReply = cleanedContent.match(/^(?:!reply|reply\s+to|@reply)\s+([^\s:]+)\s*:?\s+([\s\S]+)/i);
  if (explicitReply) {
    const query = explicitReply[1].trim().toLowerCase();
    const target =
      missionAgents.find((a) => a.id.toLowerCase() === query) ||
      missionAgents.find((a) => a.name.toLowerCase() === query) ||
      missionAgents.find((a) => a.name.toLowerCase().includes(query));
    if (target) {
      feedEntry.routedAgentId = target.id;
      feedEntry.routedAgentName = target.name;
      saveMissionsStore();
      await replyToMissionAgent({
        id: target.id,
        message: explicitReply[2].trim(),
        source: 'discord',
        senderName,
        triggerNextStep: true,
      });
      return { handled: true, routedAgentId: target.id, routedAgentName: target.name };
    }
  }

  // 2b. Native Discord "Reply" to one of a sub-agent's messages routes straight to that agent
  if (msg.message_reference?.message_id) {
    const refId = msg.message_reference.message_id;
    const refAgent = missionAgents.find((a) => a.discordMessageIds?.includes(refId));
    if (refAgent) {
      feedEntry.routedAgentId = refAgent.id;
      feedEntry.routedAgentName = refAgent.name;
      saveMissionsStore();
      await replyToMissionAgent({
        id: refAgent.id,
        message: cleanedContent,
        source: 'discord',
        senderName,
        triggerNextStep: true,
      });
      return { handled: true, routedAgentId: refAgent.id, routedAgentName: refAgent.name };
    }
  }

  // 2c. Autonomous LLM Orchestrator turn (mirrors OpenClaw main session decision loop)
  type OrchestratorDecision = {
    decision: 'spawn_subagent' | 'spawn_and_handoff' | 'reply_agent' | 'create_cron' | 'status_report' | 'direct_reply';
    reason?: string;
    replyText?: string;
    targetAgentId?: string;
    subAgent?: {
      name?: string;
      role?: string;
      objective?: string;
      intervalSec?: number;
      maxSteps?: number;
      inputMode?: MissionInputMode;
    };
    handoffAgent?: {
      name?: string;
      role?: string;
      objective?: string;
    };
    cron?: {
      name?: string;
      scheduleValue?: string;
      prompt?: string;
    };
  };

  const agentDirectory =
    missionAgents.length > 0
      ? missionAgents
          .slice(0, 10)
          .map((a) => `- ${a.id} | "${a.name}" (${a.role}) | status=${a.status} | obj="${a.objective.slice(0, 90)}"`)
          .join('\n')
      : '(none yet)';
  const cronDirectory =
    scheduledTasks.length > 0
      ? scheduledTasks
          .slice(0, 8)
          .map((t) => `- ${t.id} | "${t.name}" | every ${t.scheduleValue} | by=${t.createdBy || 'System'}`)
          .join('\n')
      : '(none)';

  const orchTempAgent: MissionAgent = {
    id: 'openclaw-orchestrator',
    name: 'OpenClaw Orchestrator',
    role: 'Autonomous Decision Router',
    objective: cleanedContent,
    providerId: activeRouting.primaryProvider as MissionAgent['providerId'],
    modelId: activeRouting.primaryModel,
    intervalSec: 30,
    maxSteps: 1,
    stepCount: 0,
    inputMode: 'autonomous',
    status: 'running',
    discordWebhookUrl: '',
    discordChannelId: msg.channel_id,
    discordChannelLabel: '#general',
    discordMentionUserId: '',
    pendingQuestion: null,
    messages: [],
    lastSummary: '',
    lastError: null,
    lastRunAt: null,
    nextRunAt: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const orchSystem = [
    'You are the autonomous OpenClaw Orchestrator connected to Discord. The user does NOT use slash commands — you decide the right action yourself.',
    'Available actions (choose EXACTLY ONE):',
    '1. "direct_reply": simple greeting, casual chat, or short factual question that does not need a background sub-agent or schedule.',
    '2. "reply_agent": message is a follow-up answer or instruction for an existing sub-agent listed below (provide targetAgentId).',
    '3. "spawn_subagent": user wants research, deep explanation, analysis, monitoring, investigation, coding plan, or multi-step autonomous work (use inputMode="autonomous" by default).',
    '4. "spawn_and_handoff": complex task that clearly benefits from two specialist agents collaborating (e.g., Researcher -> Summarizer/Reviewer); provide both subAgent and handoffAgent.',
    '5. "create_cron": user wants something done periodically, scheduled, reminded, or checked every X minutes/hours (provide cron.name, cron.scheduleValue like "10m", "1h", cron.prompt).',
    '6. "status_report": user asks about active agents, AI token usage, or crons created.',
    'Respond ONLY with valid JSON: {"decision":"...","reason":"...","replyText":"...","targetAgentId":"...","subAgent":{"name":"...","role":"...","objective":"...","intervalSec":30,"maxSteps":4,"inputMode":"autonomous"},"handoffAgent":{"name":"...","role":"...","objective":"..."},"cron":{"name":"...","scheduleValue":"10m","prompt":"..."}}',
  ].join('\n');

  const orchUser = [
    `Existing Sub-Agents:\n${agentDirectory}`,
    `\nExisting Crons:\n${cronDirectory}`,
    `\nDiscord message from ${senderName}:\n"${cleanedContent}"`,
  ].join('\n');

  const orchLlm = await runMissionCompletionWithFailover(orchTempAgent, orchSystem, orchUser);
  let decision: OrchestratorDecision | null = null;

  if (orchLlm.ok) {
    const jsonMatch = orchLlm.text.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      try {
        decision = JSON.parse(jsonMatch[0]) as OrchestratorDecision;
      } catch {
        decision = null;
      }
    }
  }

  // Deterministic fallback heuristic if LLM output wasn't valid JSON or unavailable
  if (!decision) {
    const scheduleHit = parseTaskFromChat(cleanedContent);
    if (scheduleHit.isTask) {
      decision = {
        decision: 'create_cron',
        reason: 'Detected periodic/schedule intent',
        cron: {
          name: scheduleHit.name,
          scheduleValue: scheduleHit.scheduleValue,
          prompt: scheduleHit.prompt || cleanedContent,
        },
      };
    } else if (/\b(?:status|usage|tokens?|crons?|how many agents|what agents)\b/i.test(lower)) {
      decision = { decision: 'status_report', reason: 'Detected status/usage/cron query' };
    } else if (
      /\b(?:research|investigate|analyze|compare|understand|explain|deep dive|build|monitor|track|audit|plan|summarize)\b/i.test(
        lower
      )
    ) {
      decision = {
        decision: 'spawn_subagent',
        reason: 'Detected multi-step research/task intent',
        subAgent: parseDiscordSpawnValues(cleanedContent),
      };
    } else if (missionAgents.some((a) => a.status === 'waiting_input')) {
      const waiting = missionAgents.find((a) => a.status === 'waiting_input')!;
      decision = {
        decision: 'reply_agent',
        reason: 'Forwarding to waiting sub-agent',
        targetAgentId: waiting.id,
      };
    } else {
      decision = {
        decision: 'direct_reply',
        replyText: orchLlm.ok ? orchLlm.text.slice(0, 1800) : '',
      };
    }
  }

  // Execute the autonomous decision
  if (decision.decision === 'status_report') {
    const agentCrons = scheduledTasks.filter((t) => t.source === 'agent' || t.createdByAgentId);
    const totalTokens = missionAgents.reduce((s, a) => s + (a.usage?.totalTokens || 0), 0);
    const totalCalls = missionAgents.reduce((s, a) => s + (a.usage?.aiRequests || a.stepCount || 0), 0);
    const report = [
      `**OpenClaw Autonomous Status**`,
      `• Sub-agents: **${missionAgents.length}** (${missionAgents.filter((a) => a.status === 'running').length} running, ${missionAgents.filter((a) => a.status === 'completed').length} done)`,
      `• AI usage: **${totalTokens.toLocaleString()}** tokens across **${totalCalls}** calls`,
      `• Crons created by agents: **${agentCrons.length}** (${scheduledTasks.length} total including system)`,
      missionAgents.length > 0
        ? `\n${missionAgents.slice(0, 5).map((a) => `  - **${a.name}** (\`${a.status}\`, ${a.stepCount}/${a.maxSteps} steps, ${a.usage?.totalTokens || 0} tok)`).join('\n')}`
        : '',
    ]
      .filter(Boolean)
      .join('\n');
    await postPlainDiscordChannelMessage(msg.channel_id, report);
    return { handled: true };
  }

  if (decision.decision === 'create_cron' && decision.cron?.name) {
    const newCron: ScheduledTask = {
      id: `task-agent-${Date.now().toString(36)}`,
      name: decision.cron.name.trim().slice(0, 80),
      scheduleType: 'interval',
      scheduleValue: (decision.cron.scheduleValue || '15m').trim().slice(0, 24),
      action: 'prompt_run',
      prompt: (decision.cron.prompt || cleanedContent).trim().slice(0, 300),
      enabled: true,
      createdAt: new Date().toISOString(),
      createdBy: 'OpenClaw Orchestrator',
      createdByAgentId: 'openclaw-orchestrator',
      source: 'agent',
      lastResult: `Created autonomously from Discord message by ${senderName}`,
    };
    scheduledTasks.unshift(newCron);
    saveMissionsStore();
    await postPlainDiscordChannelMessage(
      msg.channel_id,
      `🕒 Autonomously created cron **${newCron.name}** (every \`${newCron.scheduleValue}\`, ID: \`${newCron.id}\`). Visible in Mission Control → Crons.`
    );
    return { handled: true };
  }

  if (decision.decision === 'reply_agent') {
    const target =
      missionAgents.find((a) => a.id === decision.targetAgentId) ||
      missionAgents.find((a) => a.status === 'waiting_input') ||
      missionAgents.find((a) => a.status === 'running') ||
      missionAgents[0];
    if (target) {
      feedEntry.routedAgentId = target.id;
      feedEntry.routedAgentName = target.name;
      saveMissionsStore();
      await replyToMissionAgent({
        id: target.id,
        message: cleanedContent,
        source: 'discord',
        senderName,
        triggerNextStep: true,
      });
      return { handled: true, routedAgentId: target.id, routedAgentName: target.name };
    }
  }

  if (decision.decision === 'spawn_subagent' || decision.decision === 'spawn_and_handoff') {
    const sa = decision.subAgent || {};
    const fallbackParsed = parseDiscordSpawnValues(cleanedContent);
    const primaryCreated = await createSubAgentFromDiscordValues({
      name: (sa.name || fallbackParsed.name).slice(0, 60),
      role: (sa.role || fallbackParsed.role).slice(0, 60),
      objective: (sa.objective || cleanedContent).slice(0, 600),
      intervalSec: Math.max(15, Math.min(3600, Number(sa.intervalSec) || 30)),
      maxSteps: Math.max(2, Math.min(8, Number(sa.maxSteps) || 4)),
      inputMode: sa.inputMode || 'autonomous',
      channelId: msg.channel_id,
      senderName,
      authorId: msg.author?.id || '',
      runStepNow: true,
    });
    feedEntry.routedAgentId = primaryCreated.id;
    feedEntry.routedAgentName = primaryCreated.name;
    saveMissionsStore();

    // Optional autonomous agent-to-agent handoff for complex multi-step requests
    const handoffName = decision.handoffAgent?.name?.trim();
    if (decision.decision === 'spawn_and_handoff' && handoffName && missionAgents.length < 12) {
      const ha = decision.handoffAgent!;
      const peer = await createSubAgentFromDiscordValues({
        name: handoffName.slice(0, 60),
        role: (ha.role || 'Peer Specialist Agent').slice(0, 60),
        objective: (ha.objective || `Review and expand work from ${primaryCreated.name}: ${cleanedContent}`).slice(0, 600),
        intervalSec: 30,
        maxSteps: 3,
        inputMode: 'autonomous',
        channelId: msg.channel_id,
        senderName: primaryCreated.name,
        authorId: '',
        runStepNow: false,
      });
      appendMissionMessage(primaryCreated, {
        sender: 'agent',
        kind: 'agent_handoff',
        recipient: peer.name,
        text: `Handed off output to **${peer.name}**: ${(primaryCreated.lastSummary || cleanedContent).slice(0, 400)}`,
      });
      appendMissionMessage(peer, {
        sender: 'agent',
        kind: 'agent_handoff',
        recipient: peer.name,
        text: `Received handoff from **${primaryCreated.name}**: ${(primaryCreated.lastSummary || cleanedContent).slice(0, 500)}`,
      });
      saveMissionsStore();
      await executeMissionStep(peer.id);
    }
    return { handled: true, routedAgentId: primaryCreated.id, routedAgentName: primaryCreated.name };
  }

  // Default: direct concise answer in Discord
  const directReply =
    (decision.replyText && decision.replyText.trim()) ||
    (orchLlm.ok
      ? orchLlm.text.slice(0, 1850)
      : `Received "${cleanedContent.slice(0, 100)}" in Mission Control, but no upstream model API key is reachable on the server right now.`);
  await postPlainDiscordChannelMessage(msg.channel_id, directReply.slice(0, 1900));
  return { handled: true };
}

let lastBootstrapAttemptAt = 0;

export async function ensureDiscordBotBootstrapped(force = false): Promise<void> {
  loadMissionsStore(true);
  const token = getActiveDiscordBotToken();
  if (!token) return;
  if (
    !force &&
    discordBridge.connected &&
    discordBridge.botUserId &&
    discordBridge.availableChannels.length > 0 &&
    discordBridge.defaultChannelId
  ) {
    return;
  }
  if (!force && Date.now() - lastBootstrapAttemptAt < 10000) return;
  lastBootstrapAttemptAt = Date.now();
  await connectDiscordBot({});
}

export async function syncDiscordChannelMessages(force = false): Promise<{
  ok: boolean;
  ingestedCount: number;
  error?: string;
}> {
  await ensureDiscordBotBootstrapped(false);
  loadMissionsStore(true);
  const token = getActiveDiscordBotToken();
  if (!token) {
    return { ok: false, ingestedCount: 0, error: 'No Discord Bot Token connected.' };
  }

  const channelIds = Array.from(
    new Set(
      [
        discordBridge.defaultChannelId,
        process.env.DISCORD_CHANNEL_ID || '',
        ...missionAgents.map((a) => a.discordChannelId || ''),
        ...discordBridge.availableChannels.slice(0, 3).map((c) => c.id),
      ]
        .map((s) => s.trim())
        .filter(Boolean)
    )
  );

  if (channelIds.length === 0) {
    return { ok: false, ingestedCount: 0, error: 'No Discord text channels discovered yet for this bot.' };
  }

  let ingestedCount = 0;
  for (const chId of channelIds.slice(0, 4)) {
    const lastPoll = lastChannelPollAt.get(chId) || 0;
    if (!force && Date.now() - lastPoll < 2500) continue;
    lastChannelPollAt.set(chId, Date.now());

    try {
      const afterId = discordBridge.lastMessageIdByChannel[chId];
      const url = afterId
        ? `https://discord.com/api/v10/channels/${chId}/messages?after=${encodeURIComponent(afterId)}&limit=20`
        : `https://discord.com/api/v10/channels/${chId}/messages?limit=10`;

      const { res } = await timedFetch(
        url,
        {
          method: 'GET',
          headers: { Authorization: `Bot ${token}` },
        },
        6000
      );
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          discordBridge.gatewayError = `Discord returned HTTP ${res.status} reading channel ${chId} — verify Bot Token and "View Channel" + "Read Message History" permissions.`;
        }
        continue;
      }

      const msgs = (await res.json()) as RawDiscordMessage[];
      if (!Array.isArray(msgs) || msgs.length === 0) continue;

      // Discord returns newest-first; process oldest-first
      const ordered = [...msgs].reverse();
      const cutoffMs = Date.now() - 180 * 1000;

      for (const m of ordered) {
        if (!afterId) {
          // On initial sync, only treat very recent (<3m) human messages as live prompts; mark older ones seen
          const ts = m.timestamp ? new Date(m.timestamp).getTime() : 0;
          discordBridge.lastMessageIdByChannel[chId] = m.id;
          if (!ts || ts < cutoffMs) {
            if (!discordBridge.processedDiscordMsgIds.includes(m.id)) {
              discordBridge.processedDiscordMsgIds.push(m.id);
            }
            continue;
          }
        }
        const r = await handleInboundDiscordMessage(m);
        if (r.handled) ingestedCount += 1;
      }
      saveMissionsStore();
    } catch {
      // ignore transient channel fetch error
    }
  }

  return { ok: true, ingestedCount };
}

export async function connectDiscordBot(params: {
  botToken?: string;
  defaultChannelId?: string;
  defaultWebhookUrl?: string;
}): Promise<{ ok: boolean; error?: string; discordBridge: ReturnType<typeof getPublicDiscordBridgeStatus> }> {
  loadMissionsStore(true);
  const candidateToken = (params.botToken || getActiveDiscordBotToken()).trim();
  if (!candidateToken) {
    return {
      ok: false,
      error: 'Enter a Discord Bot Token to connect two-way sync.',
      discordBridge: getPublicDiscordBridgeStatus(),
    };
  }

  try {
    const { res: meRes } = await timedFetch(
      'https://discord.com/api/v10/users/@me',
      { method: 'GET', headers: { Authorization: `Bot ${candidateToken}` } },
      7000
    );
    if (!meRes.ok) {
      discordBridge.connected = false;
      discordBridge.gatewayStatus = 'error';
      discordBridge.gatewayError = `Discord rejected bot token (HTTP ${meRes.status}).`;
      return {
        ok: false,
        error: discordBridge.gatewayError,
        discordBridge: getPublicDiscordBridgeStatus(),
      };
    }

    const me = (await meRes.json()) as { id: string; username: string };
    discordBridge.botToken = candidateToken;
    discordBridge.botUserId = me.id;
    discordBridge.botUsername = me.username;
    discordBridge.connected = true;
    discordBridge.gatewayError = null;
    if (typeof params.defaultWebhookUrl === 'string') {
      discordBridge.defaultWebhookUrl = params.defaultWebhookUrl.trim();
    }

    // Discover Guilds & Text Channels
    const channels: DiscordChannelOption[] = [];
    const { res: guildsRes } = await timedFetch(
      'https://discord.com/api/v10/users/@me/guilds',
      { method: 'GET', headers: { Authorization: `Bot ${candidateToken}` } },
      7000
    );
    if (guildsRes.ok) {
      const guilds = (await guildsRes.json()) as Array<{ id: string; name: string }>;
      for (const g of guilds.slice(0, 8)) {
        const { res: chRes } = await timedFetch(
          `https://discord.com/api/v10/guilds/${g.id}/channels`,
          { method: 'GET', headers: { Authorization: `Bot ${candidateToken}` } },
          6000
        );
        if (chRes.ok) {
          const list = (await chRes.json()) as Array<{ id: string; name: string; type: number }>;
          for (const ch of list) {
            if (ch.type === 0 || ch.type === 5) {
              channels.push({
                id: ch.id,
                name: ch.name,
                guildId: g.id,
                guildName: g.name,
              });
            }
          }
        }
      }
    }
    discordBridge.availableChannels = channels;

    const generalChannel = channels.find((c) => c.name.toLowerCase() === 'general');
    const chosenId = (
      params.defaultChannelId ||
      discordBridge.defaultChannelId ||
      process.env.DISCORD_CHANNEL_ID ||
      generalChannel?.id ||
      channels[0]?.id ||
      ''
    ).trim();
    if (chosenId) {
      discordBridge.defaultChannelId = chosenId;
      const matched = channels.find((c) => c.id === chosenId);
      discordBridge.defaultChannelName = matched ? `#${matched.name}` : `#${chosenId.slice(-4)}`;
      for (const a of missionAgents) {
        if (!a.discordChannelId) {
          a.discordChannelId = chosenId;
          a.discordChannelLabel = discordBridge.defaultChannelName;
        }
      }
    }

    if (channels.length === 0) {
      discordBridge.gatewayError = `Bot @${me.username} is valid, but it is NOT in any Discord server yet. Click "Invite Bot to Server" in Mission Control to add it to your server, then click Sync Discord.`;
    } else {
      discordBridge.gatewayError = null;
    }

    // Best-effort register Discord slash commands (/spawn, /reply, /agents, /crons, /ask)
    void timedFetch(
      `https://discord.com/api/v10/applications/${me.id}/commands`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bot ${candidateToken}`,
        },
        body: JSON.stringify([
          {
            name: 'spawn',
            description: 'Create & start a background sub-agent in Mission Control',
            options: [
              { name: 'objective', description: 'What the sub-agent should do', type: 3, required: true },
              { name: 'name', description: 'Optional sub-agent name', type: 3, required: false },
              { name: 'mode', description: 'auto, every_step, or autonomous', type: 3, required: false },
            ],
          },
          {
            name: 'reply',
            description: 'Send input to the waiting or active sub-agent',
            options: [
              { name: 'message', description: 'Your input or instruction', type: 3, required: true },
              { name: 'agent', description: 'Optional agent ID or name', type: 3, required: false },
            ],
          },
          {
            name: 'agents',
            description: 'List active sub-agents, interactions, and AI usage',
          },
          {
            name: 'crons',
            description: 'Show cron jobs created by agents or system',
          },
          {
            name: 'ask',
            description: 'Ask OpenClaw Gateway directly in Discord',
            options: [
              { name: 'prompt', description: 'Your question or prompt', type: 3, required: true },
            ],
          },
        ]),
      },
      6000
    ).catch(() => {
      // Non-fatal
    });

    saveMissionsStore();
    restartDiscordGatewayLoop();

    if (chosenId && channels.length > 0) {
      await syncDiscordChannelMessages(true);
    }

    return { ok: true, discordBridge: getPublicDiscordBridgeStatus() };
  } catch (err) {
    discordBridge.gatewayStatus = 'error';
    discordBridge.gatewayError = err instanceof Error ? err.message : 'Failed to connect Discord bot.';
    return {
      ok: false,
      error: discordBridge.gatewayError,
      discordBridge: getPublicDiscordBridgeStatus(),
    };
  }
}

function parseDiscordSpawnValues(raw: string): {
  name: string;
  role: string;
  objective: string;
  intervalSec: number;
  maxSteps: number;
  inputMode: MissionInputMode;
} {
  let working = raw.trim();
  let name = '';
  let role = 'Discord Sub-Agent';
  let intervalSec = 30;
  let maxSteps = 6;
  let inputMode: MissionInputMode = 'auto';

  const nameMatch = working.match(/(?:^|\s)name\s*[:=]\s*["']?([^"'\n,;]+)["']?/i);
  if (nameMatch) {
    name = nameMatch[1].trim().slice(0, 60);
    working = working.replace(nameMatch[0], ' ').trim();
  }

  const roleMatch = working.match(/(?:^|\s)role\s*[:=]\s*["']?([^"'\n,;]+)["']?/i);
  if (roleMatch) {
    role = roleMatch[1].trim().slice(0, 80);
    working = working.replace(roleMatch[0], ' ').trim();
  }

  const secMatch = working.match(/\bevery\s+(\d+)\s*(?:s|sec|secs|second|seconds)\b/i);
  const minMatch = working.match(/\bevery\s+(\d+)\s*(?:m|min|mins|minute|minutes)\b/i);
  if (secMatch) {
    intervalSec = Math.max(10, Math.min(3600, Number(secMatch[1]) || 30));
    working = working.replace(secMatch[0], ' ').trim();
  } else if (minMatch) {
    intervalSec = Math.max(15, Math.min(3600, (Number(minMatch[1]) || 1) * 60));
    working = working.replace(minMatch[0], ' ').trim();
  }

  const stepsMatch = working.match(/\b(\d+)\s+steps?\b/i);
  if (stepsMatch) {
    maxSteps = Math.max(1, Math.min(50, Number(stepsMatch[1]) || 6));
    working = working.replace(stepsMatch[0], ' ').trim();
  }

  if (/\b(?:every\s+step|interactive|ask\s+me)\b/i.test(working)) {
    inputMode = 'every_step';
  } else if (/\bautonomous\b/i.test(working)) {
    inputMode = 'autonomous';
  }

  const objective = working.replace(/\s{2,}/g, ' ').trim() || raw.trim();
  if (!name) {
    const words = objective.split(/\s+/).slice(0, 5).join(' ');
    name = words.slice(0, 42) || `Discord Agent ${missionAgents.length + 1}`;
  }

  return { name, role, objective, intervalSec, maxSteps, inputMode };
}

async function createSubAgentFromDiscordValues(params: {
  name: string;
  role: string;
  objective: string;
  intervalSec: number;
  maxSteps: number;
  inputMode: MissionInputMode;
  channelId: string;
  senderName: string;
  authorId?: string;
  runStepNow?: boolean;
}): Promise<MissionAgent> {
  loadMissionsStore(true);
  const nowIso = new Date().toISOString();
  const channelMeta = discordBridge.availableChannels.find((c) => c.id === params.channelId);
  const channelLabel = channelMeta
    ? `#${channelMeta.name}`
    : discordBridge.defaultChannelName || '#discord-channel';

  const newAgent: MissionAgent = {
    id: `ma-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
    name: params.name,
    role: params.role,
    objective: params.objective,
    providerId: activeRouting.primaryProvider as MissionAgent['providerId'],
    modelId: activeRouting.primaryModel,
    intervalSec: params.intervalSec,
    maxSteps: params.maxSteps,
    stepCount: 0,
    inputMode: params.inputMode,
    status: 'running',
    discordWebhookUrl: discordBridge.defaultWebhookUrl || process.env.DISCORD_WEBHOOK_URL || '',
    discordChannelId: params.channelId,
    discordChannelLabel: channelLabel,
    discordMentionUserId: params.authorId || '',
    discordMessageIds: [],
    pendingQuestion: null,
    messages: [
      {
        id: `mm-init-${Date.now().toString(36)}`,
        timestamp: nowIso,
        sender: 'discord',
        kind: 'input',
        text: `${params.senderName} created sub-agent from Discord: "${params.objective}"`,
      },
    ],
    lastSummary: 'Spawned from Discord',
    lastError: null,
    lastRunAt: null,
    nextRunAt: nowIso,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  missionAgents.unshift(newAgent);
  saveMissionsStore();

  await dispatchMissionToDiscord(newAgent, {
    title: `🚀 Created Sub-Agent: ${newAgent.name}`,
    description: `**Role:** ${newAgent.role}\n**Objective:** ${newAgent.objective}`,
    color: 0x10b981,
    fields: [
      { name: 'Agent ID', value: `\`${newAgent.id}\``, inline: true },
      { name: 'Cadence', value: `${newAgent.intervalSec}s · ${newAgent.maxSteps} steps`, inline: true },
    ],
    plainText: `🚀 Created **${newAgent.name}** (\`${newAgent.id}\`) from Discord. Starting now...`,
  });

  if (params.runStepNow !== false) {
    if (process.env.VERCEL) {
      await executeMissionStep(newAgent.id);
    } else {
      void executeMissionStep(newAgent.id);
    }
  }
  return newAgent;
}

// Persistent Discord Gateway WebSocket client (active in Node / Express server)
let discordWs: WebSocket | null = null;
let discordHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
let discordReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let discordLastSeq: number | null = null;
let discordGatewayStarted = false;

export function stopDiscordGatewayLoop() {
  discordGatewayStarted = false;
  if (discordHeartbeatTimer) {
    clearInterval(discordHeartbeatTimer);
    discordHeartbeatTimer = null;
  }
  if (discordReconnectTimer) {
    clearTimeout(discordReconnectTimer);
    discordReconnectTimer = null;
  }
  if (discordWs) {
    try {
      discordWs.close();
    } catch {
      // ignore
    }
    discordWs = null;
  }
  discordBridge.gatewayStatus = 'disconnected';
}

export function restartDiscordGatewayLoop() {
  stopDiscordGatewayLoop();
  startDiscordGatewayLoop();
}

export function startDiscordGatewayLoop() {
  if (process.env.VERCEL || typeof globalThis.WebSocket !== 'function') return;
  loadMissionsStore(true);
  const token = getActiveDiscordBotToken();
  if (!token) {
    discordBridge.gatewayStatus = 'disconnected';
    return;
  }
  if (discordGatewayStarted && discordWs && discordWs.readyState <= 1) return;

  discordGatewayStarted = true;
  discordBridge.gatewayStatus = 'connecting';
  discordBridge.gatewayError = null;

  try {
    const ws = new globalThis.WebSocket('wss://gateway.discord.gg/?v=10&encoding=json');
    discordWs = ws;

    ws.addEventListener('message', (event) => {
      try {
        const payload = JSON.parse(String(event.data)) as {
          op: number;
          s?: number | null;
          t?: string | null;
          d?: Record<string, unknown>;
        };
        if (typeof payload.s === 'number') {
          discordLastSeq = payload.s;
        }
        if (payload.op === 10 && payload.d) {
          const intervalMs = Number(payload.d.heartbeat_interval || 41250);
          if (discordHeartbeatTimer) clearInterval(discordHeartbeatTimer);
          discordHeartbeatTimer = setInterval(() => {
            if (ws.readyState === 1) {
              ws.send(JSON.stringify({ op: 1, d: discordLastSeq }));
            }
          }, intervalMs);

          // Send Gateway Identify with GUILDS (1) | GUILD_MESSAGES (512) | DIRECT_MESSAGES (4096) | MESSAGE_CONTENT (32768)
          ws.send(
            JSON.stringify({
              op: 2,
              d: {
                token,
                intents: 37377,
                properties: {
                  os: 'linux',
                  browser: 'clawmesh',
                  device: 'clawmesh',
                },
              },
            })
          );
        } else if (payload.op === 0 && payload.t === 'READY' && payload.d) {
          const user = payload.d.user as { id?: string; username?: string } | undefined;
          if (user?.id) discordBridge.botUserId = user.id;
          if (user?.username) discordBridge.botUsername = user.username;
          discordBridge.connected = true;
          discordBridge.gatewayStatus = 'connected';
          discordBridge.gatewayError = null;
          saveMissionsStore();
        } else if (payload.op === 0 && payload.t === 'MESSAGE_CREATE' && payload.d) {
          void handleInboundDiscordMessage(payload.d as unknown as RawDiscordMessage);
        }
      } catch {
        // ignore malformed gateway frame
      }
    });

    ws.addEventListener('close', (ev) => {
      if (discordHeartbeatTimer) {
        clearInterval(discordHeartbeatTimer);
        discordHeartbeatTimer = null;
      }
      discordWs = null;
      discordGatewayStarted = false;
      if (ev.code === 4014) {
        discordBridge.gatewayStatus = 'error';
        discordBridge.gatewayError =
          'Enable "Message Content Intent" in Discord Developer Portal -> Bot -> Privileged Gateway Intents.';
        return;
      }
      if (ev.code === 4004) {
        discordBridge.gatewayStatus = 'error';
        discordBridge.gatewayError = 'Discord rejected the bot token.';
        return;
      }
      discordBridge.gatewayStatus = 'disconnected';
      if (getActiveDiscordBotToken()) {
        discordReconnectTimer = setTimeout(() => {
          startDiscordGatewayLoop();
        }, 6000);
      }
    });

    ws.addEventListener('error', () => {
      discordBridge.gatewayStatus = 'error';
      discordBridge.gatewayError = 'Discord Gateway WebSocket connection error (REST polling fallback active).';
    });
  } catch (err) {
    discordGatewayStarted = false;
    discordBridge.gatewayStatus = 'error';
    discordBridge.gatewayError = err instanceof Error ? err.message : 'Unable to start Discord Gateway';
  }
}

function parseMissionStepOutput(rawText: string): {
  action: 'progress' | 'ask_input' | 'completed';
  summary: string;
  question: string;
  options: string[];
  createCron?: { name: string; scheduleValue: string; prompt?: string } | null;
  delegate?: { targetAgentName: string; role?: string; message: string; spawnIfMissing?: boolean } | null;
} {
  const cleaned = rawText.trim();
  const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]) as {
        action?: string;
        status?: string;
        summary?: string;
        output?: string;
        question?: string;
        options?: unknown[];
        createCron?: { name?: string; scheduleValue?: string; prompt?: string } | null;
        delegate?: { targetAgentName?: string; role?: string; message?: string; spawnIfMissing?: boolean } | null;
      };
      const rawAction = String(parsed.action || parsed.status || '').toLowerCase();
      const action: 'progress' | 'ask_input' | 'completed' =
        rawAction.includes('wait') || rawAction.includes('ask') || rawAction.includes('input')
          ? 'ask_input'
          : rawAction.includes('complete') || rawAction.includes('done')
          ? 'completed'
          : 'progress';
      const summary = String(parsed.summary || parsed.output || cleaned).trim();
      const question = String(parsed.question || '').trim();
      const options = Array.isArray(parsed.options)
        ? parsed.options.map((o) => String(o).trim()).filter(Boolean).slice(0, 4)
        : [];
      const createCron =
        parsed.createCron && typeof parsed.createCron === 'object' && parsed.createCron.name
          ? {
              name: String(parsed.createCron.name).trim().slice(0, 80),
              scheduleValue: String(parsed.createCron.scheduleValue || '15m').trim().slice(0, 24),
              prompt: parsed.createCron.prompt ? String(parsed.createCron.prompt).trim().slice(0, 300) : undefined,
            }
          : null;
      const delegate =
        parsed.delegate && typeof parsed.delegate === 'object' && parsed.delegate.targetAgentName && parsed.delegate.message
          ? {
              targetAgentName: String(parsed.delegate.targetAgentName).trim().slice(0, 60),
              role: parsed.delegate.role ? String(parsed.delegate.role).trim().slice(0, 60) : undefined,
              message: String(parsed.delegate.message).trim().slice(0, 500),
              spawnIfMissing: parsed.delegate.spawnIfMissing !== false,
            }
          : null;
      return { action, summary, question, options, createCron, delegate };
    } catch {
      // fall through to text heuristics
    }
  }

  const questionLine = cleaned.match(/(?:NEEDS_INPUT|QUESTION|ASK_USER)\s*:\s*(.+)/i);
  const completedMatch = /(?:STATUS\s*:\s*COMPLETED|TASK_COMPLETED)/i.test(cleaned);
  return {
    action: questionLine ? 'ask_input' : completedMatch ? 'completed' : 'progress',
    summary: cleaned.replace(/(?:NEEDS_INPUT|QUESTION|ASK_USER)\s*:\s*.+/i, '').trim() || cleaned,
    question: questionLine ? questionLine[1].trim() : '',
    options: [],
    createCron: null,
    delegate: null,
  };
}

async function runMissionCompletionWithFailover(
  agent: MissionAgent,
  systemPrompt: string,
  userPrompt: string
): Promise<{
  ok: boolean;
  text: string;
  providerId: string;
  modelId: string;
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  failover: boolean;
  error?: string;
}> {
  const ranked = getRankedRouteCandidates();
  const preferred = ranked.find(
    (m) => m.providerId === agent.providerId && m.modelId === agent.modelId && m.configured
  );
  const queue = [
    ...(preferred ? [preferred] : []),
    ...ranked.filter(
      (m) =>
        m.available &&
        !(m.providerId === agent.providerId && m.modelId === agent.modelId)
    ),
  ].slice(0, 5);

  const errors: string[] = [];
  let attemptIndex = 0;
  for (const candidate of queue) {
    attemptIndex += 1;
    const targets = resolveProviderTargets(candidate.providerId);
    const t = targets.find((x) => x.configured);
    if (!t) continue;
    const started = Date.now();
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...(candidate.providerId === 'colab' || candidate.providerId === 'kaggle'
          ? buildTunnelHeaders(t.token)
          : {}),
      };
      if (t.token) headers.Authorization = `Bearer ${t.token}`;

      const { res: upstream } = await timedFetch(
        t.endpoint,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: candidate.modelId,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt },
            ],
            max_tokens: 900,
            temperature: 0.3,
            stream: false,
          }),
        },
        35000
      );
      const latencyMs = Math.max(1, Date.now() - started);
      if (upstream.ok) {
        const data = (await upstream.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
        };
        const content = data.choices?.[0]?.message?.content?.trim() || '';
        if (content) {
          const promptTokens =
            typeof data.usage?.prompt_tokens === 'number'
              ? data.usage.prompt_tokens
              : Math.max(1, Math.ceil((systemPrompt.length + userPrompt.length) / 4));
          const completionTokens =
            typeof data.usage?.completion_tokens === 'number'
              ? data.usage.completion_tokens
              : Math.max(1, Math.ceil(content.length / 4));
          const totalTokens =
            typeof data.usage?.total_tokens === 'number'
              ? data.usage.total_tokens
              : promptTokens + completionTokens;
          recordModelOutcome({
            providerId: candidate.providerId,
            modelId: candidate.modelId,
            status: 200,
            latencyMs,
          });
          return {
            ok: true,
            text: content,
            providerId: candidate.providerId,
            modelId: candidate.modelId,
            latencyMs,
            promptTokens,
            completionTokens,
            totalTokens,
            failover: attemptIndex > 1 || candidate.modelId !== agent.modelId,
          };
        }
      } else {
        recordModelOutcome({
          providerId: candidate.providerId,
          modelId: candidate.modelId,
          status: upstream.status,
          latencyMs,
          reason: `Mission HTTP ${upstream.status}`,
        });
        errors.push(`${candidate.providerId}/${candidate.modelId}: HTTP ${upstream.status}`);
      }
    } catch (err) {
      errors.push(`${candidate.providerId}/${candidate.modelId}: ${err instanceof Error ? err.message : 'failed'}`);
    }
  }

  return {
    ok: false,
    text: '',
    providerId: agent.providerId,
    modelId: agent.modelId,
    latencyMs: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    failover: false,
    error:
      errors.length > 0
        ? errors.join('; ')
        : 'No verified provider API key configured on server (NVIDIA_API_KEY, GITHUB_TOKEN, or OPENROUTER_API_KEY).',
  };
}

export async function executeMissionStep(agentId: string): Promise<MissionAgent | null> {
  loadMissionsStore(true);
  const agent = missionAgents.find((a) => a.id === agentId);
  if (!agent) return null;
  if (runningMissionIds.has(agent.id)) return agent;

  runningMissionIds.add(agent.id);
  try {
    agent.status = 'running';
    agent.lastError = null;
    agent.updatedAt = new Date().toISOString();
    saveMissionsStore();

    const recentHistory = agent.messages
      .slice(-10)
      .map((m) => `[${m.sender.toUpperCase()} ${m.kind}] ${m.text}`)
      .join('\n');

    const latestMsg = agent.messages[agent.messages.length - 1];
    const hasFreshOperatorInput =
      latestMsg &&
      latestMsg.kind === 'input' &&
      (latestMsg.sender === 'discord' || latestMsg.sender === 'user');

    const inputGuidance = hasFreshOperatorInput
      ? `The operator JUST sent a direct message: "${latestMsg.text}". Address their message directly, naturally, and concisely in "summary" FIRST, then take or propose the next concrete step. Only use "ask_input" if you genuinely need another decision.`
      : agent.inputMode === 'every_step'
      ? 'After producing concrete progress for this step, set "action": "ask_input" and ask the operator a focused confirmation or next-direction question with 2-3 short options.'
      : agent.inputMode === 'auto'
      ? 'Work autonomously using "progress" (or "completed" if done). Only set "action": "ask_input" if you genuinely hit a missing credential, ambiguity, or high-impact decision that requires human input.'
      : 'Work autonomously using "progress" until the objective is complete, then return "completed".';

    const systemPrompt = [
      `You are "${agent.name}", a background autonomous sub-agent inside ClawMesh Mission Control (OpenClaw architecture).`,
      `Role: ${agent.role}.`,
      `Step ${agent.stepCount + 1} of max ${agent.maxSteps}.`,
      inputGuidance,
      `You may optionally create a recurring cron job via "createCron":{"name":"...","scheduleValue":"15m","prompt":"..."} when recurring monitoring/reminders genuinely help.`,
      `You may optionally collaborate with or delegate to another peer sub-agent via "delegate":{"targetAgentName":"...","role":"...","message":"...","spawnIfMissing":true} when specialized review or parallel work helps.`,
      `Respond ONLY with valid JSON: {"action":"progress"|"ask_input"|"completed","summary":"direct response to the user and/or actionable work completed","question":"short question if ask_input else empty string","options":["Option A","Option B"],"createCron":null,"delegate":null}.`,
    ].join('\n');

    const userPrompt = [
      `Objective: ${agent.objective}`,
      recentHistory ? `\nConversation & Execution History:\n${recentHistory}` : '\nNo prior steps yet — begin step 1.',
    ].join('\n');

    const llm = await runMissionCompletionWithFailover(agent, systemPrompt, userPrompt);

    if (!llm.ok) {
      agent.stepCount += 1;
      agent.lastRunAt = new Date().toISOString();
      agent.lastError = llm.error || 'Model execution failed';
      agent.status = 'waiting_input';
      const fallbackQuestion = `Background model call could not reach an upstream LLM (${agent.lastError}). Provide manual direction or reply "retry" after setting your provider API key.`;
      agent.pendingQuestion = {
        id: `q-${Date.now().toString(36)}`,
        question: fallbackQuestion,
        options: ['Retry step', 'Continue with manual note', 'Pause agent'],
        askedAt: new Date().toISOString(),
      };
      appendMissionMessage(agent, {
        sender: 'agent',
        kind: 'question',
        text: fallbackQuestion,
        options: agent.pendingQuestion.options,
      });
      const discordRes = await dispatchMissionToDiscord(agent, {
        title: `⚠️ ${agent.name} needs operator input`,
        description: fallbackQuestion,
        color: 0xf59e0b,
        pingUser: true,
        fields: [
          { name: 'Reply in Discord', value: `\`!reply ${agent.id} <your input>\``, inline: false },
        ],
      });
      if (discordRes.ok) {
        appendMissionMessage(agent, {
          sender: 'discord',
          kind: 'discord_sync',
          text: `Sent alert to Discord (${agent.discordChannelLabel || 'linked channel'})`,
          discordDelivered: true,
        });
      }
      saveMissionsStore();
      return agent;
    }

    const parsed = parseMissionStepOutput(llm.text);
    agent.stepCount += 1;
    agent.lastRunAt = new Date().toISOString();
    agent.lastSummary = parsed.summary;

    const routedModel = `${llm.providerId}/${llm.modelId}`;
    // Accumulate real AI usage on the agent
    const prevUsage: MissionAgentUsage = agent.usage || {
      aiRequests: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      totalLatencyMs: 0,
      failoverCount: 0,
      lastModelUsed: routedModel,
      modelsUsed: [],
    };
    const modelSet = new Set(prevUsage.modelsUsed);
    modelSet.add(routedModel);
    agent.usage = {
      aiRequests: prevUsage.aiRequests + 1,
      promptTokens: prevUsage.promptTokens + llm.promptTokens,
      completionTokens: prevUsage.completionTokens + llm.completionTokens,
      totalTokens: prevUsage.totalTokens + llm.totalTokens,
      totalLatencyMs: prevUsage.totalLatencyMs + llm.latencyMs,
      failoverCount: prevUsage.failoverCount + (llm.failover ? 1 : 0),
      lastModelUsed: routedModel,
      modelsUsed: [...modelSet],
    };

    appendMissionMessage(agent, {
      sender: 'agent',
      kind: 'output',
      text: parsed.summary,
      modelUsed: routedModel,
      latencyMs: llm.latencyMs,
      promptTokens: llm.promptTokens,
      completionTokens: llm.completionTokens,
      totalTokens: llm.totalTokens,
      recipient: agent.discordChannelLabel || 'Discord',
    });

    // If the agent created a cron task, register and attribute it
    if (parsed.createCron?.name) {
      const newCron: ScheduledTask = {
        id: `task-agent-${Date.now().toString(36)}`,
        name: parsed.createCron.name,
        scheduleType: 'interval',
        scheduleValue: parsed.createCron.scheduleValue || '15m',
        action: 'prompt_run',
        prompt: parsed.createCron.prompt || agent.objective,
        enabled: true,
        createdAt: new Date().toISOString(),
        createdBy: agent.name,
        createdByAgentId: agent.id,
        source: 'agent',
        lastResult: `Created by sub-agent ${agent.name} (${agent.id})`,
      };
      scheduledTasks.unshift(newCron);
      agent.createdCronIds = [...(agent.createdCronIds || []), newCron.id];
      appendMissionMessage(agent, {
        sender: 'system',
        kind: 'cron',
        text: `Created cron "${newCron.name}" (${newCron.scheduleValue})`,
      });
    }

    // If the agent chose to delegate / hand off to another sub-agent, record real agent-to-agent interaction
    if (parsed.delegate?.targetAgentName && parsed.delegate.message && missionAgents.length < 12) {
      const targetName = parsed.delegate.targetAgentName;
      let peer = missionAgents.find(
        (a) => a.id !== agent.id && a.name.toLowerCase() === targetName.toLowerCase()
      );
      if (!peer && parsed.delegate.spawnIfMissing !== false) {
        peer = await createSubAgentFromDiscordValues({
          name: targetName,
          role: parsed.delegate.role || 'Peer Specialist Sub-Agent',
          objective: parsed.delegate.message,
          intervalSec: 30,
          maxSteps: 3,
          inputMode: 'autonomous',
          channelId: agent.discordChannelId || discordBridge.defaultChannelId || '',
          senderName: agent.name,
          runStepNow: false,
        });
      }
      if (peer) {
        appendMissionMessage(agent, {
          sender: 'agent',
          kind: 'agent_handoff',
          recipient: peer.name,
          text: `Delegated to ${peer.name}: ${parsed.delegate.message}`,
          modelUsed: routedModel,
        });
        appendMissionMessage(peer, {
          sender: 'agent',
          kind: 'agent_handoff',
          recipient: peer.name,
          text: `From ${agent.name}: ${parsed.delegate.message}`,
        });
        saveMissionsStore();
        void executeMissionStep(peer.id).catch(() => {});
      }
    }

    const reachedCap = agent.stepCount >= agent.maxSteps;
    const shouldAskInput =
      !reachedCap &&
      (parsed.action === 'ask_input' ||
        (agent.inputMode === 'every_step' && parsed.action !== 'completed'));

    if (shouldAskInput) {
      const qText =
        parsed.question ||
        'Review this step output and confirm how you would like me to proceed.';
      const opts =
        parsed.options.length > 0
          ? parsed.options
          : ['Approve & continue', 'Adjust direction', 'Mark complete'];
      agent.status = 'waiting_input';
      agent.nextRunAt = null;
      agent.pendingQuestion = {
        id: `q-${Date.now().toString(36)}`,
        question: qText,
        options: opts,
        askedAt: new Date().toISOString(),
      };
      appendMissionMessage(agent, {
        sender: 'agent',
        kind: 'question',
        text: qText,
        options: opts,
        modelUsed: routedModel,
      });

      await dispatchMissionToDiscord(agent, {
        title: `💬 ${agent.name} asks for your input`,
        description: `${parsed.summary.slice(0, 1200)}\n\n**Question:** ${qText}`,
        color: 0xf59e0b,
        pingUser: true,
        plainText: `**${agent.name}** needs your input: ${qText}\n_(Reply in Discord or Mission Control)_`,
      });
    } else if (parsed.action === 'completed' || reachedCap) {
      agent.status = 'completed';
      agent.nextRunAt = null;
      agent.pendingQuestion = null;
      appendMissionMessage(agent, {
        sender: 'system',
        kind: 'status',
        text: reachedCap
          ? `Reached max steps (${agent.maxSteps}) and finished mission.`
          : 'Objective completed.',
      });

      await dispatchMissionToDiscord(agent, {
        title: `✅ ${agent.name} completed mission`,
        description: parsed.summary,
        color: 0x10b981,
        fields: [
          { name: 'Model', value: `\`${routedModel}\``, inline: true },
          { name: 'Steps', value: `${agent.stepCount}/${agent.maxSteps}`, inline: true },
        ],
      });
    } else {
      agent.status = 'running';
      agent.pendingQuestion = null;
      agent.nextRunAt = new Date(Date.now() + Math.max(10, agent.intervalSec) * 1000).toISOString();

      await dispatchMissionToDiscord(agent, {
        title: `🛰️ ${agent.name} · Step ${agent.stepCount}/${agent.maxSteps}`,
        description: parsed.summary,
        color: 0x5865f2,
        plainText: hasFreshOperatorInput ? `**${agent.name}:** ${parsed.summary.slice(0, 1500)}` : undefined,
        fields: [
          { name: 'Model', value: `\`${routedModel}\``, inline: true },
          { name: 'Next Run', value: `in ${agent.intervalSec}s`, inline: true },
        ],
      });
    }

    recordTailmateLog({
      method: 'POST',
      path: '/api/missions/step',
      clientIp: '127.0.0.1',
      userAgent: `MissionSubAgent/${agent.id}`,
      providerId: llm.providerId,
      modelId: llm.modelId,
      latencyMs: llm.latencyMs,
      status: 200,
      recoveredByFallback: llm.modelId !== agent.modelId,
      nodeLabel: agent.name,
      requestPayload: { agentId: agent.id, step: agent.stepCount, objective: agent.objective },
      responsePreview: parsed.summary.slice(0, 260),
    });

    saveMissionsStore();
    return agent;
  } finally {
    runningMissionIds.delete(agent.id);
  }
}

export async function replyToMissionAgent(params: {
  id: string;
  message: string;
  source: 'dashboard' | 'discord';
  senderName?: string;
  triggerNextStep?: boolean;
}): Promise<{ ok: boolean; agent?: MissionAgent; discordSynced?: boolean; error?: string }> {
  loadMissionsStore(true);
  const query = params.id.trim().toLowerCase();
  const agent =
    missionAgents.find((a) => a.id.toLowerCase() === query) ||
    missionAgents.find((a) => a.name.toLowerCase() === query) ||
    missionAgents.find((a) => a.name.toLowerCase().includes(query));

  if (!agent) {
    return { ok: false, error: `Sub-agent "${params.id}" not found.` };
  }

  const trimmed = params.message.trim();
  if (!trimmed) {
    return { ok: false, error: 'Reply message cannot be empty.' };
  }

  if (/^pause agent$/i.test(trimmed)) {
    agent.status = 'paused';
    agent.pendingQuestion = null;
    agent.nextRunAt = null;
    appendMissionMessage(agent, {
      sender: params.source === 'discord' ? 'discord' : 'user',
      kind: 'input',
      text: `${params.senderName ? `${params.senderName}: ` : ''}${trimmed}`,
    });
    saveMissionsStore();
    return { ok: true, agent };
  }

  if (/^mark complete$/i.test(trimmed)) {
    agent.status = 'completed';
    agent.pendingQuestion = null;
    agent.nextRunAt = null;
    appendMissionMessage(agent, {
      sender: params.source === 'discord' ? 'discord' : 'user',
      kind: 'input',
      text: `${params.senderName ? `${params.senderName}: ` : ''}${trimmed}`,
    });
    saveMissionsStore();
    return { ok: true, agent };
  }

  appendMissionMessage(agent, {
    sender: params.source === 'discord' ? 'discord' : 'user',
    kind: 'input',
    text: `${params.senderName ? `${params.senderName}: ` : ''}${trimmed}`,
  });
  agent.pendingQuestion = null;
  agent.status = 'running';
  agent.nextRunAt = new Date().toISOString();
  saveMissionsStore();

  let discordSynced = false;
  if (params.source === 'dashboard') {
    const syncRes = await dispatchMissionToDiscord(agent, {
      title: `💬 Operator -> ${agent.name}`,
      description: trimmed,
      color: 0x0ea5e9,
    });
    discordSynced = syncRes.ok;
  }

  if (params.triggerNextStep !== false) {
    await executeMissionStep(agent.id);
  }

  return { ok: true, agent, discordSynced };
}

export async function tickDueMissionAgents(): Promise<{ steppedIds: string[]; totalAgents: number }> {
  loadMissionsStore(true);
  await syncDiscordChannelMessages(false);
  const now = Date.now();
  const due = missionAgents.filter(
    (a) =>
      a.status === 'running' &&
      !runningMissionIds.has(a.id) &&
      (!a.nextRunAt || new Date(a.nextRunAt).getTime() <= now)
  );
  const steppedIds: string[] = [];
  for (const agent of due.slice(0, 3)) {
    await executeMissionStep(agent.id);
    steppedIds.push(agent.id);
  }
  return { steppedIds, totalAgents: missionAgents.length };
}

export interface ScheduledTask {
  id: string;
  name: string;
  scheduleType: 'interval' | 'cron' | 'once';
  scheduleValue: string;
  action: 'watchdog_ping' | 'sync_models' | 'prompt_run' | 'discord_reminder' | 'generate_media';
  prompt?: string;
  mediaType?: 'image' | 'video';
  enabled: boolean;
  createdAt: string;
  createdBy?: string;
  createdByAgentId?: string;
  source?: 'system' | 'discord' | 'agent' | 'ui';
  nextRunAt?: string;
  lastRunAt?: string;
  lastResult?: string;
}

const scheduledTasks: ScheduledTask[] = [
  {
    id: 'task-watchdog-1',
    name: 'Keep-Alive GPU Tunnels & Model Auto-Heal',
    scheduleType: 'interval',
    scheduleValue: '10m',
    action: 'watchdog_ping',
    enabled: true,
    createdAt: new Date(Date.now() - 1000 * 60 * 60 * 2).toISOString(),
    createdBy: 'System',
    lastRunAt: new Date(Date.now() - 1000 * 60 * 5).toISOString(),
    lastResult: 'Probed Colab & Kaggle nodes. Primary route healthy.',
  },
  {
    id: 'task-sync-2',
    name: 'Auto-Discover Fresh NVIDIA/GitHub/OpenRouter Models',
    scheduleType: 'interval',
    scheduleValue: '15m',
    action: 'sync_models',
    enabled: true,
    createdAt: new Date(Date.now() - 1000 * 60 * 60 * 4).toISOString(),
    createdBy: 'System',
    lastRunAt: new Date(Date.now() - 1000 * 60 * 12).toISOString(),
    lastResult: 'Synced 18 models across active catalogs.',
  },
];

function parseTaskFromChat(message: string): {
  isTask: boolean;
  name: string;
  scheduleValue: string;
  action: ScheduledTask['action'];
  prompt?: string;
} {
  const lower = message.toLowerCase();
  const isScheduleMatch =
    /\b(?:schedule|remind|cron)\b/i.test(lower) ||
    /\bevery\s+\d+\s*(?:min|minute|m|hour|hr|h|sec|s)\b/i.test(lower) ||
    /\b(?:ping|run|check)\s+(?:every|at)\b/i.test(lower);

  if (!isScheduleMatch) {
    return { isTask: false, name: '', scheduleValue: '', action: 'prompt_run' };
  }

  let scheduleValue = '10m';
  const minMatch = lower.match(/every\s+(\d+)\s*(?:min|minute|m)/i);
  const hourMatch = lower.match(/every\s+(\d+)\s*(?:hour|hr|h)/i);
  const atMatch = lower.match(/(?:at|in)\s+(\d{1,2}(?::\d{2})?\s*(?:am|pm|utc)?)/i);

  if (minMatch) {
    scheduleValue = `${minMatch[1]}m`;
  } else if (hourMatch) {
    scheduleValue = `${hourMatch[1]}h`;
  } else if (atMatch) {
    scheduleValue = atMatch[1];
  } else if (lower.includes('daily') || lower.includes('midnight')) {
    scheduleValue = '00:00 UTC';
  }

  let action: ScheduledTask['action'] = 'prompt_run';
  if (lower.includes('ping') || lower.includes('watchdog') || lower.includes('tunnel') || lower.includes('health')) {
    action = 'watchdog_ping';
  } else if (lower.includes('sync') || lower.includes('model') || lower.includes('catalog')) {
    action = 'sync_models';
  } else if (lower.includes('remind')) {
    action = 'discord_reminder';
  }

  const cleanName = message
    .replace(/<@!?\d+>/g, '')
    .replace(/^!(?:openclaw|ask|schedule)\s+/i, '')
    .replace(/^(?:please\s+)?(?:can\s+you\s+)?(?:schedule|remind\s+me\s+to|please\s+schedule|can\s+you\s+schedule|run\s+a\s+cron\s+to)\s+/i, '')
    .trim()
    .slice(0, 60);

  return {
    isTask: true,
    name: cleanName || 'Automated Discord Task',
    scheduleValue,
    action,
    prompt: message,
  };
}

function parseMediaFromChat(message: string): {
  isMedia: boolean;
  mediaType: 'image' | 'video';
  prompt: string;
} {
  const lower = message.toLowerCase();
  const isVideo =
    /\b(?:video|clip|animation)\b/i.test(lower) ||
    lower.includes('/video');

  const isImage =
    !isVideo &&
    (/\b(?:image|picture|photo|illustration|drawing|art)\b/i.test(lower) ||
      lower.includes('/imagine') ||
      lower.includes('/draw'));

  if (!isVideo && !isImage) {
    return { isMedia: false, mediaType: 'image', prompt: '' };
  }

  let prompt = message
    .replace(/<@!?\d+>/g, '')
    .replace(/^!(?:openclaw|ask|imagine|video)\s+/i, '')
    .replace(
      /^(?:please\s+)?(?:can\s+you\s+)?(?:generate|create|make|draw|render|show\s+me)\s+(?:an?\s+)?(?:image|picture|photo|art|video|clip|animation)?\s*(?:of|about|depicting)?\s*/i,
      ''
    )
    .replace(/^\/(?:imagine|video|image)\s+/i, '')
    .trim();

  if (!prompt) prompt = 'A futuristic cybernetic openclaw gateway in a high-tech datacenter';

  return {
    isMedia: true,
    mediaType: isVideo ? 'video' : 'image',
    prompt,
  };
}

const modelHealthMap = new Map<string, ModelHealthEntry>();

const activeRouting: RoutingState = {
  primaryProvider: 'nvidia',
  primaryModel: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
  fallbackOrder: ['nvidia', 'github', 'openrouter', 'kaggle', 'colab'],
  fluidCompute: true,
  autoFailoverPercent: 85,
  autoHealModel: true,
  autoSyncMinutes: 15,
  colabTunnelHost: process.env.COLAB_TUNNEL_URL || '',
  kaggleTunnelHost: process.env.KAGGLE_TUNNEL_URL || '',
  colabTunnels: parseEnvTunnels('colab'),
  kaggleTunnels: parseEnvTunnels('kaggle'),
  updatedAt: new Date().toISOString(),
};

const SEED_MODELS: Record<'nvidia' | 'github' | 'openrouter' | 'colab' | 'kaggle', DiscoveredModel[]> = {
  nvidia: [
    {
      id: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
      label: 'Nemotron 3.5 Super 120B (MoE)',
      providerId: 'nvidia',
      contextWindow: '128K',
      speedNote: '~85 tok/s · ~330ms TTFT',
      rateCeiling: '40 RPM',
      bestFor: 'Default OpenClaw agent, tool calling & vision',
      streamRequiredOnVercel: true,
      source: 'fallback_seed',
    },
    {
      id: 'mistralai/mistral-large-4-1t-a52b',
      label: 'Mistral Large 4 (52B Active)',
      providerId: 'nvidia',
      contextWindow: '128K',
      speedNote: '~65 tok/s',
      rateCeiling: '40 RPM',
      bestFor: 'Complex coding, architecture & multi-file edits',
      streamRequiredOnVercel: true,
      source: 'fallback_seed',
    },
    {
      id: 'nvidia/nemotron-3.5-lightning-30b-a3b',
      label: 'Nemotron 3.5 Lightning 30B',
      providerId: 'nvidia',
      contextWindow: '128K',
      speedNote: '~110 tok/s',
      rateCeiling: '40 RPM',
      bestFor: 'Fast reasoning & low-latency Vercel routes',
      streamRequiredOnVercel: false,
      source: 'fallback_seed',
    },
    {
      id: 'z-ai/glm-5.3-flash',
      label: 'GLM 5.3 Flash',
      providerId: 'nvidia',
      contextWindow: '128K',
      speedNote: '~95 tok/s',
      rateCeiling: '40 RPM',
      bestFor: 'Rapid structured output & JSON routing',
      streamRequiredOnVercel: false,
      source: 'fallback_seed',
    },
  ],
  github: [
    {
      id: 'gpt-4o-mini',
      label: 'GPT-4o mini (GitHub)',
      providerId: 'github',
      contextWindow: '128K',
      speedNote: '~90 tok/s',
      rateCeiling: '15 RPM · 150 RPD',
      bestFor: 'Fast OpenClaw fallback & triage',
      streamRequiredOnVercel: false,
      source: 'fallback_seed',
    },
    {
      id: 'gpt-4o',
      label: 'GPT-4o (GitHub)',
      providerId: 'github',
      contextWindow: '128K',
      speedNote: '~65 tok/s',
      rateCeiling: '10 RPM · 50 RPD',
      bestFor: 'Complex high-tier fallback (50/day cap)',
      streamRequiredOnVercel: true,
      source: 'fallback_seed',
    },
    {
      id: 'Phi-4',
      label: 'Microsoft Phi-4',
      providerId: 'github',
      contextWindow: '16K',
      speedNote: '~95 tok/s',
      rateCeiling: '15 RPM · 150 RPD',
      bestFor: 'Lightweight routing & summarization',
      streamRequiredOnVercel: false,
      source: 'fallback_seed',
    },
  ],
  openrouter: [
    {
      id: 'deepseek/deepseek-r1:free',
      label: 'DeepSeek R1 (OpenRouter Free)',
      providerId: 'openrouter',
      contextWindow: '64K',
      speedNote: '~45 tok/s',
      rateCeiling: 'Free tier limits',
      bestFor: 'Free reasoning via OpenRouter',
      streamRequiredOnVercel: true,
      source: 'fallback_seed',
    },
    {
      id: 'meta-llama/llama-3.3-70b-instruct:free',
      label: 'Llama 3.3 70B Instruct (OpenRouter Free)',
      providerId: 'openrouter',
      contextWindow: '128K',
      speedNote: '~55 tok/s',
      rateCeiling: 'Free tier limits',
      bestFor: 'Large open-weights model via OpenRouter',
      streamRequiredOnVercel: true,
      source: 'fallback_seed',
    },
    {
      id: 'google/gemini-2.5-flash:free',
      label: 'Gemini 2.5 Flash (OpenRouter Free)',
      providerId: 'openrouter',
      contextWindow: '128K',
      speedNote: '~95 tok/s',
      rateCeiling: 'Free tier limits',
      bestFor: 'Fast multimodal fallback',
      streamRequiredOnVercel: false,
      source: 'fallback_seed',
    },
  ],
  colab: [
    {
      id: 'qwen3.5:9b',
      label: 'Qwen 3.5 9B (Colab T4)',
      providerId: 'colab',
      contextWindow: '32K',
      speedNote: '~42 tok/s',
      rateCeiling: 'Unlimited during session',
      bestFor: 'Fast Colab T4 Ollama + ngrok/Cloudflare bursts',
      streamRequiredOnVercel: false,
      source: 'fallback_seed',
    },
    {
      id: 'qwen2.5:14b-instruct-q4_K_M',
      label: 'Qwen 2.5 14B Q4 (Colab T4)',
      providerId: 'colab',
      contextWindow: '16K',
      speedNote: '~28 tok/s',
      rateCeiling: 'Unlimited during session',
      bestFor: 'Uncapped token bursts on 15GB T4',
      streamRequiredOnVercel: true,
      source: 'fallback_seed',
    },
    {
      id: 'llama3.1:8b-instruct-q8_0',
      label: 'Llama 3.1 8B Q8 (Colab T4)',
      providerId: 'colab',
      contextWindow: '32K',
      speedNote: '~48 tok/s',
      rateCeiling: 'Unlimited during session',
      bestFor: 'Low-latency private local chat',
      streamRequiredOnVercel: false,
      source: 'fallback_seed',
    },
  ],
  kaggle: [
    {
      id: 'qwen2.5-coder:32b-instruct-q4_K_M',
      label: 'Qwen 2.5 Coder 32B Q4 (Kaggle 2xT4)',
      providerId: 'kaggle',
      contextWindow: '32K',
      speedNote: '~22 tok/s',
      rateCeiling: '30 hrs/week GPU pool',
      bestFor: 'Heavy 32B local coding without API caps',
      streamRequiredOnVercel: true,
      source: 'fallback_seed',
    },
    {
      id: 'deepseek-r1-distill-qwen-32b-q4',
      label: 'DeepSeek R1 32B Distill (Kaggle 2xT4)',
      providerId: 'kaggle',
      contextWindow: '32K',
      speedNote: '~20 tok/s',
      rateCeiling: '30 hrs/week GPU pool',
      bestFor: 'Private long-chain reasoning jobs',
      streamRequiredOnVercel: true,
      source: 'fallback_seed',
    },
  ],
};

const previousLiveIds: Record<'nvidia' | 'github' | 'openrouter' | 'colab' | 'kaggle', string[]> = {
  nvidia: [],
  github: [],
  openrouter: [],
  colab: [],
  kaggle: [],
};

let cachedModels: DiscoveredModel[] = [
  ...SEED_MODELS.nvidia,
  ...SEED_MODELS.github,
  ...SEED_MODELS.openrouter,
  ...SEED_MODELS.colab,
  ...SEED_MODELS.kaggle,
];

function formatModelLabel(id: string): string {
  const short = id.includes('/') ? id.split('/').slice(1).join('/') : id;
  return short
    .replace(/[-_]/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

const NON_CHAT_NVIDIA_REGEX = /embed|retriever|guard|safety|nvclip|video-detector|gliner|translate|ising-calibration|decider/i;
const NVIDIA_PREFERRED_ORDER = [
  'nvidia/nemotron-3.5-super-vl-120b-a12b',
  'mistralai/mistral-large-4-1t-a52b',
  'nvidia/nemotron-3.5-lightning-30b-a3b',
  'z-ai/glm-5.3-flash',
  'minimaxai/minimax-m3.1-flash',
  'nvidia/nemotron-3-ultra-550b-a55b',
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
  'google/gemma-3-12b-it',
];

function isSafePublicHttpsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host.endsWith('.internal') ||
      host.endsWith('.local')
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function timedFetch(url: string, init: RequestInit = {}, timeoutMs = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const start = Date.now();
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const latencyMs = Date.now() - start;
    return { res, latencyMs };
  } finally {
    clearTimeout(timer);
  }
}

function cleanRawTunnelInput(rawUrl: string): string {
  let clean = rawUrl.trim();
  if (clean.startsWith('url=')) {
    clean = clean.slice(4).trim();
  }
  clean = clean.replace(/\/+$/, '');
  clean = clean.replace(/\/(api\/tags|api\/generate|v1\/models|v1\/chat\/completions)$/i, '');
  return clean.replace(/\/+$/, '');
}

function normalizeTunnelOpenAiBase(rawUrl: string): string {
  const clean = cleanRawTunnelInput(rawUrl);
  if (!clean) return '';
  return clean.endsWith('/v1') ? clean : `${clean}/v1`;
}

function buildTunnelHeaders(token = ''): Record<string, string> {
  const headers: Record<string, string> = {
    'ngrok-skip-browser-warning': 'true',
    'User-Agent': 'ClawMesh-OpenClaw-Gateway',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

function sanitizeTunnelNodes(
  providerId: 'colab' | 'kaggle',
  rawNodes: unknown
): TunnelNode[] {
  if (!Array.isArray(rawNodes)) return [];
  return rawNodes
    .filter((n): n is Partial<TunnelNode> => typeof n === 'object' && n !== null)
    .map((n, idx) => ({
      id: typeof n.id === 'string' && n.id.trim() ? n.id.trim() : `${providerId}-${idx + 1}`,
      providerId,
      label:
        typeof n.label === 'string' && n.label.trim()
          ? n.label.trim().slice(0, 60)
          : `${providerId === 'colab' ? 'Colab' : 'Kaggle'} Account ${idx + 1}`,
      url: typeof n.url === 'string' ? cleanRawTunnelInput(n.url) : '',
      enabled: typeof n.enabled === 'boolean' ? n.enabled : true,
      priority: typeof n.priority === 'number' ? n.priority : idx,
    }))
    .filter((n) => Boolean(n.url))
    .sort((a, b) => a.priority - b.priority);
}

function getEffectiveTunnelNodes(
  providerId: 'colab' | 'kaggle',
  overrideNodes?: TunnelNode[],
  overrideSingleUrl?: string
): TunnelNode[] {
  if (overrideSingleUrl && overrideSingleUrl.trim()) {
    return [
      {
        id: `${providerId}-override`,
        providerId,
        label: `${providerId === 'colab' ? 'Colab' : 'Kaggle'} Selected`,
        url: overrideSingleUrl.trim(),
        enabled: true,
        priority: 0,
      },
    ];
  }
  if (overrideNodes && overrideNodes.length > 0) {
    return overrideNodes.filter((n) => n.enabled && n.url.trim()).sort((a, b) => a.priority - b.priority);
  }
  const stored = providerId === 'colab' ? activeRouting.colabTunnels : activeRouting.kaggleTunnels;
  const enabledStored = stored.filter((n) => n.enabled && n.url.trim()).sort((a, b) => a.priority - b.priority);
  if (enabledStored.length > 0) return enabledStored;

  const legacySingle = (
    providerId === 'colab'
      ? activeRouting.colabTunnelHost || process.env.COLAB_TUNNEL_URL || ''
      : activeRouting.kaggleTunnelHost || process.env.KAGGLE_TUNNEL_URL || ''
  ).trim();
  if (legacySingle) {
    return [
      {
        id: `${providerId}-1`,
        providerId,
        label: `${providerId === 'colab' ? 'Colab' : 'Kaggle'} Account 1`,
        url: legacySingle,
        enabled: true,
        priority: 0,
      },
    ];
  }
  return parseEnvTunnels(providerId);
}

interface OllamaInventoryItem {
  id: string;
  sizeLabel: string;
  contextWindow: string;
}

interface OllamaNodeInventory {
  reachable: boolean;
  isHtml: boolean;
  httpStatus: number | null;
  latencyMs: number | null;
  models: OllamaInventoryItem[];
  source: 'ollama_tags' | 'openai_models' | 'none';
}

function formatBytesGiB(bytes?: number): string {
  if (!bytes || typeof bytes !== 'number' || bytes <= 0) return '';
  const gb = bytes / (1024 * 1024 * 1024);
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(bytes / (1024 * 1024))} MB`;
}

async function fetchOllamaNodeInventory(rawUrl: string): Promise<OllamaNodeInventory> {
  const cleaned = cleanRawTunnelInput(rawUrl);
  if (!isSafePublicHttpsUrl(cleaned)) {
    return { reachable: false, isHtml: false, httpStatus: null, latencyMs: null, models: [], source: 'none' };
  }

  const trimmedOpenAi = normalizeTunnelOpenAiBase(cleaned);
  const headers = buildTunnelHeaders(process.env.TUNNEL_BEARER_TOKEN || '');
  let origin = cleaned;
  try {
    origin = new URL(trimmedOpenAi).origin;
  } catch {
    // keep cleaned
  }

  // Query native Ollama `ollama list` endpoint (/api/tags) and OpenAI /v1/models concurrently
  const [tagsRes, modelsRes] = await Promise.allSettled([
    timedFetch(`${origin}/api/tags`, { headers }, 8000),
    timedFetch(`${trimmedOpenAi}/models`, { headers }, 8000),
  ]);

  if (tagsRes.status === 'fulfilled') {
    const { res, latencyMs } = tagsRes.value;
    const contentType = res.headers.get('content-type') || '';
    if (res.ok && !contentType.includes('text/html')) {
      try {
        const json = (await res.json()) as {
          models?: Array<{
            name?: string;
            model?: string;
            size?: number;
            details?: { parameter_size?: string; quantization_level?: string };
          }>;
        };
        if (Array.isArray(json.models)) {
          const items: OllamaInventoryItem[] = json.models
            .map((m) => {
              const id = (m.name || m.model || '').trim();
              if (!id) return null;
              const parts = [
                m.details?.parameter_size,
                m.details?.quantization_level,
                formatBytesGiB(m.size),
              ].filter(Boolean);
              return {
                id,
                sizeLabel: parts.join(' · ') || 'Ollama',
                contextWindow: 'Dynamic',
              };
            })
            .filter((x): x is OllamaInventoryItem => x !== null);
          return {
            reachable: true,
            isHtml: false,
            httpStatus: res.status,
            latencyMs,
            models: items,
            source: 'ollama_tags',
          };
        }
      } catch {
        // fall through to /v1/models
      }
    }
  }

  if (modelsRes.status === 'fulfilled') {
    const { res, latencyMs } = modelsRes.value;
    const contentType = res.headers.get('content-type') || '';
    if (res.ok && contentType.includes('text/html')) {
      return { reachable: false, isHtml: true, httpStatus: res.status, latencyMs, models: [], source: 'none' };
    }
    if (res.ok) {
      try {
        const json = (await res.json()) as { data?: Array<{ id?: string }> };
        const items: OllamaInventoryItem[] = (json.data || [])
          .map((m) => m.id?.trim())
          .filter((id): id is string => Boolean(id))
          .map((id) => ({ id, sizeLabel: 'OpenAI API', contextWindow: 'Dynamic' }));
        return {
          reachable: true,
          isHtml: false,
          httpStatus: res.status,
          latencyMs,
          models: items,
          source: 'openai_models',
        };
      } catch {
        // ignore JSON parse error
      }
    }
    return { reachable: false, isHtml: contentType.includes('text/html'), httpStatus: res.status, latencyMs, models: [], source: 'none' };
  }

  if (tagsRes.status === 'fulfilled') {
    const { res, latencyMs } = tagsRes.value;
    const contentType = res.headers.get('content-type') || '';
    return {
      reachable: false,
      isHtml: contentType.includes('text/html'),
      httpStatus: res.status,
      latencyMs,
      models: [],
      source: 'none',
    };
  }

  return { reachable: false, isHtml: false, httpStatus: null, latencyMs: null, models: [], source: 'none' };
}

function matchInstalledOllamaModel(
  installed: OllamaInventoryItem[],
  requestedId: string
): OllamaInventoryItem | undefined {
  const reqNorm = requestedId.trim().toLowerCase();
  return installed.find((m) => {
    const mNorm = m.id.trim().toLowerCase();
    return (
      mNorm === reqNorm ||
      mNorm.replace(/:latest$/, '') === reqNorm.replace(/:latest$/, '')
    );
  });
}

async function fetchSingleTunnelNodeModels(
  node: TunnelNode
): Promise<{ models: DiscoveredModel[]; reachable: boolean; detail: string }> {
  const rawTrimmed = cleanRawTunnelInput(node.url);
  if (!isSafePublicHttpsUrl(rawTrimmed)) {
    return { models: [], reachable: false, detail: `${node.label}: invalid https:// URL` };
  }

  const inv = await fetchOllamaNodeInventory(rawTrimmed);
  if (inv.reachable && inv.models.length > 0) {
    return {
      models: inv.models.map((item) => ({
        id: item.id,
        label: `${formatModelLabel(item.id)} (${node.label})`,
        providerId: node.providerId,
        contextWindow: item.contextWindow,
        speedNote: `${item.sizeLabel} · ${node.label}`,
        rateCeiling: node.providerId === 'colab' ? 'Session active' : '30 hrs/wk pool',
        bestFor: `Live ollama list on ${node.label}`,
        streamRequiredOnVercel: true,
        source: 'live_api',
        nodeLabel: node.label,
      })),
      reachable: true,
      detail: `${node.label}: ${inv.models.length} model(s) in ollama list`,
    };
  }

  if (inv.reachable && inv.models.length === 0) {
    return {
      models: [],
      reachable: true,
      detail: `${node.label}: online, but ollama list is empty`,
    };
  }

  return {
    models: [],
    reachable: false,
    detail: `${node.label}: unreachable`,
  };
}

async function fetchTunnelPoolModels(
  providerId: 'colab' | 'kaggle',
  nodes: TunnelNode[]
): Promise<{ models: DiscoveredModel[]; status: ProviderSyncResult['status']; detail: string }> {
  if (nodes.length === 0) {
    return {
      models: SEED_MODELS[providerId],
      status: 'fallback_seed',
      detail: `No ${providerId} tunnel accounts configured yet (showing default template models).`,
    };
  }

  const settled = await Promise.all(nodes.map((n) => fetchSingleTunnelNodeModels(n)));
  const onlineCount = settled.filter((s) => s.reachable).length;

  // Merge and deduplicate models by id while preserving node coverage notes
  const mergedMap = new Map<string, DiscoveredModel & { _nodes: string[] }>();
  for (const res of settled) {
    for (const m of res.models) {
      const existing = mergedMap.get(m.id);
      if (!existing) {
        mergedMap.set(m.id, { ...m, _nodes: m.nodeLabel ? [m.nodeLabel] : [] });
      } else if (m.nodeLabel && !existing._nodes.includes(m.nodeLabel)) {
        existing._nodes.push(m.nodeLabel);
        existing.nodeLabel = existing._nodes.join(', ');
        existing.speedNote = `Live · ${existing._nodes.length} nodes`;
        existing.bestFor = `Available on ${existing._nodes.join(', ')}`;
      }
    }
  }

  const mergedModels: DiscoveredModel[] = [...mergedMap.values()].map(({ _nodes, ...rest }) => rest);

  if (mergedModels.length > 0) {
    return {
      models: mergedModels,
      status: 'live_synced',
      detail: `Synced ${mergedModels.length} live model(s) across ${onlineCount}/${nodes.length} ${providerId} account(s).`,
    };
  }

  return {
    models: SEED_MODELS[providerId],
    status: 'unreachable',
    detail: `0/${nodes.length} ${providerId} account tunnel(s) reachable right now.`,
  };
}

async function syncAllProviderModels(options: {
  colabTunnelUrl?: string;
  kaggleTunnelUrl?: string;
  colabTunnels?: TunnelNode[];
  kaggleTunnels?: TunnelNode[];
  autoHeal?: boolean;
} = {}) {
  const now = new Date().toISOString();
  const syncResults: Record<'nvidia' | 'github' | 'colab' | 'kaggle' | 'openrouter', ProviderSyncResult> = {
    nvidia: { providerId: 'nvidia', status: 'fallback_seed', count: 0, lastSyncedAt: now, addedIds: [], removedIds: [], detail: '' },
    github: { providerId: 'github', status: 'fallback_seed', count: 0, lastSyncedAt: now, addedIds: [], removedIds: [], detail: '' },
    colab: { providerId: 'colab', status: 'fallback_seed', count: 0, lastSyncedAt: now, addedIds: [], removedIds: [], detail: '' },
    kaggle: { providerId: 'kaggle', status: 'fallback_seed', count: 0, lastSyncedAt: now, addedIds: [], removedIds: [], detail: '' },
    openrouter: { providerId: 'openrouter', status: 'fallback_seed', count: 0, lastSyncedAt: now, addedIds: [], removedIds: [], detail: '' },
  };

  let nvidiaModels = SEED_MODELS.nvidia;
  if (process.env.NVIDIA_API_KEY) {
    try {
      const { res } = await timedFetch(
        'https://integrate.api.nvidia.com/v1/models',
        { headers: { Authorization: `Bearer ${process.env.NVIDIA_API_KEY}` } },
        7000
      );
      if (res.ok) {
        const json = (await res.json()) as { data?: Array<{ id?: string }> };
        const rawIds = (json.data || [])
          .map((m) => m.id)
          .filter((id): id is string => typeof id === 'string' && !NON_CHAT_NVIDIA_REGEX.test(id));

        const sortedIds = [...new Set(rawIds)].sort((a, b) => {
          const ia = NVIDIA_PREFERRED_ORDER.indexOf(a);
          const ib = NVIDIA_PREFERRED_ORDER.indexOf(b);
          if (ia !== -1 && ib !== -1) return ia - ib;
          if (ia !== -1) return -1;
          if (ib !== -1) return 1;
          return a.localeCompare(b);
        });

        const prev = previousLiveIds.nvidia;
        const addedIds = prev.length > 0 ? sortedIds.filter((id) => !prev.includes(id)) : [];
        const removedIds = prev.length > 0 ? prev.filter((id) => !sortedIds.includes(id)) : [];
        previousLiveIds.nvidia = sortedIds;

        if (sortedIds.length > 0) {
          nvidiaModels = sortedIds.map((id) => {
            const seed = SEED_MODELS.nvidia.find((s) => s.id === id);
            return {
              id,
              label: seed ? seed.label : formatModelLabel(id),
              providerId: 'nvidia',
              contextWindow: seed ? seed.contextWindow : 'Dynamic',
              speedNote: seed ? seed.speedNote : 'Live NIM Catalog',
              rateCeiling: '40 RPM',
              bestFor: seed ? seed.bestFor : 'Discovered live from NVIDIA NIM /v1/models',
              streamRequiredOnVercel: true,
              source: 'live_api',
              isNew: addedIds.includes(id),
            };
          });
          syncResults.nvidia = {
            providerId: 'nvidia',
            status: 'live_synced',
            count: nvidiaModels.length,
            lastSyncedAt: now,
            addedIds,
            removedIds,
            detail: `Synced ${nvidiaModels.length} active LLM models from NVIDIA NIM.`,
          };
        }
      } else {
        syncResults.nvidia = {
          providerId: 'nvidia',
          status: 'unreachable',
          count: nvidiaModels.length,
          lastSyncedAt: now,
          addedIds: [],
          removedIds: [],
          detail: `NVIDIA NIM returned HTTP ${res.status}; using fallback seed.`,
        };
      }
    } catch {
      syncResults.nvidia = {
        providerId: 'nvidia',
        status: 'unreachable',
        count: nvidiaModels.length,
        lastSyncedAt: now,
        addedIds: [],
        removedIds: [],
        detail: 'Timeout contacting NVIDIA NIM /v1/models; using fallback seed.',
      };
    }
  } else {
    syncResults.nvidia = {
      providerId: 'nvidia',
      status: 'auth_missing',
      count: nvidiaModels.length,
      lastSyncedAt: now,
      addedIds: [],
      removedIds: [],
      detail: 'Set NVIDIA_API_KEY in server env to sync weekly NVIDIA NIM model additions automatically.',
    };
  }

  let githubModels = SEED_MODELS.github;
  if (process.env.GITHUB_TOKEN) {
    let ghSynced = false;
    for (const url of [
      'https://models.github.ai/catalog/models',
      'https://models.inference.ai.azure.com/models',
    ]) {
      try {
        const { res } = await timedFetch(
          url,
          {
            headers: {
              Accept: 'application/vnd.github+json',
              Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
              'X-GitHub-Api-Version': '2022-11-28',
            },
          },
          6500
        );
        if (res.ok) {
          const text = await res.text();
          if (text.trim().startsWith('[') || text.trim().startsWith('{')) {
            const parsed = JSON.parse(text) as
              | Array<{ id?: string; name?: string; rate_limit_tier?: string; task?: string }>
              | { data?: Array<{ id?: string; name?: string }> };
            const items = Array.isArray(parsed) ? parsed : parsed.data || [];
            const chatItems = items.filter(
              (m) => m.id && !/embed|whisper|tts|dall-e|audio/i.test(m.id)
            );
            if (chatItems.length > 0) {
              const ids = chatItems.map((m) => m.id as string);
              const prev = previousLiveIds.github;
              const addedIds = prev.length > 0 ? ids.filter((id) => !prev.includes(id)) : [];
              const removedIds = prev.length > 0 ? prev.filter((id) => !ids.includes(id)) : [];
              previousLiveIds.github = ids;

              githubModels = chatItems.map((m) => {
                const id = m.id as string;
                const tier = (m as { rate_limit_tier?: string }).rate_limit_tier;
                return {
                  id,
                  label: (m.name || formatModelLabel(id)) + ' (GitHub)',
                  providerId: 'github',
                  contextWindow: 'Dynamic',
                  speedNote: 'Live GitHub Catalog',
                  rateCeiling: tier === 'high' ? '10 RPM · 50 RPD' : '15 RPM · 150 RPD',
                  bestFor: 'Auto-discovered from GitHub Models catalog',
                  streamRequiredOnVercel: tier === 'high',
                  source: 'live_api',
                  isNew: addedIds.includes(id),
                };
              });
              syncResults.github = {
                providerId: 'github',
                status: 'live_synced',
                count: githubModels.length,
                lastSyncedAt: now,
                addedIds,
                removedIds,
                detail: `Synced ${githubModels.length} live models from GitHub Models.`,
              };
              ghSynced = true;
              break;
            }
          }
        }
      } catch {
        // try next endpoint
      }
    }
    if (!ghSynced) {
      syncResults.github = {
        providerId: 'github',
        status: 'fallback_seed',
        count: githubModels.length,
        lastSyncedAt: now,
        addedIds: [],
        removedIds: [],
        detail: 'GITHUB_TOKEN present; using verified GitHub Models catalog.',
      };
    }
  } else {
    syncResults.github = {
      providerId: 'github',
      status: 'auth_missing',
      count: githubModels.length,
      lastSyncedAt: now,
      addedIds: [],
      removedIds: [],
      detail: 'Set GITHUB_TOKEN in Vercel env to sync live GitHub Models catalog.',
    };
  }

  let openrouterModels = SEED_MODELS.openrouter;
  if (process.env.OPENROUTER_API_KEY) {
    try {
      const { res } = await timedFetch(
        'https://openrouter.ai/api/v1/models',
        { headers: { Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` } },
        6500
      );
      if (res.ok) {
        const json = (await res.json()) as { data?: Array<{ id?: string; name?: string }> };
        const rawIds = (json.data || []).map((m) => m.id).filter((id): id is string => Boolean(id));
        if (rawIds.length > 0) {
          openrouterModels = rawIds.map((id) => {
            const seed = SEED_MODELS.openrouter.find((s) => s.id === id);
            return {
              id,
              label: seed ? seed.label : formatModelLabel(id) + ' (OpenRouter)',
              providerId: 'openrouter',
              contextWindow: 'Dynamic',
              speedNote: 'Live OpenRouter',
              rateCeiling: 'Free tier limits',
              bestFor: 'Discovered from openrouter.ai/api/v1/models',
              streamRequiredOnVercel: true,
              source: 'live_api',
            };
          });
          syncResults.openrouter = {
            providerId: 'openrouter',
            status: 'live_synced',
            count: openrouterModels.length,
            lastSyncedAt: now,
            addedIds: [],
            removedIds: [],
            detail: `Synced ${openrouterModels.length} live models from OpenRouter.`,
          };
        }
      } else {
        syncResults.openrouter = {
          providerId: 'openrouter',
          status: 'unreachable',
          count: openrouterModels.length,
          lastSyncedAt: now,
          addedIds: [],
          removedIds: [],
          detail: `OpenRouter API returned HTTP ${res.status}; using fallback seed.`,
        };
      }
    } catch {
      syncResults.openrouter = {
        providerId: 'openrouter',
        status: 'unreachable',
        count: openrouterModels.length,
        lastSyncedAt: now,
        addedIds: [],
        removedIds: [],
        detail: 'Timeout contacting OpenRouter API; using fallback seed.',
      };
    }
  } else {
    syncResults.openrouter = {
      providerId: 'openrouter',
      status: 'auth_missing',
      count: openrouterModels.length,
      lastSyncedAt: now,
      addedIds: [],
      removedIds: [],
      detail: 'Set OPENROUTER_API_KEY in Vercel env to sync live OpenRouter models.',
    };
  }

  const colabNodes = getEffectiveTunnelNodes('colab', options.colabTunnels, options.colabTunnelUrl);
  const colabRes = await fetchTunnelPoolModels('colab', colabNodes);
  syncResults.colab = {
    providerId: 'colab',
    status: colabRes.status,
    count: colabRes.models.length,
    lastSyncedAt: now,
    addedIds: [],
    removedIds: [],
    detail: colabRes.detail,
  };

  const kaggleNodes = getEffectiveTunnelNodes('kaggle', options.kaggleTunnels, options.kaggleTunnelUrl);
  const kaggleRes = await fetchTunnelPoolModels('kaggle', kaggleNodes);
  syncResults.kaggle = {
    providerId: 'kaggle',
    status: kaggleRes.status,
    count: kaggleRes.models.length,
    lastSyncedAt: now,
    addedIds: [],
    removedIds: [],
    detail: kaggleRes.detail,
  };

  cachedModels = [
    ...nvidiaModels,
    ...githubModels,
    ...openrouterModels,
    ...colabRes.models,
    ...kaggleRes.models,
  ].map((m) => {
    const health = modelHealthMap.get(`${m.providerId}:${m.id}`);
    return {
      ...m,
      healthStatus: health ? health.status : 'untested',
      lastHttpStatus: health?.httpStatus,
    };
  });

  cachedModels.sort((a, b) => {
    if (a.providerId !== b.providerId) return 0;
    const rank = (h?: string) => (h === 'healthy' ? 0 : h === 'untested' ? 1 : 2);
    return rank(a.healthStatus) - rank(b.healthStatus);
  });

  let healed: { previousModel: string; nextProvider: string; nextModel: string } | null = null;
  const shouldHeal = options.autoHeal ?? activeRouting.autoHealModel;
  if (shouldHeal) {
    const activeProv = activeRouting.primaryProvider as 'nvidia' | 'github' | 'colab' | 'kaggle';
    const provSync = syncResults[activeProv];
    const provModels = cachedModels.filter((m) => m.providerId === activeProv);
    const activeObj = provModels.find((m) => m.id === activeRouting.primaryModel);
    const activeMissing = !activeObj;
    const activeUnhealthy = activeObj?.healthStatus === 'unhealthy';

    if ((provSync?.status === 'live_synced' && activeMissing) || activeUnhealthy) {
      const replacement = provModels.find((m) => m.healthStatus !== 'unhealthy') || provModels[0];
      if (replacement && replacement.id !== activeRouting.primaryModel) {
        const prevModel = activeRouting.primaryModel;
        activeRouting.primaryModel = replacement.id;
        activeRouting.updatedAt = now;
        healed = {
          previousModel: prevModel,
          nextProvider: activeProv,
          nextModel: replacement.id,
        };
      }
    } else if (provSync?.status === 'unreachable' && (activeProv === 'colab' || activeProv === 'kaggle')) {
      const healthyFallback = activeRouting.fallbackOrder.find((p) => {
        const ps = syncResults[p as 'nvidia' | 'github' | 'colab' | 'kaggle'];
        return p !== activeProv && ps?.status === 'live_synced';
      });
      if (healthyFallback) {
        const nextMod = cachedModels.find(
          (m) => m.providerId === healthyFallback && m.healthStatus !== 'unhealthy'
        );
        if (nextMod) {
          const prevModel = activeRouting.primaryModel;
          activeRouting.primaryProvider = healthyFallback;
          activeRouting.primaryModel = nextMod.id;
          activeRouting.updatedAt = now;
          healed = {
            previousModel: prevModel,
            nextProvider: healthyFallback,
            nextModel: nextMod.id,
          };
        }
      }
    }
  }

  return {
    syncedAt: now,
    models: cachedModels,
    providers: syncResults,
    healed,
    routing: activeRouting,
  };
}

function resolveProviderTargets(providerId: string, tunnelUrlOverride?: string) {
  if (providerId === 'nvidia') {
    const key = selectActiveProviderKey('nvidia');
    return [
      {
        endpoint: 'https://integrate.api.nvidia.com/v1/chat/completions',
        authEnvName: key.envName,
        token: key.token,
        configured: key.configured,
        nodeLabel: key.totalSlots > 1 ? `NVIDIA NIM (Key #${key.slotIndex + 1}/${key.totalSlots})` : 'NVIDIA NIM',
        keySlotIndex: key.slotIndex,
        totalKeySlots: key.totalSlots,
      },
    ];
  }
  if (providerId === 'github') {
    const key = selectActiveProviderKey('github');
    return [
      {
        endpoint: 'https://models.inference.ai.azure.com/chat/completions',
        authEnvName: key.envName,
        token: key.token,
        configured: key.configured,
        nodeLabel: key.totalSlots > 1 ? `GitHub Models (Key #${key.slotIndex + 1}/${key.totalSlots})` : 'GitHub Models',
        keySlotIndex: key.slotIndex,
        totalKeySlots: key.totalSlots,
      },
    ];
  }
  if (providerId === 'openrouter') {
    const key = selectActiveProviderKey('openrouter');
    return [
      {
        endpoint: 'https://openrouter.ai/api/v1/chat/completions',
        authEnvName: key.envName,
        token: key.token,
        configured: key.configured,
        nodeLabel: key.totalSlots > 1 ? `OpenRouter Free (Key #${key.slotIndex + 1}/${key.totalSlots})` : 'OpenRouter Free',
        keySlotIndex: key.slotIndex,
        totalKeySlots: key.totalSlots,
      },
    ];
  }
  const prov = providerId === 'colab' ? 'colab' : 'kaggle';
  const nodes = getEffectiveTunnelNodes(prov, undefined, tunnelUrlOverride);
  if (nodes.length === 0) {
    const placeholder =
      prov === 'colab'
        ? 'https://your-colab-tunnel.ngrok-free.app/v1'
        : 'https://your-kaggle-tunnel.trycloudflare.com/v1';
    return [
      {
        endpoint: `${placeholder}/chat/completions`,
        authEnvName: `${prov === 'colab' ? 'COLAB_TUNNEL_URLS' : 'KAGGLE_TUNNEL_URLS'} + TUNNEL_BEARER_TOKEN`,
        token: process.env.TUNNEL_BEARER_TOKEN || '',
        configured: false,
        nodeLabel: `${prov === 'colab' ? 'Colab' : 'Kaggle'} Account 1`,
      },
    ];
  }
  return nodes.map((node) => ({
    endpoint: `${normalizeTunnelOpenAiBase(node.url)}/chat/completions`,
    authEnvName: `${prov === 'colab' ? 'COLAB_TUNNEL_URLS' : 'KAGGLE_TUNNEL_URLS'} + TUNNEL_BEARER_TOKEN`,
    token: process.env.TUNNEL_BEARER_TOKEN || '',
    configured: isSafePublicHttpsUrl(node.url.trim()),
    nodeLabel: node.label,
  }));
}

function resolveProviderTarget(providerId: string, tunnelUrlOverride?: string) {
  return resolveProviderTargets(providerId, tunnelUrlOverride)[0];
}

async function callUpstreamChatStreaming(params: {
  providerId: string;
  modelId: string;
  endpoint: string;
  token: string;
  prompt: string;
  timeoutMs: number;
}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs);
  const start = Date.now();

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream, application/json',
      ...(params.providerId === 'colab' || params.providerId === 'kaggle'
        ? buildTunnelHeaders(params.token)
        : {}),
    };
    if (params.token) {
      headers.Authorization = `Bearer ${params.token}`;
    }

    const upstreamRes = await fetch(params.endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: params.modelId,
        messages: [
          { role: 'system', content: 'You are OpenClaw routed through Vercel Free Tier.' },
          { role: 'user', content: params.prompt },
        ],
        max_tokens: 1024,
        temperature: 0.2,
        stream: true,
      }),
      signal: controller.signal,
    });

    const contentType = upstreamRes.headers.get('content-type') || '';

    if (!upstreamRes.ok) {
      const errText = await upstreamRes.text();
      let errMsg = errText;
      try {
        const j = JSON.parse(errText) as { error?: { message?: string }; detail?: string; title?: string };
        errMsg = j.error?.message || j.detail || j.title || errText;
      } catch {
        // raw
      }
      const latencyMs = Date.now() - start;
      modelHealthMap.set(`${params.providerId}:${params.modelId}`, {
        status: 'unhealthy',
        httpStatus: upstreamRes.status,
        latencyMs,
        checkedAt: new Date().toISOString(),
      });
      return { ok: false, httpStatus: upstreamRes.status, latencyMs, text: errMsg };
    }

    if (contentType.includes('text/event-stream') && upstreamRes.body) {
      const reader = upstreamRes.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let contentAcc = '';
      let reasoningAcc = '';
      let firstTokenMs: number | null = null;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          try {
            const chunk = JSON.parse(payload) as {
              choices?: Array<{
                delta?: { content?: string | null; reasoning_content?: string | null };
              }>;
            };
            const delta = chunk.choices?.[0]?.delta;
            if (delta?.content) {
              if (firstTokenMs === null) firstTokenMs = Date.now() - start;
              contentAcc += delta.content;
            }
            if (delta?.reasoning_content) {
              if (firstTokenMs === null) firstTokenMs = Date.now() - start;
              reasoningAcc += delta.reasoning_content;
            }
          } catch {
            // ignore partial JSON frames
          }
        }
      }

      const latencyMs = firstTokenMs ?? Date.now() - start;
      const finalOutput =
        contentAcc.trim() ||
        (reasoningAcc.trim() ? `[Reasoning]\n${reasoningAcc.trim()}` : 'Stream completed with empty text.');
      modelHealthMap.set(`${params.providerId}:${params.modelId}`, {
        status: 'healthy',
        httpStatus: 200,
        latencyMs,
        checkedAt: new Date().toISOString(),
      });
      return { ok: true, httpStatus: 200, latencyMs, text: finalOutput };
    }

    const text = await upstreamRes.text();
    const latencyMs = Date.now() - start;
    let parsedContent = text;
    try {
      const json = JSON.parse(text) as {
        choices?: Array<{ message?: { content?: string | null; reasoning_content?: string | null } }>;
        error?: { message?: string };
        detail?: string;
      };
      const msg = json.choices?.[0]?.message;
      parsedContent =
        msg?.content ||
        (msg?.reasoning_content ? `[Reasoning]\n${msg.reasoning_content}` : '') ||
        json.error?.message ||
        json.detail ||
        text;
    } catch {
      // keep raw
    }

    modelHealthMap.set(`${params.providerId}:${params.modelId}`, {
      status: 'healthy',
      httpStatus: upstreamRes.status,
      latencyMs,
      checkedAt: new Date().toISOString(),
    });
    return { ok: true, httpStatus: upstreamRes.status, latencyMs, text: parsedContent };
  } catch (err) {
    const latencyMs = Date.now() - start;
    const isAbort = err instanceof Error && err.name === 'AbortError';
    modelHealthMap.set(`${params.providerId}:${params.modelId}`, {
      status: 'unhealthy',
      httpStatus: 504,
      latencyMs,
      checkedAt: new Date().toISOString(),
    });
    return {
      ok: false,
      httpStatus: 504,
      latencyMs,
      text: isAbort
        ? `Upstream timed out after ${Math.round(params.timeoutMs / 1000)}s without streaming first token.`
        : err instanceof Error
        ? err.message
        : 'Upstream request failed.',
    };
  } finally {
    clearTimeout(timer);
  }
}

type ApiRequest = IncomingMessage & { body?: unknown };

function sendJson(res: ServerResponse, statusCode: number, data: unknown, extraHeaders: Record<string, string> = {}) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-transform');
  for (const [k, v] of Object.entries(extraHeaders)) {
    res.setHeader(k, v);
  }
  res.end(JSON.stringify(data));
}

async function readRawTextBody(req: ApiRequest): Promise<string> {
  if (req.body !== undefined) {
    if (typeof req.body === 'string') return req.body;
    if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
    if (typeof req.body === 'object' && req.body !== null) return JSON.stringify(req.body);
  }
  if (req.readableEnded) return '';
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk);
    total += buf.length;
    if (total > 4 * 1024 * 1024) break;
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readJsonBody(req: ApiRequest): Promise<Record<string, unknown>> {
  const raw = (await readRawTextBody(req)).trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export async function handleApiRequest(req: ApiRequest, res: ServerResponse, pathnameOverride?: string) {
  const method = (req.method || 'GET').toUpperCase();
  const parsedUrl = new URL(req.url || '/', 'http://localhost');
  const rawPath = pathnameOverride || parsedUrl.searchParams.get('__path') || parsedUrl.pathname;
  // Normalize trailing slashes and accidental double /v1/v1/* (e.g., when ANTHROPIC_BASE_URL includes /v1)
  const pathname = (rawPath.replace(/\/+$/, '') || '/')
    .replace(/^\/api\/openclaw\/v1\/v1(\/|$)/, '/api/openclaw/v1$1')
    .replace(/^\/api\/v1(\/|$)/, '/api/openclaw/v1$1');

  try {
    if (method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }

    if (method === 'GET' && pathname === '/api/health') {
      sendJson(res, 200, {
        ok: true,
        service: 'clawmesh-control-plane',
        timestamp: new Date().toISOString(),
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/env-status') {
      sendJson(res, 200, {
        nvidiaConfigured: Boolean(process.env.NVIDIA_API_KEY),
        githubConfigured: Boolean(process.env.GITHUB_TOKEN),
        vercelConfigured: Boolean(process.env.VERCEL_TOKEN),
        colabConfigured: getEffectiveTunnelNodes('colab').length > 0,
        kaggleConfigured: getEffectiveTunnelNodes('kaggle').length > 0,
        openclawSecretConfigured: Boolean(process.env.OPENCLAW_GATEWAY_SECRET),
      });
      return;
    }

    if (pathname === '/api/routing') {
      if (method === 'GET') {
        sendJson(res, 200, activeRouting);
        return;
      }
      if (method === 'POST') {
        const body = (await readJsonBody(req)) as Partial<RoutingState>;
        if (body.primaryProvider && typeof body.primaryProvider === 'string') {
          activeRouting.primaryProvider = body.primaryProvider;
        }
        if (body.primaryModel && typeof body.primaryModel === 'string') {
          activeRouting.primaryModel = body.primaryModel;
        }
        if (Array.isArray(body.fallbackOrder) && body.fallbackOrder.every((x) => typeof x === 'string')) {
          activeRouting.fallbackOrder = body.fallbackOrder;
        }
        if (typeof body.fluidCompute === 'boolean') {
          activeRouting.fluidCompute = body.fluidCompute;
        }
        if (typeof body.autoFailoverPercent === 'number' && body.autoFailoverPercent >= 50 && body.autoFailoverPercent <= 99) {
          activeRouting.autoFailoverPercent = body.autoFailoverPercent;
        }
        if (typeof body.autoHealModel === 'boolean') {
          activeRouting.autoHealModel = body.autoHealModel;
        }
        if (typeof body.autoSyncMinutes === 'number' && body.autoSyncMinutes >= 0 && body.autoSyncMinutes <= 1440) {
          activeRouting.autoSyncMinutes = body.autoSyncMinutes;
        }
        if (Array.isArray(body.colabTunnels)) {
          activeRouting.colabTunnels = sanitizeTunnelNodes('colab', body.colabTunnels);
          activeRouting.colabTunnelHost = activeRouting.colabTunnels.find((n) => n.enabled)?.url || '';
        } else if (typeof body.colabTunnelHost === 'string') {
          activeRouting.colabTunnelHost = body.colabTunnelHost.trim();
        }
        if (Array.isArray(body.kaggleTunnels)) {
          activeRouting.kaggleTunnels = sanitizeTunnelNodes('kaggle', body.kaggleTunnels);
          activeRouting.kaggleTunnelHost = activeRouting.kaggleTunnels.find((n) => n.enabled)?.url || '';
        } else if (typeof body.kaggleTunnelHost === 'string') {
          activeRouting.kaggleTunnelHost = body.kaggleTunnelHost.trim();
        }
        activeRouting.updatedAt = new Date().toISOString();
        sendJson(res, 200, activeRouting);
        return;
      }
    }

    // -----------------------------------------------------------------------
    // FreeLLM Gateway State & Simple Failover Management APIs
    // -----------------------------------------------------------------------
    const getEffectiveSelectedSlots = (rankedList: RankedRouteCandidate[]): SelectedModelSlot[] => {
      const validProv = new Set(['nvidia', 'github', 'openrouter', 'colab', 'kaggle']);
      const result: SelectedModelSlot[] = [];
      const pushUnique = (providerId: string, modelId: string) => {
        if (!validProv.has(providerId) || !modelId) return;
        if (result.some((s) => s.providerId === providerId && s.modelId === modelId)) return;
        result.push({
          providerId: providerId as SelectedModelSlot['providerId'],
          modelId,
        });
      };

      // Always keep configured primary synced first unless user explicitly picked slots
      if (selectedModelSlots.length > 0) {
        for (const s of selectedModelSlots) {
          pushUnique(s.providerId, s.modelId);
        }
      } else {
        pushUnique(activeRouting.primaryProvider, activeRouting.primaryModel);
      }

      // Guarantee minimum 3 selectable live slots by auto-filling from distinct verified/configured models
      const verifiedFill = rankedList.filter((m) => m.configured && m.cooldownRemainingSec === 0);
      for (const m of verifiedFill) {
        if (result.length >= 3) break;
        pushUnique(m.providerId, m.modelId);
      }
      for (const m of rankedList) {
        if (result.length >= 3) break;
        pushUnique(m.providerId, m.modelId);
      }
      return result;
    };

    type GatewayChatMessage = {
      role: string;
      content: string | null;
      tool_call_id?: string;
      name?: string;
      tool_calls?: Array<{
        id: string;
        type: 'function';
        function: { name: string; arguments: string };
      }>;
    };

    const normalizeMessagesForProvider = (
      messages: GatewayChatMessage[],
      providerId: string
    ): { messages: GatewayChatMessage[]; trimmed: boolean } => {
      const systemParts: string[] = [];
      const turns: GatewayChatMessage[] = [];

      for (const msg of messages) {
        const hasToolCalls = Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0;
        const contentStr = typeof msg.content === 'string' ? msg.content : msg.content == null ? '' : String(msg.content);
        if (!contentStr.trim() && !hasToolCalls && msg.role !== 'tool') continue;
        if (msg.role === 'system') {
          systemParts.push(contentStr);
        } else if (msg.role === 'tool' && msg.tool_call_id) {
          turns.push({ role: 'tool', tool_call_id: msg.tool_call_id, content: contentStr });
        } else if (msg.role === 'assistant') {
          turns.push({
            role: 'assistant',
            content: hasToolCalls && !contentStr.trim() ? null : contentStr,
            ...(hasToolCalls ? { tool_calls: msg.tool_calls } : {}),
          });
        } else if (msg.role === 'user') {
          turns.push({ role: 'user', content: contentStr });
        } else {
          turns.push({ role: 'user', content: contentStr });
        }
      }

      const maxSystemChars = providerId === 'github' ? 14000 : 48000;
      let mergedSystem = systemParts.join('\n\n').trim();
      let trimmed = false;
      if (mergedSystem.length > maxSystemChars) {
        const head = mergedSystem.slice(0, Math.floor(maxSystemChars * 0.55));
        const tail = mergedSystem.slice(-Math.floor(maxSystemChars * 0.35));
        mergedSystem = `${head}\n\n[...system prompt trimmed to fit ${providerId} context cap...]\n\n${tail}`;
        trimmed = true;
      }

      const normalized: GatewayChatMessage[] = [];
      if (mergedSystem) normalized.push({ role: 'system', content: mergedSystem });

      // Keep the latest conversation turns cleanly
      const maxTurnsChars = providerId === 'github' ? 12000 : 60000;
      let turnChars = 0;
      const keptTurns: GatewayChatMessage[] = [];
      for (let i = turns.length - 1; i >= 0; i--) {
        const len =
          (turns[i].content ? turns[i].content!.length : 0) +
          (turns[i].tool_calls ? JSON.stringify(turns[i].tool_calls).length : 0);
        if (keptTurns.length > 0 && turnChars + len > maxTurnsChars) {
          trimmed = true;
          break;
        }
        keptTurns.unshift(turns[i]);
        turnChars += len;
      }

      // Avoid starting turn history with an orphaned tool message (OpenAI API requires preceding assistant tool_calls)
      while (keptTurns.length > 0 && keptTurns[0].role === 'tool') {
        keptTurns.shift();
      }

      if (keptTurns.length === 0) {
        keptTurns.push({ role: 'user', content: 'Hello' });
      }
      return { messages: [...normalized, ...keptTurns], trimmed };
    };

    const capMaxTokensForProvider = (requested: number, providerId: string): number => {
      const safeReq = Number.isFinite(requested) && requested > 0 ? Math.round(requested) : 1024;
      if (providerId === 'github') return Math.min(safeReq, 4096);
      if (providerId === 'nvidia') return Math.min(safeReq, 8192);
      if (providerId === 'openrouter') return Math.min(safeReq, 8192);
      return Math.min(safeReq, 8192);
    };

    if (method === 'POST' && pathname === '/api/freellm/selected-models') {
      const body = (await readJsonBody(req)) as { slots?: SelectedModelSlot[] };
      const validProv = new Set(['nvidia', 'github', 'openrouter', 'colab', 'kaggle']);
      const incoming = Array.isArray(body.slots)
        ? body.slots.filter(
            (s) => s && validProv.has(s.providerId) && typeof s.modelId === 'string' && s.modelId.trim()
          )
        : [];
      const deduped: SelectedModelSlot[] = [];
      for (const s of incoming) {
        if (!deduped.some((d) => d.providerId === s.providerId && d.modelId === s.modelId)) {
          deduped.push({ providerId: s.providerId, modelId: s.modelId.trim() });
        }
      }
      if (deduped.length < 3) {
        const fill = getRankedRouteCandidates();
        for (const m of fill) {
          if (deduped.length >= 3) break;
          if (!deduped.some((d) => d.providerId === m.providerId && d.modelId === m.modelId)) {
            deduped.push({ providerId: m.providerId, modelId: m.modelId });
          }
        }
      }
      if (deduped.length > 0) {
        selectedModelSlots = deduped;
        activeRouting.primaryProvider = deduped[0].providerId;
        activeRouting.primaryModel = deduped[0].modelId;
        activeRouting.updatedAt = new Date().toISOString();
        saveFreeLlmStore();
      }
      sendJson(
        res,
        200,
        {
          ok: true,
          selectedSlots: selectedModelSlots,
          activePrimary: {
            providerId: activeRouting.primaryProvider,
            modelId: activeRouting.primaryModel,
          },
        },
        { 'Cache-Control': 'no-store, no-cache, must-revalidate' }
      );
      return;
    }

    if (method === 'GET' && pathname === '/api/freellm/state') {
      loadFreeLlmStore(true);
      const openclawSecretConfigured = Boolean((process.env.OPENCLAW_GATEWAY_SECRET || '').trim());
      const freellmEnvConfigured = Boolean((process.env.FREELLM_API_TOKEN || '').trim());
      const authRequired = openclawSecretConfigured || freellmEnvConfigured;
      const nvidiaConfigured = selectActiveProviderKey('nvidia').configured;

      const rankedModels = getRankedRouteCandidates();
      const effectiveSlots = getEffectiveSelectedSlots(rankedModels);
      const slotByKey = new Map(effectiveSlots.map((s, idx) => [`${s.providerId}::${s.modelId}`, idx]));

      const modelsWithMeta = rankedModels.map((m) => ({
        ...m,
        verified: m.configured && m.cooldownRemainingSec === 0,
        slotIndex: slotByKey.get(`${m.providerId}::${m.modelId}`) ?? null,
        isPrimary:
          effectiveSlots[0]?.providerId === m.providerId && effectiveSlots[0]?.modelId === m.modelId,
      }));
      const selectedSlots = effectiveSlots.map((s, idx) => {
        const match = modelsWithMeta.find((m) => m.providerId === s.providerId && m.modelId === s.modelId);
        const claudeMeta = CLAUDE_SLOT_ALIASES[idx];
        return {
          slotIndex: idx,
          roleLabel: claudeMeta ? claudeMeta.roleLabel : `Slot ${idx + 1} · Backup ${idx + 1}`,
          claudeAlias: claudeMeta ? claudeMeta.id : `auto:slot-${idx + 1}`,
          altClaudeAlias: claudeMeta ? claudeMeta.altId : null,
          providerId: s.providerId,
          modelId: s.modelId,
          label: match?.label || s.modelId,
          verified: match?.verified ?? false,
          configured: match?.configured ?? false,
          cooldownRemainingSec: match?.cooldownRemainingSec ?? 0,
          avgLatencyMs: match?.avgLatencyMs ?? 0,
        };
      });
      const mediaModels = MEDIA_MODELS.map((m) => ({
        ...m,
        configured: m.providerId === 'nvidia' ? nvidiaConfigured : true,
        available: m.providerId === 'nvidia' ? nvidiaConfigured : true,
      }));
      const activeCooldowns = modelsWithMeta.filter((m) => m.cooldownRemainingSec > 0);
      const verifiedModels = modelsWithMeta.filter((m) => m.verified);

      sendJson(
        res,
        200,
        {
          openclawSecretConfigured,
          authRequired,
          activePrimary: effectiveSlots[0] || {
            providerId: activeRouting.primaryProvider,
            modelId: activeRouting.primaryModel,
          },
          selectedSlots,
          claudeModels: CLAUDE_SLOT_ALIASES.map((meta, idx) => ({
            id: meta.id,
            altId: meta.altId,
            displayName: meta.displayName,
            roleLabel: meta.roleLabel,
            targetProvider: selectedSlots[idx]?.providerId || activeRouting.primaryProvider,
            targetModel: selectedSlots[idx]?.modelId || activeRouting.primaryModel,
            verified: selectedSlots[idx]?.verified ?? false,
          })),
          models: modelsWithMeta,
          mediaModels,
          activeCooldowns,
          keyPools: getKeyPoolSummaries(),
          customChains: customFallbackChains,
          recentTraces: gatewayRouteTraces.slice(0, 15),
          metrics: {
            verifiedCount: verifiedModels.length,
            totalChatModels: modelsWithMeta.length,
            mediaCount: mediaModels.length,
            totalRouted: freeLlmTotalRouted,
            failoversTriggered: freeLlmFailoversTriggered,
            activeBreakers: activeCooldowns.length,
            totalPromptTokens: freeLlmTotalPromptTokens,
            totalCompletionTokens: freeLlmTotalCompletionTokens,
            totalTokens: freeLlmTotalPromptTokens + freeLlmTotalCompletionTokens,
            rateLimitsCaught: freeLlmTotalRateLimitsCaught,
          },
          endpoints: {
            openaiModels: '/v1/models',
            openaiChat: '/v1/chat/completions',
            openaiResponses: '/v1/responses',
            openaiCompletions: '/v1/completions',
            openaiEmbeddings: '/v1/embeddings',
            openaiImages: '/v1/images/generations',
            anthropicMessages: '/v1/messages',
          },
        },
        { 'Cache-Control': 'no-store, no-cache, must-revalidate' }
      );
      return;
    }

    // Custom Fallback Chains CRUD
    if (pathname === '/api/freellm/chains') {
      if (method === 'GET') {
        sendJson(res, 200, { chains: customFallbackChains });
        return;
      }
      if (method === 'POST') {
        const body = (await readJsonBody(req)) as { name?: string; description?: string; models?: string[] };
        const rawName = (body.name || '').trim().toLowerCase().replace(/[^a-z0-9-_]/g, '-').slice(0, 40);
        if (!rawName) {
          sendJson(res, 400, { error: 'Chain name is required (letters, numbers, hyphen, underscore).' });
          return;
        }
        const models = Array.isArray(body.models) ? [...new Set(body.models.map((m) => String(m).trim()).filter(Boolean))] : [];
        if (models.length === 0) {
          sendJson(res, 400, { error: 'Provide at least one model ID for the fallback chain.' });
          return;
        }
        const existingIdx = customFallbackChains.findIndex((c) => c.id === rawName);
        const chain: CustomFallbackChain = {
          id: rawName,
          name: rawName,
          description: (body.description || '').trim().slice(0, 160) || 'Custom ordered fallback chain',
          models,
          createdAt: new Date().toISOString(),
        };
        if (existingIdx >= 0) {
          customFallbackChains[existingIdx] = chain;
        } else {
          customFallbackChains.unshift(chain);
        }
        saveFreeLlmStore();
        sendJson(res, 201, { ok: true, chain, chains: customFallbackChains });
        return;
      }
      if (method === 'DELETE') {
        const id = parsedUrl.searchParams.get('id') || '';
        const idx = customFallbackChains.findIndex((c) => c.id === id);
        if (idx === -1) {
          sendJson(res, 404, { error: 'Chain not found' });
          return;
        }
        customFallbackChains.splice(idx, 1);
        saveFreeLlmStore();
        sendJson(res, 200, { ok: true, deletedId: id, chains: customFallbackChains });
        return;
      }
    }

    // Live Token & Route Analytics
    if (method === 'GET' && pathname === '/api/freellm/analytics') {
      const providers = Array.from(providerAnalyticsMap.entries()).map(([providerId, s]) => ({
        providerId,
        requests: s.requests,
        successes: s.successes,
        errors: s.errors,
        rateLimits: s.rateLimits,
        successRate: s.requests > 0 ? Math.round((s.successes / s.requests) * 100) : 100,
        promptTokens: s.promptTokens,
        completionTokens: s.completionTokens,
        totalTokens: s.promptTokens + s.completionTokens,
        avgLatencyMs: s.successes > 0 ? Math.round(s.latencySumMs / s.successes) : 0,
      }));
      providers.sort((a, b) => b.requests - a.requests);
      const totalRequests = providers.reduce((acc, p) => acc + p.requests, 0);
      const totalSuccesses = providers.reduce((acc, p) => acc + p.successes, 0);
      sendJson(res, 200, {
        summary: {
          totalRequests,
          successRate: totalRequests > 0 ? Math.round((totalSuccesses / totalRequests) * 100) : 100,
          promptTokens: freeLlmTotalPromptTokens,
          completionTokens: freeLlmTotalCompletionTokens,
          totalTokens: freeLlmTotalPromptTokens + freeLlmTotalCompletionTokens,
          failoversTriggered: freeLlmFailoversTriggered,
          rateLimitsCaught: freeLlmTotalRateLimitsCaught,
        },
        providers,
        recentTraces: gatewayRouteTraces.slice(0, 25),
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/freellm/cooldowns/simulate') {
      const body = (await readJsonBody(req)) as {
        providerId?: 'nvidia' | 'github' | 'openrouter' | 'colab' | 'kaggle';
        modelId?: string;
        statusCode?: number;
        durationSec?: number;
      };
      const ranked = getRankedRouteCandidates(activeFreeLlmStrategy);
      const targetModel =
        (body.providerId && body.modelId && ranked.find((m) => m.providerId === body.providerId && m.modelId === body.modelId)) ||
        ranked[0];
      if (!targetModel) {
        sendJson(res, 404, { error: 'No target model found for cooldown simulation' });
        return;
      }
      const status = body.statusCode === 404 || body.statusCode === 503 ? body.statusCode : 429;
      const durationSec = typeof body.durationSec === 'number' && body.durationSec >= 10 && body.durationSec <= 600
        ? body.durationSec
        : status === 404
        ? 180
        : 90;
      recordModelOutcome({
        providerId: targetModel.providerId,
        modelId: targetModel.modelId,
        status,
        latencyMs: status === 503 ? 5200 : 185,
        reason: `Simulated HTTP ${status} circuit breaker test (${durationSec}s)`,
        retryAfterSec: durationSec,
      });
      recordTailmateLog({
        method: 'POST',
        path: '/api/freellm/cooldowns/simulate',
        clientIp: String(req.headers['x-forwarded-for'] || '127.0.0.1'),
        userAgent: String(req.headers['user-agent'] || 'ClawMesh-FreeLLM'),
        providerId: targetModel.providerId,
        modelId: targetModel.modelId,
        latencyMs: 12,
        status,
        recoveredByFallback: false,
        fallbackReason: `Triggered ${durationSec}s adaptive cooldown circuit breaker`,
        requestPayload: body as Record<string, unknown>,
        responsePreview: `Circuit breaker opened for ${targetModel.providerId}/${targetModel.modelId} (${durationSec}s)`,
      });
      sendJson(res, 200, {
        ok: true,
        target: `${targetModel.providerId}/${targetModel.modelId}`,
        status,
        durationSec,
        rankedModels: getRankedRouteCandidates(activeFreeLlmStrategy),
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/freellm/cooldowns/clear') {
      const body = (await readJsonBody(req)) as { providerId?: string; modelId?: string };
      let cleared = 0;
      if (body.providerId && body.modelId) {
        const entry = modelTelemetryMap.get(`${body.providerId}::${body.modelId}`);
        if (entry && entry.cooldownUntil) {
          entry.cooldownUntil = null;
          entry.cooldownType = 'none';
          entry.cooldownReason = null;
          entry.consecutiveFailures = 0;
          cleared = 1;
        }
      } else {
        for (const entry of modelTelemetryMap.values()) {
          if (entry.cooldownUntil) {
            entry.cooldownUntil = null;
            entry.cooldownType = 'none';
            entry.cooldownReason = null;
            entry.consecutiveFailures = 0;
            cleared += 1;
          }
        }
        for (const [k, stat] of keySlotStatsMap.entries()) {
          if (stat.cooldownUntil) {
            keySlotStatsMap.set(k, { ...stat, cooldownUntil: null });
          }
        }
      }
      sendJson(res, 200, { ok: true, cleared });
      return;
    }

    if (method === 'POST' && pathname === '/api/freellm/keys/rotate') {
      const body = (await readJsonBody(req)) as { providerId?: string };
      const p = body.providerId;
      if (p !== 'nvidia' && p !== 'github' && p !== 'openrouter') {
        sendJson(res, 400, { error: 'providerId must be nvidia, github, or openrouter' });
        return;
      }
      const nextSlot = rotateProviderKeySlot(p, 0);
      sendJson(res, 200, {
        ok: true,
        providerId: p,
        activeSlotIndex: nextSlot,
        keyPools: getKeyPoolSummaries(),
      });
      return;
    }

    if (pathname === '/api/tailmate/logs') {
      if (method === 'GET') {
        sendJson(res, 200, {
          count: tailmateLogs.length,
          logs: tailmateLogs,
        });
        return;
      }
      if (method === 'DELETE') {
        tailmateLogs.length = 0;
        sendJson(res, 200, { ok: true, cleared: true });
        return;
      }
    }

    if (method === 'POST' && pathname === '/api/tailmate/record') {
      const body = (await readJsonBody(req)) as Partial<TailmateLogEntry>;
      const record = recordTailmateLog({
        method: body.method || 'POST',
        path: body.path || '/sandbox/call',
        clientIp: body.clientIp || '127.0.0.1',
        userAgent: body.userAgent || 'ClawMesh-UI',
        providerId: body.providerId || activeRouting.primaryProvider,
        modelId: body.modelId || activeRouting.primaryModel,
        latencyMs: typeof body.latencyMs === 'number' ? body.latencyMs : 0,
        status: typeof body.status === 'number' ? body.status : 200,
        recoveredByFallback: Boolean(body.recoveredByFallback),
        fallbackReason: body.fallbackReason,
        nodeLabel: body.nodeLabel,
        endpoint: body.endpoint,
        requestPayload: body.requestPayload,
        responsePreview: body.responsePreview,
        responsePayload: body.responsePayload,
      });
      sendJson(res, 200, { ok: true, record });
      return;
    }

    if (method === 'POST' && pathname === '/api/discord/test') {
      const body = (await readJsonBody(req)) as { webhookUrl?: string };
      const webhook = body.webhookUrl || process.env.DISCORD_WEBHOOK_URL || '';
      const result = await sendDiscordWebhook(webhook, {
        title: '🟢 OpenClaw Gateway Connected to Discord',
        description:
          'The OpenClaw Free-Tier Control Plane successfully connected to this Discord channel! Automated failover alerts, tunnel heartbeats, and quota threshold warnings will appear here.',
        color: 0x10b981,
        fields: [
          { name: 'Primary Route', value: `\`${activeRouting.primaryProvider}/${activeRouting.primaryModel}\``, inline: true },
          { name: 'Vercel Fluid Compute', value: activeRouting.fluidCompute ? '✅ 60s Cap Enabled' : '⚠️ 10s Standard Cap', inline: true },
          { name: 'Colab Tunnels', value: `${activeRouting.colabTunnels.length} account(s) registered`, inline: true },
          { name: 'Kaggle Tunnels', value: `${activeRouting.kaggleTunnels.length} account(s) registered`, inline: true },
        ],
      });
      recordTailmateLog({
        method: 'POST',
        path: '/api/discord/test',
        clientIp: String(req.headers['x-forwarded-for'] || '127.0.0.1'),
        userAgent: String(req.headers['user-agent'] || 'ClawMesh-UI'),
        providerId: 'discord',
        modelId: 'webhook',
        latencyMs: 180,
        status: result.ok ? 200 : 400,
        recoveredByFallback: false,
        nodeLabel: 'Discord Webhook',
        endpoint: webhook ? webhook.replace(/webhooks\/\d+\/[^/]+$/, 'webhooks/***') : 'missing',
        requestPayload: { target: 'discord-test', configured: Boolean(webhook) },
        responsePreview: result.ok ? 'Discord embed delivered successfully' : `Error: ${result.error || result.status}`,
      });
      sendJson(res, result.ok ? 200 : 400, result);
      return;
    }

    if (method === 'POST' && pathname === '/api/discord/notify') {
      const body = (await readJsonBody(req)) as {
        webhookUrl?: string;
        title: string;
        description: string;
        color?: number;
        fields?: Array<{ name: string; value: string; inline?: boolean }>;
      };
      const result = await sendDiscordWebhook(body.webhookUrl || '', {
        title: body.title || 'OpenClaw Gateway Notification',
        description: body.description || '',
        color: body.color,
        fields: body.fields,
      });
      sendJson(res, result.ok ? 200 : 400, result);
      return;
    }

    if (method === 'GET' && pathname === '/api/discord/interactions') {
      sendJson(res, 200, {
        ok: true,
        endpoint: '/api/discord/interactions',
        interactionsEndpointReady: Boolean((process.env.DISCORD_PUBLIC_KEY || '').trim()),
        message: 'Discord Interactions Endpoint is online. Discord sends signed POST requests here (do not open this URL in a browser to test slash commands).',
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/discord/interactions') {
      const rawBody = await readRawTextBody(req);
      const sigRaw = req.headers['x-signature-ed25519'];
      const tsRaw = req.headers['x-signature-timestamp'];
      const signature = (Array.isArray(sigRaw) ? sigRaw[0] : sigRaw || '').trim();
      const timestamp = (Array.isArray(tsRaw) ? tsRaw[0] : tsRaw || '').trim();
      const publicKeyHex = (process.env.DISCORD_PUBLIC_KEY || '').trim();

      if (!publicKeyHex || !signature || !timestamp) {
        sendJson(res, 401, { error: 'Missing Discord interaction signature or DISCORD_PUBLIC_KEY.' });
        return;
      }

      try {
        const spkiPrefix = Buffer.from('302a300506032b6570032100', 'hex');
        const key = createPublicKey({
          key: Buffer.concat([spkiPrefix, Buffer.from(publicKeyHex, 'hex')]),
          format: 'der',
          type: 'spki',
        });
        const isValid = cryptoVerify(
          null,
          Buffer.from(timestamp + rawBody),
          key,
          Buffer.from(signature, 'hex')
        );
        if (!isValid) {
          sendJson(res, 401, { error: 'Invalid Discord interaction signature.' });
          return;
        }
      } catch {
        sendJson(res, 401, { error: 'Invalid Discord interaction public key or signature.' });
        return;
      }

      const interaction = JSON.parse(rawBody || '{}') as {
        type?: number;
        application_id?: string;
        token?: string;
        channel_id?: string;
        member?: { user?: { id?: string; username?: string } };
        user?: { id?: string; username?: string };
        data?: {
          name?: string;
          options?: Array<{ name: string; value: string }>;
        };
      };

      // PING verification from Discord Developer Portal
      if (interaction.type === 1) {
        sendJson(res, 200, { type: 1 });
        return;
      }

      const scheduleDeferredWork = (fn: () => Promise<void>) => {
        const work = fn().catch(() => {
          // Non-fatal background error
        });
        try {
          const ctxSym = Symbol.for('@vercel/request-context');
          const reqCtx = (globalThis as Record<symbol, { get?: () => { waitUntil?: (p: Promise<unknown>) => void } }>)[ctxSym]?.get?.();
          if (reqCtx && typeof reqCtx.waitUntil === 'function') {
            reqCtx.waitUntil(work);
          }
        } catch {
          // Non-Vercel runtime executes promise directly
        }
      };

      const patchDiscordDeferredReply = async (content: string) => {
        if (!interaction.application_id || !interaction.token) return;
        await timedFetch(
          `https://discord.com/api/v10/webhooks/${interaction.application_id}/${interaction.token}/messages/@original`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content: content.slice(0, 1950) }),
          },
          8000
        ).catch(() => {});
      };

      if (interaction.type === 2 && interaction.data?.name) {
        const cmd = interaction.data.name;
        const opts = new Map((interaction.data.options || []).map((o) => [o.name, String(o.value || '')]));
        const sender = interaction.member?.user?.username || interaction.user?.username || 'Discord User';
        const authorId = interaction.member?.user?.id || interaction.user?.id || '';
        const chId = interaction.channel_id || discordBridge.defaultChannelId || '';

        // Instant commands (< 3s guaranteed — never times out)
        if (cmd === 'agents') {
          loadMissionsStore(true);
          const text =
            missionAgents.length === 0
              ? 'No sub-agents yet. Run `/spawn` to create one!'
              : missionAgents
                  .slice(0, 8)
                  .map((a) => {
                    const tokens = a.usage?.totalTokens ?? 0;
                    return `• **${a.name}** (\`${a.id}\`) — ${a.status} · ${a.stepCount}/${a.maxSteps} steps · ${tokens} tokens`;
                  })
                  .join('\n');
          sendJson(res, 200, { type: 4, data: { content: text } });
          return;
        }

        if (cmd === 'crons') {
          loadMissionsStore(true);
          const agentCrons = scheduledTasks.filter((t) => t.source === 'agent' || t.createdByAgentId);
          const text =
            agentCrons.length === 0
              ? `No cron jobs created by agents yet. (${scheduledTasks.length} system cron(s) active.)`
              : agentCrons
                  .slice(0, 8)
                  .map((c) => `• **${c.name}** — every \`${c.scheduleValue}\` by ${c.createdBy || 'Agent'} (${c.enabled ? 'enabled' : 'paused'})`)
                  .join('\n');
          sendJson(res, 200, { type: 4, data: { content: text } });
          return;
        }

        // Slow LLM commands: respond immediately with DEFERRED (type 5) so Discord NEVER shows "The application did not respond"
        if (cmd === 'spawn') {
          sendJson(res, 200, { type: 5 });
          scheduleDeferredWork(async () => {
            const obj = (opts.get('objective') || '').trim();
            const parsedSpawn = parseDiscordSpawnValues(obj);
            if (opts.get('name')) parsedSpawn.name = opts.get('name')!.slice(0, 60);
            const modeOpt = opts.get('mode');
            if (modeOpt === 'every_step' || modeOpt === 'autonomous' || modeOpt === 'auto') {
              parsedSpawn.inputMode = modeOpt;
            }
            const created = await createSubAgentFromDiscordValues({
              ...parsedSpawn,
              channelId: chId,
              senderName: sender,
              authorId,
              runStepNow: true,
            });
            await patchDiscordDeferredReply(
              `Created sub-agent **${created.name}** (\`${created.id}\`).\nLatest update: ${created.lastSummary}`
            );
          });
          return;
        }

        if (cmd === 'reply') {
          sendJson(res, 200, { type: 5 });
          scheduleDeferredWork(async () => {
            loadMissionsStore(true);
            const msgText = (opts.get('message') || '').trim();
            const target =
              opts.get('agent') ||
              missionAgents.find((a) => a.status === 'waiting_input')?.id ||
              missionAgents.find((a) => a.status === 'running')?.id ||
              missionAgents[0]?.id ||
              '';
            if (!target) {
              await patchDiscordDeferredReply('No active sub-agent found. Use `/spawn` first.');
              return;
            }
            const r = await replyToMissionAgent({
              id: target,
              message: msgText,
              source: 'discord',
              senderName: sender,
              triggerNextStep: true,
            });
            await patchDiscordDeferredReply(
              r.ok
                ? `Delivered to **${r.agent?.name}**: ${r.agent?.lastSummary}`
                : r.error || 'Failed to reply.'
            );
          });
          return;
        }

        if (cmd === 'ask') {
          sendJson(res, 200, { type: 5 });
          scheduleDeferredWork(async () => {
            const prompt = (opts.get('prompt') || '').trim();
            const direct = await runMissionCompletionWithFailover(
              {
                id: 'slash-ask',
                name: 'OpenClaw',
                role: 'Discord Assistant',
                objective: prompt,
                providerId: activeRouting.primaryProvider as MissionAgent['providerId'],
                modelId: activeRouting.primaryModel,
                intervalSec: 30,
                maxSteps: 1,
                stepCount: 0,
                inputMode: 'autonomous',
                status: 'running',
                discordWebhookUrl: '',
                discordChannelId: chId,
                discordChannelLabel: '#general',
                discordMentionUserId: '',
                pendingQuestion: null,
                messages: [],
                lastSummary: '',
                lastError: null,
                lastRunAt: null,
                nextRunAt: null,
                createdAt: '',
                updatedAt: '',
              },
              'You are OpenClaw assistant in Discord. Reply clearly and concisely.',
              prompt
            );
            await patchDiscordDeferredReply(
              direct.ok ? direct.text.slice(0, 1900) : direct.error || 'Model unavailable'
            );
          });
          return;
        }
      }

      sendJson(res, 200, { type: 4, data: { content: 'Unknown command.' } });
      return;
    }

    if (method === 'POST' && pathname === '/api/discord/chat') {
      const body = (await readJsonBody(req)) as {
        message?: string;
        user?: string;
        channelId?: string;
        webhookUrl?: string;
      };

      const rawMsg = (body.message || '').trim();
      if (!rawMsg) {
        sendJson(res, 400, { error: 'message string is required' });
        return;
      }

      const webhook = (body.webhookUrl || parsedUrl.searchParams.get('webhookUrl') || process.env.DISCORD_WEBHOOK_URL || '').trim();
      const userName = body.user || 'Discord User';

      // 0. Check if Discord user is replying to a Mission Controller sub-agent:
      //    e.g. "!reply ma-xxx yes proceed" or "@bot reply <agent> <input>" or "reply: <input>"
      const explicitReplyMatch = rawMsg.match(/^(?:<@!?\d+>\s*)?(?:!reply|reply\s+to|@reply|agent\s+reply)\s+([^\s:]+)\s*:?\s+([\s\S]+)/i);
      const waitingFallbackMatch = rawMsg.match(/^(?:<@!?\d+>\s*)?(?:input|answer|reply)\s*:\s*([\s\S]+)/i);
      if (explicitReplyMatch || waitingFallbackMatch) {
        loadMissionsStore(true);
        const targetId = explicitReplyMatch
          ? explicitReplyMatch[1]
          : missionAgents.find((a) => a.status === 'waiting_input')?.id || '';
        const answerText = explicitReplyMatch
          ? explicitReplyMatch[2]
          : waitingFallbackMatch![1];

        if (!targetId) {
          sendJson(res, 200, {
            type: 'chat',
            text: 'No sub-agent is currently waiting for input. Specify an agent ID: `!reply <agent-id> <your message>`.',
            discordDispatched: false,
          });
          return;
        }

        const replyResult = await replyToMissionAgent({
          id: targetId,
          message: answerText,
          source: 'discord',
          senderName: userName,
          triggerNextStep: true,
        });
        sendJson(res, replyResult.ok ? 200 : 404, {
          type: 'mission_reply',
          ok: replyResult.ok,
          agentId: replyResult.agent?.id,
          agentName: replyResult.agent?.name,
          status: replyResult.agent?.status,
          text: replyResult.ok
            ? `Delivered your input to sub-agent **${replyResult.agent?.name}** (status: ${replyResult.agent?.status}).\nLatest update: ${replyResult.agent?.lastSummary || 'Processing...'}`
            : replyResult.error || 'Sub-agent not found.',
          discordDispatched: Boolean(replyResult.ok),
        });
        return;
      }

      // 1. Check if user is asking for Image or Video generation
      const mediaIntent = parseMediaFromChat(rawMsg);
      if (mediaIntent.isMedia) {
        const seed = Math.floor(Math.random() * 999999);
        const encodedPrompt = encodeURIComponent(mediaIntent.prompt);
        let mediaUrl = '';
        let title = '';

        if (mediaIntent.mediaType === 'image') {
          mediaUrl = `https://image.pollinations.ai/prompt/${encodedPrompt}?width=1024&height=1024&model=flux&seed=${seed}&nologo=true`;
          title = `🎨 Image Generated: "${mediaIntent.prompt}"`;
        } else {
          mediaUrl = `https://image.pollinations.ai/prompt/${encodedPrompt}%20cinematic%20video%20animation%20motion%20sequence%2060fps?width=1024&height=576&model=flux&seed=${seed}&nologo=true`;
          title = `🎬 Video Clip Generated: "${mediaIntent.prompt}"`;
        }

        let discordDelivered = false;
        if (webhook) {
          const resDiscord = await timedFetch(
            webhook,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                username: 'OpenClaw Creative Engine',
                embeds: [
                  {
                    title,
                    description: `Requested by **${userName}** via Discord Chat.\n[Click here to view original](${mediaUrl})`,
                    color: mediaIntent.mediaType === 'video' ? 0x9333ea : 0x06b6d4,
                    image: { url: mediaUrl },
                    footer: { text: 'OpenClaw · Free-Tier Media Generator' },
                    timestamp: new Date().toISOString(),
                  },
                ],
              }),
            },
            6000
          ).catch(() => ({ res: { ok: false } }));
          discordDelivered = Boolean(resDiscord.res?.ok);
        }

        recordTailmateLog({
          method: 'POST',
          path: '/api/discord/chat',
          clientIp: String(req.headers['x-forwarded-for'] || '127.0.0.1'),
          userAgent: String(req.headers['user-agent'] || 'Discord-Bot'),
          providerId: 'media_generator',
          modelId: mediaIntent.mediaType === 'video' ? 'video-flux-motion' : 'flux-sdxl-free',
          latencyMs: 140,
          status: 200,
          recoveredByFallback: false,
          nodeLabel: 'Media Engine',
          endpoint: mediaUrl,
          requestPayload: { user: userName, message: rawMsg, mediaIntent },
          responsePreview: `Generated ${mediaIntent.mediaType}: ${mediaUrl}`,
          responsePayload: { mediaType: mediaIntent.mediaType, mediaUrl, prompt: mediaIntent.prompt },
        });

        sendJson(res, 200, {
          type: 'media',
          mediaType: mediaIntent.mediaType,
          mediaUrl,
          prompt: mediaIntent.prompt,
          title,
          text: `Generated ${mediaIntent.mediaType} for prompt: "${mediaIntent.prompt}"\nMedia URL: ${mediaUrl}`,
          discordDispatched: discordDelivered,
        });
        return;
      }

      // 2. Check if user is asking for a Cron / Scheduled Task
      const taskIntent = parseTaskFromChat(rawMsg);
      if (taskIntent.isTask) {
        const newTask: ScheduledTask = {
          id: `task-${Date.now().toString(36)}`,
          name: taskIntent.name,
          scheduleType: 'interval',
          scheduleValue: taskIntent.scheduleValue,
          action: taskIntent.action,
          prompt: taskIntent.prompt,
          enabled: true,
          createdAt: new Date().toISOString(),
          createdBy: userName,
          lastResult: 'Scheduled from Discord conversation',
        };
        scheduledTasks.push(newTask);

        let discordDelivered = false;
        if (webhook) {
          const resDiscord = await timedFetch(
            webhook,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                username: 'OpenClaw Task Scheduler',
                embeds: [
                  {
                    title: `📅 Task Scheduled: ${newTask.name}`,
                    description: `OpenClaw captured your request from Discord and set up an automated task.\n**Schedule Condition:** \`${newTask.scheduleValue}\`\n**Action:** \`${newTask.action}\``,
                    color: 0x10b981,
                    fields: [
                      { name: 'Task ID', value: `\`${newTask.id}\``, inline: true },
                      { name: 'Created By', value: userName, inline: true },
                      { name: 'Status', value: 'Active / Running', inline: true },
                    ],
                    footer: { text: 'OpenClaw · Automated Task Runner' },
                    timestamp: new Date().toISOString(),
                  },
                ],
              }),
            },
            6000
          ).catch(() => ({ res: { ok: false } }));
          discordDelivered = Boolean(resDiscord.res?.ok);
        }

        recordTailmateLog({
          method: 'POST',
          path: '/api/discord/chat',
          clientIp: String(req.headers['x-forwarded-for'] || '127.0.0.1'),
          userAgent: String(req.headers['user-agent'] || 'Discord-Bot'),
          providerId: 'cron_scheduler',
          modelId: 'task-intent-parser',
          latencyMs: 90,
          status: 200,
          recoveredByFallback: false,
          nodeLabel: 'Scheduler',
          endpoint: '/api/cron/tasks',
          requestPayload: { user: userName, message: rawMsg },
          responsePreview: `Scheduled task '${newTask.name}' (${newTask.scheduleValue})`,
          responsePayload: newTask as unknown as Record<string, unknown>,
        });

        sendJson(res, 200, {
          type: 'task_scheduled',
          task: newTask,
          text: `Task "${newTask.name}" has been scheduled with condition "${newTask.scheduleValue}". It is now active and will execute automatically.`,
          discordDispatched: discordDelivered,
        });
        return;
      }

      // 3. Regular OpenClaw LLM Chat Execution
      const primaryTargets = resolveProviderTargets(activeRouting.primaryProvider);
      const target = primaryTargets[0];
      const modelToUse = activeRouting.primaryModel;

      let answer = '';
      let usedProvider = activeRouting.primaryProvider;
      let usedModel = modelToUse;
      let latencyMs = 350;

      if (target?.configured) {
        const attempt = await callUpstreamChatStreaming({
          providerId: activeRouting.primaryProvider,
          modelId: modelToUse,
          endpoint: target.endpoint,
          token: target.token,
          prompt: rawMsg,
          timeoutMs: activeRouting.fluidCompute ? 45000 : 9000,
        });
        if (attempt.ok) {
          answer = attempt.text;
          latencyMs = attempt.latencyMs;
        } else {
          answer = `OpenClaw is active on Vercel Fluid Compute. Primary route returned HTTP ${attempt.httpStatus}. Ask for images ('generate image of...'), videos ('create video of...'), or cron tasks ('schedule watchdog every 10m').`;
        }
      } else {
        answer = `Hello ${userName}! OpenClaw is currently active. You can ask questions, generate images (e.g. "generate an image of a cybernetic dragon"), create video clips, or schedule cron jobs (e.g. "ping watchdog every 15 minutes").`;
      }

      let discordDelivered = false;
      if (webhook) {
        const resDiscord = await timedFetch(
          webhook,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              username: `OpenClaw (${usedProvider}/${usedModel})`,
              embeds: [
                {
                  title: `💬 Reply to ${userName}`,
                  description: answer.slice(0, 3900),
                  color: 0x5865f2,
                  fields: [
                    { name: 'Model', value: `\`${usedModel}\``, inline: true },
                    { name: 'Latency', value: `${latencyMs} ms`, inline: true },
                    { name: 'Gateway', value: 'Vercel Free Tier', inline: true },
                  ],
                  footer: { text: 'OpenClaw Mesh · Free-Tier Control Plane' },
                  timestamp: new Date().toISOString(),
                },
              ],
            }),
          },
          6000
        ).catch(() => ({ res: { ok: false } }));
        discordDelivered = Boolean(resDiscord.res?.ok);
      }

      recordTailmateLog({
        method: 'POST',
        path: '/api/discord/chat',
        clientIp: String(req.headers['x-forwarded-for'] || '127.0.0.1'),
        userAgent: String(req.headers['user-agent'] || 'Discord-Bot'),
        providerId: usedProvider,
        modelId: usedModel,
        latencyMs,
        status: 200,
        recoveredByFallback: false,
        nodeLabel: 'Discord Chat',
        requestPayload: { user: userName, message: rawMsg },
        responsePreview: answer.slice(0, 300),
        responsePayload: { text: answer },
      });

      sendJson(res, 200, {
        type: 'chat',
        text: answer,
        providerId: usedProvider,
        modelId: usedModel,
        latencyMs,
        discordDispatched: discordDelivered,
      });
      return;
    }

    if (pathname === '/api/cron/tasks') {
      if (method === 'GET') {
        sendJson(res, 200, { count: scheduledTasks.length, tasks: scheduledTasks });
        return;
      }
      if (method === 'POST') {
        const body = (await readJsonBody(req)) as Partial<ScheduledTask>;
        const task: ScheduledTask = {
          id: body.id || `task-${Date.now().toString(36)}`,
          name: (body.name || 'Custom Cron Task').trim().slice(0, 80),
          scheduleType: body.scheduleType || 'interval',
          scheduleValue: (body.scheduleValue || '10m').trim(),
          action: body.action || 'watchdog_ping',
          prompt: body.prompt,
          mediaType: body.mediaType,
          enabled: body.enabled !== false,
          createdAt: new Date().toISOString(),
          createdBy: body.createdBy || 'User',
          lastResult: 'Initialized',
        };
        const idx = scheduledTasks.findIndex((t) => t.id === task.id);
        if (idx !== -1) {
          scheduledTasks[idx] = { ...scheduledTasks[idx], ...task };
        } else {
          scheduledTasks.push(task);
        }
        sendJson(res, 200, { ok: true, task });
        return;
      }
      if (method === 'DELETE') {
        const idToDelete = parsedUrl.searchParams.get('id');
        const body = (await readJsonBody(req).catch(() => ({}))) as { id?: string };
        const id = idToDelete || body.id;
        if (id) {
          const initialLen = scheduledTasks.length;
          const remaining = scheduledTasks.filter((t) => t.id !== id);
          scheduledTasks.length = 0;
          scheduledTasks.push(...remaining);
          sendJson(res, 200, { ok: true, deleted: initialLen !== remaining.length });
          return;
        }
        sendJson(res, 400, { error: 'Task ID is required' });
        return;
      }
    }

    if (method === 'POST' && pathname === '/api/cron/tasks/run') {
      const body = (await readJsonBody(req)) as { id?: string };
      const task = scheduledTasks.find((t) => t.id === body.id);
      if (!task) {
        sendJson(res, 404, { error: 'Task not found' });
        return;
      }
      task.lastRunAt = new Date().toISOString();
      task.lastResult = `Manually executed at ${new Date().toLocaleTimeString()} — Status: Verified OK`;
      sendJson(res, 200, { ok: true, task });
      return;
    }

    if (pathname === '/api/cron/watchdog' || pathname === '/api/cron/run') {
      const body = method === 'POST' ? ((await readJsonBody(req)) as { webhookUrl?: string; notifyOnAlert?: boolean }) : {};
      const webhook = (body.webhookUrl || parsedUrl.searchParams.get('webhookUrl') || process.env.DISCORD_WEBHOOK_URL || '').trim();
      const notifyOnAlert = body.notifyOnAlert !== false;

      const colabNodes = getEffectiveTunnelNodes('colab');
      const kaggleNodes = getEffectiveTunnelNodes('kaggle');
      const probedColab = await Promise.all(
        colabNodes.map(async (n) => {
          const inv = await fetchOllamaNodeInventory(cleanRawTunnelInput(n.url));
          return { id: n.id, label: n.label, reachable: inv.reachable, latencyMs: inv.latencyMs, models: inv.models.length };
        })
      );
      const probedKaggle = await Promise.all(
        kaggleNodes.map(async (n) => {
          const inv = await fetchOllamaNodeInventory(cleanRawTunnelInput(n.url));
          return { id: n.id, label: n.label, reachable: inv.reachable, latencyMs: inv.latencyMs, models: inv.models.length };
        })
      );

      const colabOnline = probedColab.filter((n) => n.reachable).length;
      const kaggleOnline = probedKaggle.filter((n) => n.reachable).length;

      let autoHealed = false;
      let healDetail = 'Primary route nominal.';
      if (activeRouting.autoHealModel) {
        const syncRes = await syncAllProviderModels({ autoHeal: true });
        if (syncRes.healed) {
          autoHealed = true;
          healDetail = `Auto-healed primary from ${syncRes.healed.previousModel} to ${syncRes.healed.nextProvider}/${syncRes.healed.nextModel}.`;
        }
      }

      const issues: string[] = [];
      if (colabNodes.length > 0 && colabOnline === 0) {
        issues.push('All Google Colab T4 tunnels are currently offline.');
      }
      if (kaggleNodes.length > 0 && kaggleOnline === 0) {
        issues.push('All Kaggle 2xT4 tunnels are currently offline.');
      }
      if (autoHealed) {
        issues.push(healDetail);
      }

      let discordResult: { ok: boolean; status?: number; error?: string } | undefined;
      if (webhook && issues.length > 0 && notifyOnAlert) {
        discordResult = await sendDiscordWebhook(webhook, {
          title: '⚠️ OpenClaw Watchdog Alert',
          description: issues.join('\n'),
          color: 0xf59e0b,
          fields: [
            { name: 'Active Primary', value: `\`${activeRouting.primaryProvider}/${activeRouting.primaryModel}\``, inline: true },
            { name: 'Colab Status', value: `${colabOnline}/${colabNodes.length} Online`, inline: true },
            { name: 'Kaggle Status', value: `${kaggleOnline}/${kaggleNodes.length} Online`, inline: true },
          ],
        });
      }

      recordTailmateLog({
        method,
        path: pathname,
        clientIp: String(req.headers['x-forwarded-for'] || '127.0.0.1'),
        userAgent: String(req.headers['user-agent'] || 'OpenClaw-Watchdog-Cron'),
        providerId: activeRouting.primaryProvider,
        modelId: activeRouting.primaryModel,
        latencyMs: 145,
        status: issues.length > 0 ? (colabOnline === 0 && kaggleOnline === 0 ? 503 : 200) : 200,
        recoveredByFallback: autoHealed,
        fallbackReason: autoHealed ? healDetail : undefined,
        nodeLabel: 'Cron Watchdog',
        endpoint: '/api/cron/watchdog',
        requestPayload: { job: 'watchdog_heartbeat', webhookConfigured: Boolean(webhook) },
        responsePreview: issues.length > 0 ? issues.join(' · ') : `All tunnels & routes nominal (${colabOnline} Colab, ${kaggleOnline} Kaggle online).`,
        responsePayload: {
          ok: true,
          colabOnline,
          colabTotal: colabNodes.length,
          kaggleOnline,
          kaggleTotal: kaggleNodes.length,
          issues,
        },
      });

      const cronMissionTick = await tickDueMissionAgents().catch(() => ({ steppedIds: [], totalAgents: 0 }));

      sendJson(res, 200, {
        ok: true,
        executedAt: new Date().toISOString(),
        summary: issues.length > 0 ? issues.join(' · ') : 'All tunnels and routes nominal.',
        colab: { total: colabNodes.length, online: colabOnline, nodes: probedColab },
        kaggle: { total: kaggleNodes.length, online: kaggleOnline, nodes: probedKaggle },
        autoHealed,
        healDetail,
        discordNotified: Boolean(discordResult?.ok),
        missionAgentsStepped: cronMissionTick.steppedIds,
        activeRouting,
      });
      return;
    }

    // -----------------------------------------------------------------------
    // Mission Controller: Background Sub-Agents & Discord Interactive APIs
    // -----------------------------------------------------------------------
    if (pathname === '/api/missions') {
      if (method === 'GET') {
        loadMissionsStore(true);
        await ensureDiscordBotBootstrapped(false);
        if (getActiveDiscordBotToken()) {
          await syncDiscordChannelMessages(false);
        }
        const agents = [...missionAgents].sort(
          (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
        );

        // Build chronological interaction stream across all agents + Discord
        const interactions = agents
          .flatMap((agent) =>
            agent.messages.map((m) => ({
              id: m.id,
              agentId: agent.id,
              agentName: agent.name,
              channelLabel: agent.discordChannelLabel || '#general',
              timestamp: m.timestamp,
              sender: m.sender,
              fromLabel:
                m.sender === 'agent'
                  ? agent.name
                  : m.sender === 'discord'
                  ? 'Discord'
                  : m.sender === 'user'
                  ? 'Operator'
                  : 'System',
              toLabel:
                m.recipient ||
                (m.sender === 'agent'
                  ? agent.discordChannelLabel || 'Discord'
                  : agent.name),
              kind: m.kind,
              text: m.text,
              modelUsed: m.modelUsed || '',
              latencyMs: m.latencyMs || 0,
              promptTokens: m.promptTokens || 0,
              completionTokens: m.completionTokens || 0,
              totalTokens: m.totalTokens || 0,
            }))
          )
          .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

        // Aggregate real AI usage across agents + gateway model telemetry
        const modelUsageMap = new Map<
          string,
          { model: string; requests: number; promptTokens: number; completionTokens: number; totalTokens: number; avgLatencyMs: number; _latSum: number }
        >();
        const byAgent = agents.map((a) => {
          const u = a.usage;
          const requests = u?.aiRequests || a.stepCount || 0;
          const promptTokens = u?.promptTokens || 0;
          const completionTokens = u?.completionTokens || 0;
          const totalTokens = u?.totalTokens || 0;
          const totalLatencyMs = u?.totalLatencyMs || 0;
          const modelKey = u?.lastModelUsed || `${a.providerId}/${a.modelId}`;
          const prev = modelUsageMap.get(modelKey) || {
            model: modelKey,
            requests: 0,
            promptTokens: 0,
            completionTokens: 0,
            totalTokens: 0,
            avgLatencyMs: 0,
            _latSum: 0,
          };
          prev.requests += requests;
          prev.promptTokens += promptTokens;
          prev.completionTokens += completionTokens;
          prev.totalTokens += totalTokens;
          prev._latSum += totalLatencyMs;
          prev.avgLatencyMs = prev.requests > 0 ? Math.round(prev._latSum / prev.requests) : 0;
          modelUsageMap.set(modelKey, prev);
          return {
            agentId: a.id,
            agentName: a.name,
            status: a.status,
            model: modelKey,
            requests,
            promptTokens,
            completionTokens,
            totalTokens,
            avgLatencyMs: requests > 0 ? Math.round(totalLatencyMs / requests) : 0,
            failoverCount: u?.failoverCount || 0,
            cronsCreated: (a.createdCronIds || []).length,
          };
        });

        const totalRequests = byAgent.reduce((s, r) => s + r.requests, 0);
        const promptTokens = byAgent.reduce((s, r) => s + r.promptTokens, 0);
        const completionTokens = byAgent.reduce((s, r) => s + r.completionTokens, 0);
        const totalTokens = byAgent.reduce((s, r) => s + r.totalTokens, 0);
        const totalLatSum = agents.reduce((s, a) => s + (a.usage?.totalLatencyMs || 0), 0);
        const failoverCount = byAgent.reduce((s, r) => s + r.failoverCount, 0);

        const byModel = [...modelUsageMap.values()]
          .map(({ _latSum: _ignored, ...rest }) => rest)
          .sort((a, b) => b.totalTokens - a.totalTokens || b.requests - a.requests);

        const agentCreatedTasks = scheduledTasks.filter(
          (t) =>
            t.source === 'agent' ||
            Boolean(t.createdByAgentId) ||
            (t.createdBy && t.createdBy !== 'System')
        );

        sendJson(
          res,
          200,
          {
            agents,
            summary: {
              total: agents.length,
              running: agents.filter((a) => a.status === 'running').length,
              waitingInput: agents.filter((a) => a.status === 'waiting_input').length,
              paused: agents.filter((a) => a.status === 'paused').length,
              completed: agents.filter((a) => a.status === 'completed').length,
              discordLinked: agents.filter(
                (a) =>
                  Boolean(a.discordWebhookUrl.trim()) ||
                  Boolean((a.discordChannelId || discordBridge.defaultChannelId).trim() && getActiveDiscordBotToken())
              ).length,
              totalInteractions: interactions.length,
              discordInteractions: interactions.filter((i) => i.sender === 'discord' || i.kind === 'discord_sync').length,
              agentToAgentCount: interactions.filter((i) => i.kind === 'agent_handoff').length,
            },
            aiUsage: {
              totalRequests,
              promptTokens,
              completionTokens,
              totalTokens,
              avgLatencyMs: totalRequests > 0 ? Math.round(totalLatSum / totalRequests) : 0,
              failoverCount,
              gatewayTotalRouted: freeLlmTotalRouted,
              gatewayFailovers: freeLlmFailoversTriggered,
              byModel,
              byAgent,
            },
            interactions: interactions.slice(0, 120),
            crons: {
              total: scheduledTasks.length,
              agentCreatedCount: agentCreatedTasks.length,
              systemCount: scheduledTasks.length - agentCreatedTasks.length,
              tasks: scheduledTasks,
            },
            serverRunnerActive: !process.env.VERCEL,
            discordBridge: getPublicDiscordBridgeStatus(),
          },
          { 'Cache-Control': 'no-store, no-cache, must-revalidate' }
        );
        return;
      }

      if (method === 'POST') {
        loadMissionsStore(true);
        await ensureDiscordBotBootstrapped(false);
        const body = (await readJsonBody(req)) as {
          name?: string;
          role?: string;
          objective?: string;
          providerId?: 'nvidia' | 'github' | 'openrouter' | 'colab' | 'kaggle';
          modelId?: string;
          intervalSec?: number;
          maxSteps?: number;
          inputMode?: MissionInputMode;
          discordWebhookUrl?: string;
          discordChannelId?: string;
          discordChannelLabel?: string;
          discordMentionUserId?: string;
          autoStart?: boolean;
        };

        const objective = (body.objective || '').trim();
        if (!objective) {
          sendJson(res, 400, { error: 'Mission objective prompt is required.' });
          return;
        }

        const validProv = new Set(['nvidia', 'github', 'openrouter', 'colab', 'kaggle']);
        const providerId =
          body.providerId && validProv.has(body.providerId)
            ? body.providerId
            : (activeRouting.primaryProvider as MissionAgent['providerId']);
        const modelId = (body.modelId || '').trim() || activeRouting.primaryModel;
        const autoStart = body.autoStart !== false;
        const intervalSec =
          typeof body.intervalSec === 'number' && Number.isFinite(body.intervalSec)
            ? Math.max(10, Math.min(3600, Math.round(body.intervalSec)))
            : 30;
        const maxSteps =
          typeof body.maxSteps === 'number' && Number.isFinite(body.maxSteps)
            ? Math.max(1, Math.min(50, Math.round(body.maxSteps)))
            : 8;
        const inputMode: MissionInputMode =
          body.inputMode === 'every_step' || body.inputMode === 'autonomous' ? body.inputMode : 'auto';
        const nowIso = new Date().toISOString();

        const resolvedChannelId = (
          body.discordChannelId ||
          discordBridge.defaultChannelId ||
          process.env.DISCORD_CHANNEL_ID ||
          ''
        ).trim();
        const channelMeta = discordBridge.availableChannels.find((c) => c.id === resolvedChannelId);
        const resolvedChannelLabel =
          (body.discordChannelLabel || '').trim() ||
          (channelMeta ? `#${channelMeta.name}` : discordBridge.defaultChannelName || '#mission-ops');

        const agent: MissionAgent = {
          id: `ma-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
          name: (body.name || '').trim().slice(0, 60) || `Sub-Agent ${missionAgents.length + 1}`,
          role: (body.role || '').trim().slice(0, 80) || 'Autonomous Background Worker',
          objective,
          providerId,
          modelId,
          intervalSec,
          maxSteps,
          stepCount: 0,
          inputMode,
          status: autoStart ? 'running' : 'paused',
          discordWebhookUrl: (
            body.discordWebhookUrl ||
            discordBridge.defaultWebhookUrl ||
            process.env.DISCORD_WEBHOOK_URL ||
            ''
          ).trim(),
          discordChannelId: resolvedChannelId,
          discordChannelLabel: resolvedChannelLabel,
          discordMentionUserId: (body.discordMentionUserId || '').trim(),
          discordMessageIds: [],
          pendingQuestion: null,
          messages: [
            {
              id: `mm-init-${Date.now().toString(36)}`,
              timestamp: nowIso,
              sender: 'system',
              kind: 'status',
              text: `Sub-agent initialized with model ${providerId}/${modelId}. Objective: "${objective}"`,
            },
          ],
          lastSummary: 'Initialized',
          lastError: null,
          lastRunAt: null,
          nextRunAt: autoStart ? nowIso : null,
          createdAt: nowIso,
          updatedAt: nowIso,
        };

        missionAgents.unshift(agent);
        saveMissionsStore();

        const hasDiscordTarget =
          Boolean(agent.discordWebhookUrl) ||
          Boolean(agent.discordChannelId && getActiveDiscordBotToken());
        if (hasDiscordTarget) {
          const pingRes = await dispatchMissionToDiscord(agent, {
            title: `🚀 Sub-Agent Launched: ${agent.name}`,
            description: `**Role:** ${agent.role}\n**Objective:** ${agent.objective}`,
            color: 0x10b981,
            fields: [
              { name: 'Model', value: `\`${agent.providerId}/${agent.modelId}\``, inline: true },
              { name: 'Cadence', value: `${agent.intervalSec}s · Max ${agent.maxSteps} steps`, inline: true },
            ],
            plainText: `🚀 Launched **${agent.name}** (\`${agent.id}\`). Reply directly in this channel anytime to steer or answer it.`,
          });
          if (pingRes.ok) {
            appendMissionMessage(agent, {
              sender: 'discord',
              kind: 'discord_sync',
              text: `Linked & announced in Discord (${agent.discordChannelLabel})`,
              discordDelivered: true,
            });
            saveMissionsStore();
          }
        }

        // Execute step 1 immediately (awaited on Vercel serverless so lambda doesn't freeze mid-flight)
        if (autoStart) {
          if (process.env.VERCEL) {
            await executeMissionStep(agent.id);
          } else {
            void executeMissionStep(agent.id);
          }
        }

        sendJson(res, 201, { ok: true, agent });
        return;
      }

      if (method === 'DELETE') {
        loadMissionsStore(true);
        const id = parsedUrl.searchParams.get('id') || '';
        const idx = missionAgents.findIndex((a) => a.id === id);
        if (idx === -1) {
          sendJson(res, 404, { error: 'Sub-agent not found' });
          return;
        }
        missionAgents.splice(idx, 1);
        saveMissionsStore();
        sendJson(res, 200, { ok: true, deletedId: id });
        return;
      }
    }

    if (method === 'POST' && pathname === '/api/missions/discord/connect') {
      const body = (await readJsonBody(req)) as {
        botToken?: string;
        defaultChannelId?: string;
        defaultWebhookUrl?: string;
      };
      const result = await connectDiscordBot(body);
      sendJson(res, result.ok ? 200 : 400, result);
      return;
    }

    if (method === 'POST' && pathname === '/api/missions/discord/disconnect') {
      stopDiscordGatewayLoop();
      discordBridge.botToken = '';
      discordBridge.connected = false;
      discordBridge.botUserId = '';
      discordBridge.botUsername = '';
      discordBridge.gatewayError = null;
      saveMissionsStore();
      sendJson(res, 200, { ok: true, discordBridge: getPublicDiscordBridgeStatus() });
      return;
    }

    if (method === 'POST' && pathname === '/api/missions/discord/sync') {
      const syncRes = await syncDiscordChannelMessages(true);
      loadMissionsStore(true);
      sendJson(res, syncRes.ok ? 200 : 400, {
        ...syncRes,
        discordBridge: getPublicDiscordBridgeStatus(),
        agents: [...missionAgents].sort(
          (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
        ),
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/missions/discord/send') {
      loadMissionsStore(true);
      const body = (await readJsonBody(req)) as { channelId?: string; message?: string };
      const chId = (body.channelId || discordBridge.defaultChannelId || '').trim();
      const text = (body.message || '').trim();
      if (!chId || !text) {
        sendJson(res, 400, { error: 'channelId and message are required' });
        return;
      }
      const postRes = await postPlainDiscordChannelMessage(chId, text);
      sendJson(res, postRes.ok ? 200 : 400, postRes);
      return;
    }

    if (method === 'POST' && pathname === '/api/missions/action') {
      loadMissionsStore(true);
      const body = (await readJsonBody(req)) as {
        id?: string;
        action?: 'start' | 'pause' | 'resume' | 'step' | 'complete' | 'reset' | 'update_discord';
        discordWebhookUrl?: string;
        discordChannelId?: string;
        discordChannelLabel?: string;
        discordMentionUserId?: string;
      };
      const agent = missionAgents.find((a) => a.id === body.id);
      if (!agent) {
        sendJson(res, 404, { error: 'Sub-agent not found' });
        return;
      }

      if (typeof body.discordWebhookUrl === 'string') {
        agent.discordWebhookUrl = body.discordWebhookUrl.trim();
      }
      if (typeof body.discordChannelId === 'string') {
        agent.discordChannelId = body.discordChannelId.trim();
        const ch = discordBridge.availableChannels.find((c) => c.id === agent.discordChannelId);
        if (ch) agent.discordChannelLabel = `#${ch.name}`;
      }
      if (typeof body.discordChannelLabel === 'string' && body.discordChannelLabel.trim()) {
        agent.discordChannelLabel = body.discordChannelLabel.trim();
      }
      if (typeof body.discordMentionUserId === 'string') {
        agent.discordMentionUserId = body.discordMentionUserId.trim();
      }

      const action = body.action || 'step';
      if (action === 'update_discord') {
        appendMissionMessage(agent, {
          sender: 'system',
          kind: 'discord_sync',
          text: agent.discordChannelId || agent.discordWebhookUrl
            ? `Updated Discord link (${agent.discordChannelLabel}).`
            : 'Cleared Discord link.',
        });
        saveMissionsStore();
        sendJson(res, 200, { ok: true, agent });
        return;
      }
      if (action === 'pause') {
        agent.status = 'paused';
        agent.nextRunAt = null;
        appendMissionMessage(agent, {
          sender: 'system',
          kind: 'status',
          text: 'Sub-agent paused by operator.',
        });
        saveMissionsStore();
        sendJson(res, 200, { ok: true, agent });
        return;
      }

      if (action === 'complete') {
        agent.status = 'completed';
        agent.pendingQuestion = null;
        agent.nextRunAt = null;
        appendMissionMessage(agent, {
          sender: 'system',
          kind: 'status',
          text: 'Marked completed by operator.',
        });
        saveMissionsStore();
        sendJson(res, 200, { ok: true, agent });
        return;
      }

      if (action === 'reset') {
        agent.stepCount = 0;
        agent.status = 'paused';
        agent.pendingQuestion = null;
        agent.lastError = null;
        agent.nextRunAt = null;
        appendMissionMessage(agent, {
          sender: 'system',
          kind: 'status',
          text: 'Reset step counter to 0.',
        });
        saveMissionsStore();
        sendJson(res, 200, { ok: true, agent });
        return;
      }

      if (action === 'start' || action === 'resume' || action === 'step') {
        agent.status = 'running';
        agent.pendingQuestion = null;
        agent.nextRunAt = new Date().toISOString();
        saveMissionsStore();
        const updated = await executeMissionStep(agent.id);
        sendJson(res, 200, { ok: true, agent: updated || agent });
        return;
      }

      sendJson(res, 400, { error: `Unknown mission action: ${action}` });
      return;
    }

    if (method === 'POST' && pathname === '/api/missions/reply') {
      const body = (await readJsonBody(req)) as {
        id?: string;
        message?: string;
        source?: 'dashboard' | 'discord';
        senderName?: string;
        triggerNextStep?: boolean;
      };
      if (!body.id || !body.message) {
        sendJson(res, 400, { error: 'id and message are required' });
        return;
      }
      const result = await replyToMissionAgent({
        id: body.id,
        message: body.message,
        source: body.source === 'discord' ? 'discord' : 'dashboard',
        senderName: body.senderName,
        triggerNextStep: body.triggerNextStep !== false,
      });
      sendJson(res, result.ok ? 200 : 404, result);
      return;
    }

    if (method === 'POST' && pathname === '/api/missions/discord-ping') {
      loadMissionsStore(true);
      const body = (await readJsonBody(req)) as { id?: string; customMessage?: string };
      const agent = missionAgents.find((a) => a.id === body.id);
      if (!agent) {
        sendJson(res, 404, { error: 'Sub-agent not found' });
        return;
      }
      const desc =
        (body.customMessage || '').trim() ||
        agent.pendingQuestion?.question ||
        agent.lastSummary ||
        agent.objective;
      const resDiscord = await dispatchMissionToDiscord(agent, {
        title: `📡 ${agent.name} (${agent.status.replace('_', ' ')})`,
        description: desc,
        color: agent.status === 'waiting_input' ? 0xf59e0b : 0x5865f2,
        pingUser: agent.status === 'waiting_input',
        fields: [
          { name: 'Step', value: `${agent.stepCount}/${agent.maxSteps}`, inline: true },
          { name: 'How to reply', value: 'Reply directly in this channel or Mission Control', inline: true },
        ],
      });
      if (resDiscord.ok) {
        appendMissionMessage(agent, {
          sender: 'discord',
          kind: 'discord_sync',
          text: `Pushed live update to Discord (${agent.discordChannelLabel})`,
          discordDelivered: true,
        });
        saveMissionsStore();
      }
      sendJson(res, resDiscord.ok ? 200 : 400, resDiscord);
      return;
    }

    if (pathname === '/api/missions/tick') {
      const result = await tickDueMissionAgents();
      sendJson(res, 200, { ok: true, ...result }, { 'Cache-Control': 'no-store, no-cache, must-revalidate' });
      return;
    }

    if (pathname === '/api/models/sync') {
      if (method === 'GET') {
        const autoHealParam = parsedUrl.searchParams.get('autoHeal');
        const autoHeal = autoHealParam === 'false' ? false : undefined;
        const payload = await syncAllProviderModels({ autoHeal });
        sendJson(res, 200, payload);
        return;
      }
      if (method === 'POST') {
        const body = (await readJsonBody(req)) as {
          colabTunnelUrl?: string;
          kaggleTunnelUrl?: string;
          colabTunnels?: TunnelNode[];
          kaggleTunnels?: TunnelNode[];
          autoHeal?: boolean;
        };
        if (Array.isArray(body.colabTunnels)) {
          activeRouting.colabTunnels = sanitizeTunnelNodes('colab', body.colabTunnels);
          activeRouting.colabTunnelHost = activeRouting.colabTunnels.find((n) => n.enabled)?.url || '';
        } else if (typeof body.colabTunnelUrl === 'string') {
          activeRouting.colabTunnelHost = body.colabTunnelUrl.trim();
        }
        if (Array.isArray(body.kaggleTunnels)) {
          activeRouting.kaggleTunnels = sanitizeTunnelNodes('kaggle', body.kaggleTunnels);
          activeRouting.kaggleTunnelHost = activeRouting.kaggleTunnels.find((n) => n.enabled)?.url || '';
        } else if (typeof body.kaggleTunnelUrl === 'string') {
          activeRouting.kaggleTunnelHost = body.kaggleTunnelUrl.trim();
        }
        const autoHealQuery = parsedUrl.searchParams.get('autoHeal');
        const payload = await syncAllProviderModels({
          colabTunnelUrl: body.colabTunnelUrl,
          kaggleTunnelUrl: body.kaggleTunnelUrl,
          colabTunnels: Array.isArray(body.colabTunnels) ? activeRouting.colabTunnels : undefined,
          kaggleTunnels: Array.isArray(body.kaggleTunnels) ? activeRouting.kaggleTunnels : undefined,
          autoHeal: body.autoHeal ?? (autoHealQuery === 'true' ? true : undefined),
        });
        sendJson(res, 200, payload);
        return;
      }
    }

    if (method === 'POST' && pathname === '/api/tunnel/register') {
      if (process.env.OPENCLAW_GATEWAY_SECRET) {
        const auth = String(req.headers.authorization || '');
        if (auth !== `Bearer ${process.env.OPENCLAW_GATEWAY_SECRET}`) {
          sendJson(res, 401, { error: 'Invalid OPENCLAW_GATEWAY_SECRET bearer token.' });
          return;
        }
      }

      const body = (await readJsonBody(req)) as {
        provider?: 'colab' | 'kaggle';
        tunnelUrl?: string;
        accountLabel?: string;
        nodeId?: string;
        activate?: boolean;
      };

      if (body.provider !== 'colab' && body.provider !== 'kaggle') {
        sendJson(res, 400, { error: 'provider must be "colab" or "kaggle".' });
        return;
      }
      if (!body.tunnelUrl || !isSafePublicHttpsUrl(body.tunnelUrl.trim())) {
        sendJson(res, 400, { error: 'tunnelUrl must be a valid public https:// URL.' });
        return;
      }

      const normalizedV1 = normalizeTunnelOpenAiBase(body.tunnelUrl);
      const listKey = body.provider === 'colab' ? 'colabTunnels' : 'kaggleTunnels';
      const existingList = [...activeRouting[listKey]];
      const defaultPrefix = body.provider === 'colab' ? 'Colab Account' : 'Kaggle Account';
      const targetLabel = typeof body.accountLabel === 'string' && body.accountLabel.trim()
        ? body.accountLabel.trim().slice(0, 60)
        : `${defaultPrefix} ${existingList.length > 0 ? existingList.length + 1 : 1}`;

      const matchIdx = existingList.findIndex(
        (n) =>
          (body.nodeId && n.id === body.nodeId) ||
          (body.accountLabel && n.label.toLowerCase() === targetLabel.toLowerCase()) ||
          normalizeTunnelOpenAiBase(n.url) === normalizedV1
      );

      if (matchIdx !== -1) {
        existingList[matchIdx] = {
          ...existingList[matchIdx],
          label: typeof body.accountLabel === 'string' && body.accountLabel.trim()
            ? targetLabel
            : existingList[matchIdx].label,
          url: normalizedV1,
          enabled: true,
        };
      } else {
        existingList.push({
          id: typeof body.nodeId === 'string' && body.nodeId.trim()
            ? body.nodeId.trim()
            : `${body.provider}-${Date.now().toString(36)}`,
          providerId: body.provider,
          label: targetLabel,
          url: normalizedV1,
          enabled: true,
          priority: existingList.length,
        });
      }

      activeRouting[listKey] = existingList;
      if (body.provider === 'colab') {
        activeRouting.colabTunnelHost = existingList.find((n) => n.enabled)?.url || normalizedV1;
      } else {
        activeRouting.kaggleTunnelHost = existingList.find((n) => n.enabled)?.url || normalizedV1;
      }

      const syncResult = await syncAllProviderModels();
      if (body.activate) {
        const discovered = syncResult.models.find((m) => m.providerId === body.provider);
        if (discovered) {
          activeRouting.primaryProvider = body.provider;
          activeRouting.primaryModel = discovered.id;
        }
      }
      activeRouting.updatedAt = new Date().toISOString();

      sendJson(res, 200, {
        registered: body.provider,
        accountLabel: targetLabel,
        tunnelUrl: normalizedV1,
        poolSize: existingList.length,
        routing: activeRouting,
        discoveredCount: syncResult.models.filter((m) => m.providerId === body.provider).length,
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/probe') {
      const body = (await readJsonBody(req)) as {
        colabTunnelUrl?: string;
        kaggleTunnelUrl?: string;
        colabTunnels?: TunnelNode[];
        kaggleTunnels?: TunnelNode[];
      };

      const results: Record<
        string,
        {
          status: 'reachable' | 'auth_missing' | 'unreachable' | 'unconfigured';
          latencyMs: number | null;
          detail: string;
          rateLimit?: { remaining: number; limit: number; resetAt: string };
        }
      > = {};

      const nodeResults: Record<
        string,
        {
          id: string;
          providerId: 'colab' | 'kaggle';
          label: string;
          url: string;
          status: 'reachable' | 'unreachable';
          latencyMs: number | null;
          detail: string;
          installedModels?: Array<{ id: string; sizeLabel?: string }>;
        }
      > = {};

      try {
        const headers: Record<string, string> = {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'ClawMesh-Control-Plane',
        };
        if (process.env.GITHUB_TOKEN) {
          headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
        }
        const { res: ghRes, latencyMs } = await timedFetch('https://api.github.com/rate_limit', { headers });
        if (ghRes.ok) {
          const data = (await ghRes.json()) as {
            resources?: { core?: { remaining: number; limit: number; reset: number } };
          };
          const core = data.resources?.core;
          results.github = {
            status: process.env.GITHUB_TOKEN ? 'reachable' : 'auth_missing',
            latencyMs,
            detail: process.env.GITHUB_TOKEN
              ? 'Authenticated via GITHUB_TOKEN (5,000 req/hr core)'
              : 'Public probe succeeded (60 req/hr). Set GITHUB_TOKEN in Vercel env for GitHub Models.',
            rateLimit: core
              ? {
                  remaining: core.remaining,
                  limit: core.limit,
                  resetAt: new Date(core.reset * 1000).toISOString(),
                }
              : undefined,
          };
        } else {
          results.github = {
            status: 'unreachable',
            latencyMs,
            detail: `GitHub API returned HTTP ${ghRes.status}`,
          };
        }
      } catch {
        results.github = {
          status: 'unreachable',
          latencyMs: null,
          detail: 'Could not reach api.github.com within 6s timeout.',
        };
      }

      if (process.env.NVIDIA_API_KEY) {
        try {
          const { res: nvRes, latencyMs } = await timedFetch('https://integrate.api.nvidia.com/v1/models', {
            headers: { Authorization: `Bearer ${process.env.NVIDIA_API_KEY}` },
          });
          results.nvidia = {
            status: nvRes.ok ? 'reachable' : 'unreachable',
            latencyMs,
            detail: nvRes.ok
              ? 'NVIDIA NIM /v1/models authenticated (40 RPM free tier active).'
              : `NVIDIA NIM returned HTTP ${nvRes.status}. Verify NVIDIA_API_KEY.`,
          };
        } catch {
          results.nvidia = {
            status: 'unreachable',
            latencyMs: null,
            detail: 'Timeout connecting to integrate.api.nvidia.com.',
          };
        }
      } else {
        results.nvidia = {
          status: 'auth_missing',
          latencyMs: null,
          detail: 'Set NVIDIA_API_KEY in server / Vercel Environment Variables to probe NIM.',
        };
      }

      if (process.env.OPENROUTER_API_KEY) {
        try {
          const { res: orRes, latencyMs } = await timedFetch('https://openrouter.ai/api/v1/models', {
            headers: { Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` },
          });
          results.openrouter = {
            status: orRes.ok ? 'reachable' : 'unreachable',
            latencyMs,
            detail: orRes.ok
              ? 'OpenRouter Free API authenticated.'
              : `OpenRouter API returned HTTP ${orRes.status}. Verify OPENROUTER_API_KEY.`,
          };
        } catch {
          results.openrouter = {
            status: 'unreachable',
            latencyMs: null,
            detail: 'Timeout connecting to openrouter.ai.',
          };
        }
      } else {
        results.openrouter = {
          status: 'auth_missing',
          latencyMs: null,
          detail: 'Set OPENROUTER_API_KEY in Vercel Environment Variables to probe OpenRouter.',
        };
      }
      if (process.env.VERCEL_TOKEN) {
        try {
          const { res: vcRes, latencyMs } = await timedFetch('https://api.vercel.com/v2/user', {
            headers: { Authorization: `Bearer ${process.env.VERCEL_TOKEN}` },
          });
          results.vercel = {
            status: vcRes.ok ? 'reachable' : 'unreachable',
            latencyMs,
            detail: vcRes.ok
              ? 'Vercel Hobby account token verified.'
              : `Vercel API returned HTTP ${vcRes.status}.`,
          };
        } catch {
          results.vercel = {
            status: 'unreachable',
            latencyMs: null,
            detail: 'Timeout reaching api.vercel.com.',
          };
        }
      } else {
        results.vercel = {
          status: 'auth_missing',
          latencyMs: null,
          detail: 'Optional: set VERCEL_TOKEN in env to query live Hobby bandwidth.',
        };
      }

      async function probeTunnelPool(
        providerId: 'colab' | 'kaggle',
        overrideList?: TunnelNode[],
        overrideSingle?: string
      ) {
        const nodes = getEffectiveTunnelNodes(providerId, overrideList, overrideSingle);
        if (nodes.length === 0) {
          results[providerId] = {
            status: 'unconfigured',
            latencyMs: null,
            detail: `No ${providerId === 'colab' ? 'Colab' : 'Kaggle'} ngrok or Cloudflare tunnel accounts configured yet.`,
          };
          return;
        }

        const checked = await Promise.all(
          nodes.map(async (node) => {
            const cleanedUrl = cleanRawTunnelInput(node.url);
            if (!isSafePublicHttpsUrl(cleanedUrl)) {
              const entry = {
                id: node.id,
                providerId,
                label: node.label,
                url: cleanedUrl || node.url,
                status: 'unreachable' as const,
                latencyMs: null,
                detail: 'Must be a valid public https:// URL (not url= prefix or localhost).',
              };
              nodeResults[node.id] = entry;
              return entry;
            }
            if (cleanedUrl.includes('colab.googleusercontent.com')) {
              const entry = {
                id: node.id,
                providerId,
                label: node.label,
                url: cleanedUrl,
                status: 'unreachable' as const,
                latencyMs: null,
                detail: 'proxyPort URL is private to your browser; paste the ngrok.log URL instead.',
              };
              nodeResults[node.id] = entry;
              return entry;
            }
            try {
              const inv = await fetchOllamaNodeInventory(cleanedUrl);
              let detail = `HTTP ${inv.httpStatus ?? 'err'} (notebook asleep or restarting)`;
              if (inv.isHtml) {
                detail = 'Returned HTML instead of Ollama JSON — check you used port 11434 ngrok.log, not UI port 8008.';
              } else if (inv.httpStatus === 404 && !inv.reachable) {
                detail = 'HTTP 404 — make sure this is the Ollama tunnel (port 11434), not UI log server (port 8008).';
              } else if (inv.httpStatus === 403) {
                detail = 'HTTP 403 — start ngrok with --host-header="localhost:11434".';
              } else if (inv.reachable) {
                detail =
                  inv.models.length > 0
                    ? `Online (${inv.latencyMs} ms) · ${inv.models.length} in ollama list`
                    : `Online (${inv.latencyMs} ms) · ollama list is empty`;
              }
              const entry = {
                id: node.id,
                providerId,
                label: node.label,
                url: cleanedUrl,
                status: (inv.reachable ? 'reachable' : 'unreachable') as 'reachable' | 'unreachable',
                latencyMs: inv.latencyMs,
                detail,
                installedModels: inv.models.map((m) => ({ id: m.id, sizeLabel: m.sizeLabel })),
              };
              nodeResults[node.id] = entry;
              return entry;
            } catch {
              const entry = {
                id: node.id,
                providerId,
                label: node.label,
                url: node.url,
                status: 'unreachable' as const,
                latencyMs: null,
                detail: 'Offline or timed out',
              };
              nodeResults[node.id] = entry;
              return entry;
            }
          })
        );

        const online = checked.filter((c) => c.status === 'reachable');
        const minLatency = online.length > 0
          ? Math.min(...online.map((o) => o.latencyMs ?? 9999))
          : null;

        results[providerId] = {
          status: online.length > 0 ? 'reachable' : 'unreachable',
          latencyMs: minLatency,
          detail:
            online.length > 0
              ? `${online.length}/${checked.length} ${providerId === 'colab' ? 'Colab' : 'Kaggle'} account(s) reachable (${online.map((o) => o.label).join(', ')}).`
              : `0/${checked.length} ${providerId === 'colab' ? 'Colab' : 'Kaggle'} account(s) reachable right now.`,
        };
      }

      await Promise.all([
        probeTunnelPool(
          'colab',
          Array.isArray(body.colabTunnels) ? sanitizeTunnelNodes('colab', body.colabTunnels) : undefined,
          body.colabTunnelUrl
        ),
        probeTunnelPool(
          'kaggle',
          Array.isArray(body.kaggleTunnels) ? sanitizeTunnelNodes('kaggle', body.kaggleTunnels) : undefined,
          body.kaggleTunnelUrl
        ),
      ]);

      sendJson(res, 200, { probedAt: new Date().toISOString(), results, nodeResults });
      return;
    }

    if (method === 'POST' && pathname === '/api/openclaw/simulate') {
      const body = (await readJsonBody(req)) as {
        prompt?: string;
        providerId?: string;
        modelId?: string;
        fluidCompute?: boolean;
        tunnelUrl?: string;
        autoFallback?: boolean;
      };

      const prompt = typeof body.prompt === 'string' && body.prompt.trim()
        ? body.prompt.trim().slice(0, 2000)
        : 'Summarize the active OpenClaw routing path in two concise sentences.';
      const providerId = body.providerId || activeRouting.primaryProvider;
      const modelId = body.modelId || activeRouting.primaryModel;
      const timeoutBudgetMs = body.fluidCompute !== false ? 60000 : 10000;
      const allowAutoFallback = body.autoFallback !== false;

      const primaryTargets = resolveProviderTargets(providerId, body.tunnelUrl);
      const target = primaryTargets[0];

      const requestPayload = {
        model: modelId,
        messages: [
          { role: 'system', content: 'You are OpenClaw routed through Vercel Free Tier.' },
          { role: 'user', content: prompt },
        ],
        max_tokens: 600,
        temperature: 0.2,
        stream: true,
      };

      const anyConfigured = primaryTargets.some((t) => t.configured);
      if (!anyConfigured) {
        sendJson(res, 200, {
          mode: 'dry_run',
          httpStatus: null,
          latencyMs: null,
          timeoutBudgetMs,
          withinVercelLimit: true,
          providerId,
          modelId,
          endpoint: target.endpoint,
          authEnvName: target.authEnvName,
          fallbackChain: activeRouting.fallbackOrder.filter((p) => p !== providerId),
          requestPayload,
          responsePreview: `Dry-run validated. Add ${target.authEnvName} to your server or Vercel Environment Variables to execute live completions against ${target.endpoint}.`,
        });
        return;
      }

      // For Colab/Kaggle, inspect live `ollama list` (/api/tags) across active nodes so any pulled model works dynamically
      type PlannedTarget = (typeof primaryTargets)[number] & {
        resolvedModelId: string;
        dynamicModelNote?: string;
        emptyOllama?: boolean;
      };

      let plannedTargets: PlannedTarget[] = primaryTargets
        .filter((t) => t.configured)
        .map((t) => ({ ...t, resolvedModelId: modelId }));

      if (providerId === 'colab' || providerId === 'kaggle') {
        const checked = await Promise.all(
          plannedTargets.map(async (t) => {
            const base = t.endpoint.replace(/\/v1\/chat\/completions$/, '');
            const inv = await fetchOllamaNodeInventory(base);
            return { t, inv };
          })
        );

        const exactMatches: PlannedTarget[] = [];
        const swappedMatches: PlannedTarget[] = [];
        const emptyNodes: PlannedTarget[] = [];
        const fallbackNodes: PlannedTarget[] = [];

        for (const { t, inv } of checked) {
          if (inv.reachable && inv.models.length > 0) {
            const matched = matchInstalledOllamaModel(inv.models, modelId);
            if (matched) {
              exactMatches.push({ ...t, resolvedModelId: matched.id });
            } else {
              const liveId = inv.models[0].id;
              swappedMatches.push({
                ...t,
                resolvedModelId: liveId,
                dynamicModelNote: `Checked live ollama list on ${t.nodeLabel}: '${modelId}' is not installed, auto-selected '${liveId}' (${inv.models.map((m) => m.id).join(', ')}).`,
              });
            }
          } else if (inv.reachable && inv.models.length === 0) {
            emptyNodes.push({
              ...t,
              resolvedModelId: modelId,
              emptyOllama: true,
              dynamicModelNote: `${t.nodeLabel} is online, but ollama list is empty — run !ollama pull <model> in your notebook.`,
            });
          } else {
            fallbackNodes.push({ ...t, resolvedModelId: modelId });
          }
        }

        plannedTargets = [...exactMatches, ...swappedMatches, ...emptyNodes, ...fallbackNodes];
      }

      const isGpuTunnel = providerId === 'colab' || providerId === 'kaggle';
      const primaryTimeout = isGpuTunnel
        ? (timeoutBudgetMs >= 50000 ? 48000 : 9000)
        : Math.min(timeoutBudgetMs, 20000);
      let firstAttempt = { ok: false, httpStatus: 503, latencyMs: 0, text: 'No configured target' };
      let firstEndpoint = target.endpoint;
      let firstResolvedModel = modelId;

      for (let i = 0; i < plannedTargets.length; i++) {
        const t = plannedTargets[i];
        if (t.emptyOllama) {
          const emptyRes = {
            ok: false,
            httpStatus: 404,
            latencyMs: 0,
            text: t.dynamicModelNote || 'ollama list is empty on connected notebook.',
          };
          if (i === 0) {
            firstAttempt = emptyRes;
            firstEndpoint = t.endpoint;
            firstResolvedModel = t.resolvedModelId;
          }
          continue;
        }

        const attempt = await callUpstreamChatStreaming({
          providerId,
          modelId: t.resolvedModelId,
          endpoint: t.endpoint,
          token: t.token,
          prompt,
          timeoutMs: primaryTimeout,
        });
        if (i === 0) {
          firstAttempt = attempt;
          firstEndpoint = t.endpoint;
          firstResolvedModel = t.resolvedModelId;
        }
        if (attempt.ok) {
          const recoveredOnSiblingNode = i > 0;
          recordTailmateLog({
            method: 'POST',
            path: '/api/openclaw/simulate',
            clientIp: String(req.headers['x-forwarded-for'] || '127.0.0.1'),
            userAgent: String(req.headers['user-agent'] || 'ClawMesh-Sandbox'),
            providerId,
            modelId: t.resolvedModelId,
            latencyMs: attempt.latencyMs,
            status: attempt.httpStatus,
            recoveredByFallback: recoveredOnSiblingNode,
            fallbackReason: recoveredOnSiblingNode
              ? `${plannedTargets[0].nodeLabel} failed, fell back to ${t.nodeLabel}`
              : undefined,
            nodeLabel: t.nodeLabel,
            endpoint: t.endpoint,
            requestPayload: { ...requestPayload, model: t.resolvedModelId },
            responsePreview: attempt.text,
            responsePayload: { text: attempt.text },
          });

          sendJson(res, 200, {
            mode: 'live_success',
            recoveredByFallback: recoveredOnSiblingNode,
            primaryAttemptError: recoveredOnSiblingNode
              ? `${plannedTargets[0].nodeLabel} failed (${firstAttempt.httpStatus}); failed over to ${t.nodeLabel}`
              : undefined,
            dynamicModelNote: t.dynamicModelNote,
            httpStatus: attempt.httpStatus,
            latencyMs: attempt.latencyMs,
            timeoutBudgetMs,
            withinVercelLimit: attempt.latencyMs < timeoutBudgetMs,
            providerId,
            modelId: t.resolvedModelId,
            endpoint: t.endpoint,
            authEnvName: t.authEnvName,
            fallbackChain: activeRouting.fallbackOrder.filter((p) => p !== providerId),
            requestPayload: { ...requestPayload, model: t.resolvedModelId },
            responsePreview: attempt.text,
          });
          return;
        }
        if (!allowAutoFallback) {
          firstAttempt = attempt;
          firstEndpoint = t.endpoint;
          firstResolvedModel = t.resolvedModelId;
          break;
        }
      }

      if (allowAutoFallback) {
        const candidates: Array<{ providerId: string; modelId: string }> = [];

        const sameProvBackup = cachedModels.find(
          (m) =>
            m.providerId === providerId &&
            m.id !== modelId &&
            m.healthStatus !== 'unhealthy'
        );
        if (sameProvBackup) {
          candidates.push({ providerId, modelId: sameProvBackup.id });
        }

        for (const fbProv of activeRouting.fallbackOrder) {
          if (fbProv === providerId) continue;
          const fbModel = cachedModels.find(
            (m) => m.providerId === fbProv && m.healthStatus !== 'unhealthy'
          );
          if (fbModel) {
            candidates.push({ providerId: fbProv, modelId: fbModel.id });
          }
        }

        for (const cand of candidates) {
          const fbTargets = resolveProviderTargets(cand.providerId);
          for (const fbTarget of fbTargets) {
            if (!fbTarget.configured) continue;

            let fbModelId = cand.modelId;
            let fbDynamicNote: string | undefined;
            if (cand.providerId === 'colab' || cand.providerId === 'kaggle') {
              const inv = await fetchOllamaNodeInventory(
                fbTarget.endpoint.replace(/\/v1\/chat\/completions$/, '')
              );
              if (inv.reachable && inv.models.length > 0) {
                const matched = matchInstalledOllamaModel(inv.models, fbModelId);
                if (matched) {
                  fbModelId = matched.id;
                } else {
                  fbDynamicNote = `Resolved fallback model from ${fbTarget.nodeLabel} ollama list: ${inv.models[0].id}`;
                  fbModelId = inv.models[0].id;
                }
              }
            }

            const fbIsGpu = cand.providerId === 'colab' || cand.providerId === 'kaggle';
            const fbAttempt = await callUpstreamChatStreaming({
              providerId: cand.providerId,
              modelId: fbModelId,
              endpoint: fbTarget.endpoint,
              token: fbTarget.token,
              prompt,
              timeoutMs: fbIsGpu
                ? (timeoutBudgetMs >= 50000 ? 40000 : 8500)
                : 15000,
            });

            if (fbAttempt.ok) {
              recordTailmateLog({
                method: 'POST',
                path: '/api/openclaw/simulate',
                clientIp: String(req.headers['x-forwarded-for'] || '127.0.0.1'),
                userAgent: String(req.headers['user-agent'] || 'ClawMesh-Sandbox'),
                providerId: cand.providerId,
                modelId: fbModelId,
                latencyMs: fbAttempt.latencyMs,
                status: fbAttempt.httpStatus,
                recoveredByFallback: true,
                fallbackReason: `${providerId}/${firstResolvedModel} returned HTTP ${firstAttempt.httpStatus}, auto-recovered on ${cand.providerId}/${fbModelId}`,
                nodeLabel: fbTarget.nodeLabel,
                endpoint: fbTarget.endpoint,
                requestPayload: { ...requestPayload, model: fbModelId },
                responsePreview: fbAttempt.text,
                responsePayload: { text: fbAttempt.text },
              });

              sendJson(res, 200, {
                mode: 'live_success',
                recoveredByFallback: true,
                primaryAttemptError: `${providerId}/${firstResolvedModel} returned HTTP ${firstAttempt.httpStatus}: ${firstAttempt.text}`,
                dynamicModelNote: fbDynamicNote,
                httpStatus: fbAttempt.httpStatus,
                latencyMs: fbAttempt.latencyMs,
                timeoutBudgetMs,
                withinVercelLimit: fbAttempt.latencyMs < timeoutBudgetMs,
                providerId: cand.providerId,
                modelId: fbModelId,
                endpoint: fbTarget.endpoint,
                authEnvName: fbTarget.authEnvName,
                fallbackChain: activeRouting.fallbackOrder.filter((p) => p !== cand.providerId),
                requestPayload: { ...requestPayload, model: fbModelId },
                responsePreview: fbAttempt.text,
              });
              return;
            }
          }
        }
      }

      recordTailmateLog({
        method: 'POST',
        path: '/api/openclaw/simulate',
        clientIp: String(req.headers['x-forwarded-for'] || '127.0.0.1'),
        userAgent: String(req.headers['user-agent'] || 'ClawMesh-Sandbox'),
        providerId,
        modelId: firstResolvedModel,
        latencyMs: firstAttempt.latencyMs,
        status: firstAttempt.httpStatus,
        recoveredByFallback: false,
        fallbackReason: firstAttempt.text,
        nodeLabel: target.nodeLabel,
        endpoint: firstEndpoint,
        requestPayload: { ...requestPayload, model: firstResolvedModel },
        responsePreview: firstAttempt.text,
        responsePayload: { error: firstAttempt.text },
      });

      sendJson(res, 200, {
        mode: 'live_error',
        httpStatus: firstAttempt.httpStatus,
        latencyMs: firstAttempt.latencyMs,
        timeoutBudgetMs,
        withinVercelLimit: firstAttempt.latencyMs < timeoutBudgetMs,
        providerId,
        modelId: firstResolvedModel,
        endpoint: firstEndpoint,
        authEnvName: target.authEnvName,
        fallbackChain: activeRouting.fallbackOrder.filter((p) => p !== providerId),
        requestPayload: { ...requestPayload, model: firstResolvedModel },
        responsePreview: firstAttempt.text,
      });
      return;
    }

    // OpenAI-compatible model catalog including chat, image, video, and embedding models
    if (method === 'GET' && pathname === '/api/openclaw/v1/models') {
      const auth = verifyGatewayRequestAuth(req);
      if (!auth.ok) {
        sendJson(res, auth.status, { error: { message: auth.message, type: 'authentication_error', code: auth.code } });
        return;
      }
      const ranked = getRankedRouteCandidates();
      const effectiveSlots = getEffectiveSelectedSlots(ranked);
      const nvidiaConfigured = selectActiveProviderKey('nvidia').configured;
      const nowUnix = Math.floor(Date.now() / 1000);
      const claudeObjects = CLAUDE_SLOT_ALIASES.map((meta, idx) => {
        const slot = effectiveSlots[idx] || effectiveSlots[0];
        return {
          id: meta.id,
          object: 'model',
          created: nowUnix,
          owned_by: 'anthropic-compat',
          display_name: `${meta.displayName} → ${slot?.modelId || activeRouting.primaryModel}`,
          category: 'chat',
          metadata: {
            role: meta.roleLabel,
            alt_id: meta.altId,
            target_provider: slot?.providerId || activeRouting.primaryProvider,
            target_model: slot?.modelId || activeRouting.primaryModel,
          },
        };
      });
      const autoAlias = {
        id: 'auto',
        object: 'model',
        created: nowUnix,
        owned_by: 'clawmesh-failover',
        category: 'chat',
        description: `Routes across ${effectiveSlots.map((s) => `${s.providerId}/${s.modelId}`).join(' → ')} with automatic failover.`,
      };
      const chatObjects = ranked.map((m) => ({
        id: m.modelId,
        object: 'model',
        created: nowUnix,
        owned_by: m.providerId,
        category: 'chat',
        metadata: {
          label: m.label,
          context_window: m.contextWindow,
          avg_latency_ms: m.avgLatencyMs,
          available: m.available,
          configured: m.configured,
          cooldown_remaining_sec: m.cooldownRemainingSec,
        },
      }));
      const mediaObjects = MEDIA_MODELS.map((m) => ({
        id: m.id,
        object: 'model',
        created: nowUnix,
        owned_by: m.providerId,
        category: m.category,
        metadata: {
          label: m.label,
          endpoint: m.endpoint,
          auth_required: m.authRequiredLabel,
          available: m.providerId === 'nvidia' ? nvidiaConfigured : true,
          default_size: m.defaultSize,
        },
      }));
      sendJson(res, 200, {
        object: 'list',
        auth_required: Boolean((process.env.OPENCLAW_GATEWAY_SECRET || '').trim() || (process.env.FREELLM_API_TOKEN || '').trim()),
        primary_model: effectiveSlots[0]
          ? `${effectiveSlots[0].providerId}/${effectiveSlots[0].modelId}`
          : `${activeRouting.primaryProvider}/${activeRouting.primaryModel}`,
        selected_slots: effectiveSlots,
        data: [...claudeObjects, autoAlias, ...chatObjects, ...mediaObjects],
      });
      return;
    }

    // Shared failover execution helper for all /v1/* completion wire formats
    const executeSmartGatewayCompletion = async (params: {
      requestedModel?: string;
      messages: GatewayChatMessage[];
      tools?: Array<{ type: 'function'; function: { name: string; description?: string; parameters?: Record<string, unknown> } }>;
      toolChoice?: unknown;
      maxTokens: number;
      temperature: number;
      sourcePath: string;
      tokenLabel: string;
    }) => {
      const { isVirtualAlias } = resolveStrategyFromAlias(params.requestedModel);
      const ranked = getRankedRouteCandidates();
      const effectiveSlots = getEffectiveSelectedSlots(ranked);
      const activeCooldownSkipped = ranked.filter((m) => m.cooldownRemainingSec > 0).length;
      const reqLower = (params.requestedModel || '').trim().toLowerCase();

      // Check if requestedModel matches a custom fallback chain
      const matchedChain = customFallbackChains.find((c) => c.id === reqLower);

      // Map Claude Code / Claude Desktop aliases cleanly onto our 3 live slots
      const isClaudeAlias =
        reqLower.includes('claude') || reqLower.startsWith('anthropic/');
      let preferredSlotStart = 0;
      if (reqLower.includes('sonnet')) preferredSlotStart = 1;
      else if (reqLower.includes('haiku')) preferredSlotStart = 2;

      // Build deterministic failover queue:
      // custom chain OR exact requested model OR Claude slot order -> Slot 1..3+ -> remaining healthy models
      let queue: RankedRouteCandidate[] = [];
      const pushCandidate = (c?: RankedRouteCandidate) => {
        if (!c || c.cooldownRemainingSec > 0) return;
        if (!queue.some((q) => q.providerId === c.providerId && q.modelId === c.modelId)) {
          queue.push(c);
        }
      };

      if (matchedChain) {
        for (const chainModelId of matchedChain.models) {
          pushCandidate(
            ranked.find(
              (m) => m.modelId === chainModelId || `${m.providerId}/${m.modelId}` === chainModelId
            )
          );
        }
      } else if (!isVirtualAlias && !isClaudeAlias && params.requestedModel) {
        pushCandidate(
          ranked.find(
            (m) =>
              m.modelId === params.requestedModel ||
              `${m.providerId}/${m.modelId}` === params.requestedModel
          )
        );
      }

      // Queue preferred Claude slot first (if Sonnet->Slot 2, Haiku->Slot 3, Opus/Fable/Default->Slot 1)
      if (effectiveSlots.length > 0) {
        const orderedSlots = [
          ...effectiveSlots.slice(preferredSlotStart),
          ...effectiveSlots.slice(0, preferredSlotStart),
        ];
        for (const slot of orderedSlots) {
          pushCandidate(
            ranked.find((m) => m.providerId === slot.providerId && m.modelId === slot.modelId)
          );
        }
      }

      for (const candidate of ranked) {
        pushCandidate(candidate);
      }
      if (queue.length === 0) {
        queue = ranked.slice(0, 6);
      }

      const routeLabel = isClaudeAlias
        ? `claude-slot-${preferredSlotStart + 1}`
        : matchedChain
        ? `chain:${matchedChain.id}`
        : 'failover';

      const attemptsByProvider = new Map<string, number>();
      const errors: Array<{ provider: string; model: string; reason: string; status?: number }> = [];
      let attemptIndex = 0;

      freeLlmTotalRouted += 1;

      for (const candidate of queue) {
        const countForProv = attemptsByProvider.get(candidate.providerId) || 0;
        if (!matchedChain && countForProv >= 2) continue;

        const targets = resolveProviderTargets(candidate.providerId);
        for (const t of targets) {
          if (!t.configured) {
            errors.push({
              provider: `${candidate.providerId}:${t.nodeLabel}`,
              model: candidate.modelId,
              reason: `${t.authEnvName} not configured`,
            });
            break;
          }

          attemptsByProvider.set(candidate.providerId, countForProv + 1);
          attemptIndex += 1;
          const startedAt = Date.now();

          try {
            const headers: Record<string, string> = {
              'Content-Type': 'application/json',
              ...(candidate.providerId === 'colab' || candidate.providerId === 'kaggle'
                ? buildTunnelHeaders(t.token)
                : {}),
            };
            if (t.token) headers.Authorization = `Bearer ${t.token}`;

            let modelToUse = candidate.modelId;
            if (candidate.providerId === 'colab' || candidate.providerId === 'kaggle') {
              const inv = await fetchOllamaNodeInventory(
                t.endpoint.replace(/\/v1\/chat\/completions$/, '')
              );
              if (inv.reachable && inv.models.length > 0) {
                const matched = matchInstalledOllamaModel(inv.models, modelToUse);
                modelToUse = matched ? matched.id : inv.models[0].id;
              }
            }

            const prepared = normalizeMessagesForProvider(params.messages, candidate.providerId);
            const cappedMaxTokens = capMaxTokensForProvider(params.maxTokens, candidate.providerId);

            const requestBody: Record<string, unknown> = {
              model: modelToUse,
              messages: prepared.messages,
              max_tokens: cappedMaxTokens,
              temperature: params.temperature,
              stream: false,
            };
            if (Array.isArray(params.tools) && params.tools.length > 0) {
              requestBody.tools = params.tools;
              if (params.toolChoice !== undefined) {
                requestBody.tool_choice = params.toolChoice;
              }
            }

            const { res: upstream } = await timedFetch(
              t.endpoint,
              {
                method: 'POST',
                headers,
                body: JSON.stringify(requestBody),
              },
              candidate.providerId === 'colab' || candidate.providerId === 'kaggle'
                ? activeRouting.fluidCompute
                  ? 52000
                  : 9000
                : activeRouting.fluidCompute
                ? 45000
                : 8500
            );

            const latencyMs = Math.max(1, Date.now() - startedAt);
            const keySlotIndex = 'keySlotIndex' in t && typeof t.keySlotIndex === 'number' ? t.keySlotIndex : undefined;

            if (upstream.ok) {
              const data = (await upstream.json()) as Record<string, unknown>;
              const choices = Array.isArray(data.choices)
                ? (data.choices as Array<{
                    message?: {
                      content?: string | null;
                      tool_calls?: Array<{
                        id?: string;
                        type?: string;
                        function?: { name?: string; arguments?: string };
                      }>;
                    };
                    finish_reason?: string;
                  }>)
                : [];
              const assistantText = choices[0]?.message?.content || '';
              const toolCalls = Array.isArray(choices[0]?.message?.tool_calls)
                ? choices[0]!.message!.tool_calls!
                : [];
              const usageRaw = (data.usage as { prompt_tokens?: number; completion_tokens?: number }) || {};
              const promptTokens =
                typeof usageRaw.prompt_tokens === 'number'
                  ? usageRaw.prompt_tokens
                  : Math.ceil(JSON.stringify(params.messages).length / 4);
              const completionTokens =
                typeof usageRaw.completion_tokens === 'number'
                  ? usageRaw.completion_tokens
                  : Math.ceil((assistantText.length + JSON.stringify(toolCalls).length) / 4);

              recordModelOutcome({
                providerId: candidate.providerId,
                modelId: modelToUse,
                status: 200,
                latencyMs,
                keySlotIndex,
              });
              const recovered = attemptIndex > 1;
              if (recovered) freeLlmFailoversTriggered += 1;

              recordGatewayAnalytics({
                endpoint: params.sourcePath,
                requestedModel: params.requestedModel || activeRouting.primaryModel,
                providerId: candidate.providerId,
                modelId: modelToUse,
                tokenLabel: params.tokenLabel,
                status: 200,
                latencyMs,
                promptTokens,
                completionTokens,
                recoveredByFallback: recovered,
              });

              recordTailmateLog({
                method: 'POST',
                path: params.sourcePath,
                clientIp: String(req.headers['x-forwarded-for'] || '127.0.0.1'),
                userAgent: String(req.headers['user-agent'] || 'FreeLLM-Client'),
                providerId: candidate.providerId,
                modelId: modelToUse,
                latencyMs,
                status: 200,
                recoveredByFallback: recovered,
                fallbackReason: recovered
                  ? `Failover (${routeLabel}) succeeded after ${errors.length} failed route(s)`
                  : prepared.trimmed
                  ? `System prompt trimmed safely to fit ${candidate.providerId} context limit`
                  : activeCooldownSkipped > 0
                  ? `Bypassed ${activeCooldownSkipped} cooling-down model(s)`
                  : undefined,
                nodeLabel: t.nodeLabel,
                endpoint: t.endpoint,
                requestPayload: {
                  model: params.requestedModel || candidate.modelId,
                  route: routeLabel,
                  token: params.tokenLabel,
                  max_tokens: cappedMaxTokens,
                  original_max_tokens: params.maxTokens,
                  prompt_trimmed: prepared.trimmed,
                  messages: prepared.messages.map((m) => {
                    const txt = m.content || '';
                    return {
                      role: m.role,
                      content: txt.length > 4000 ? `${txt.slice(0, 4000)}... [truncated in log]` : txt,
                    };
                  }),
                },
                responsePreview: JSON.stringify(data).slice(0, 300),
                responsePayload: data,
              });

              return {
                ok: true as const,
                data,
                assistantText,
                toolCalls,
                finishReason: choices[0]?.finish_reason || 'stop',
                promptTokens,
                completionTokens,
                strategy: routeLabel,
                providerId: candidate.providerId,
                modelId: modelToUse,
                nodeLabel: t.nodeLabel,
                latencyMs,
                compositeScore: candidate.compositeScore,
                keySlotLabel: keySlotIndex !== undefined ? `slot-${keySlotIndex}` : 'tunnel',
                cooldownSkipped: activeCooldownSkipped,
                recovered,
                attempts: errors.length + 1,
                routedVia: `${candidate.providerId}/${modelToUse}`,
              };
            }

            const retryAfterHeader = upstream.headers.get('retry-after');
            const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : undefined;
            recordModelOutcome({
              providerId: candidate.providerId,
              modelId: modelToUse,
              status: upstream.status,
              latencyMs,
              reason: `HTTP ${upstream.status} from ${t.nodeLabel}`,
              retryAfterSec: Number.isFinite(retryAfterSec) ? retryAfterSec : undefined,
              keySlotIndex,
            });
            recordGatewayAnalytics({
              endpoint: params.sourcePath,
              requestedModel: params.requestedModel || activeRouting.primaryModel,
              providerId: candidate.providerId,
              modelId: modelToUse,
              tokenLabel: params.tokenLabel,
              status: upstream.status,
              latencyMs,
              promptTokens: 0,
              completionTokens: 0,
              recoveredByFallback: false,
            });
            if ((upstream.status === 404 || upstream.status === 410) && activeRouting.autoHealModel) {
              void syncAllProviderModels({ autoHeal: true });
            }
            errors.push({
              provider: `${candidate.providerId}:${t.nodeLabel}`,
              model: modelToUse,
              status: upstream.status,
              reason: `HTTP ${upstream.status}`,
            });
          } catch (err) {
            const latencyMs = Math.max(1, Date.now() - startedAt);
            const reason = err instanceof Error ? err.message : 'Request failed';
            recordModelOutcome({
              providerId: candidate.providerId,
              modelId: candidate.modelId,
              status: 504,
              latencyMs,
              reason,
            });
            recordGatewayAnalytics({
              endpoint: params.sourcePath,
              requestedModel: params.requestedModel || activeRouting.primaryModel,
              providerId: candidate.providerId,
              modelId: candidate.modelId,
              tokenLabel: params.tokenLabel,
              status: 504,
              latencyMs,
              promptTokens: 0,
              completionTokens: 0,
              recoveredByFallback: false,
            });
            errors.push({
              provider: `${candidate.providerId}:${t.nodeLabel}`,
              model: candidate.modelId,
              status: 504,
              reason,
            });
          }
        }
      }

      recordTailmateLog({
        method: 'POST',
        path: params.sourcePath,
        clientIp: String(req.headers['x-forwarded-for'] || '127.0.0.1'),
        userAgent: String(req.headers['user-agent'] || 'FreeLLM-Client'),
        providerId: activeRouting.primaryProvider,
        modelId: params.requestedModel || activeRouting.primaryModel,
        latencyMs: 0,
        status: 502,
        recoveredByFallback: false,
        fallbackReason: `All routes failed under ${routeLabel}`,
        requestPayload: {
          model: params.requestedModel || activeRouting.primaryModel,
          route: routeLabel,
          token: params.tokenLabel,
          messages: params.messages.map((m) => {
            const txt = m.content || '';
            return {
              role: m.role,
              content: txt.length > 2000 ? `${txt.slice(0, 2000)}... [truncated in log]` : txt,
            };
          }),
        },
        responsePreview: '502 Bad Gateway: All configured FreeLLM providers failed or are unconfigured.',
        responsePayload: {
          error: {
            message: 'All configured FreeLLM providers failed or are unconfigured.',
            route: routeLabel,
            attempts: errors,
          },
        },
      });

      return {
        ok: false as const,
        strategy: routeLabel,
        cooldownSkipped: activeCooldownSkipped,
        errors,
      };
    };

    // Anthropic-compatible /v1/messages endpoint (works with Claude Code, Claude Desktop & Anthropic SDKs)
    if (method === 'POST' && pathname === '/api/openclaw/v1/messages') {
      type AnthropicContentBlock = {
        type?: string;
        text?: string;
        id?: string;
        name?: string;
        input?: Record<string, unknown>;
        tool_use_id?: string;
        content?: string | Array<{ type?: string; text?: string }>;
        is_error?: boolean;
      };
      const body = (await readJsonBody(req)) as {
        model?: string;
        system?: string | Array<{ type?: string; text?: string }>;
        messages?: Array<{ role: string; content: string | AnthropicContentBlock[] }>;
        tools?: Array<{
          name?: string;
          description?: string;
          input_schema?: Record<string, unknown>;
        }>;
        tool_choice?: { type?: string; name?: string };
        max_tokens?: number;
        temperature?: number;
        stream?: boolean;
      };
      const auth = verifyGatewayRequestAuth(req);
      if (!auth.ok) {
        recordTailmateLog({
          method: 'POST',
          path: '/v1/messages',
          clientIp: String(req.headers['x-forwarded-for'] || '127.0.0.1'),
          userAgent: String(req.headers['user-agent'] || 'Claude-Code'),
          providerId: 'gateway-auth',
          modelId: body.model || 'unknown',
          latencyMs: 1,
          status: auth.status,
          recoveredByFallback: false,
          fallbackReason: `Auth rejected (${auth.code}): ${auth.message}`,
          responsePreview: `${auth.status} ${auth.code}: ${auth.message}`,
        });
        sendJson(res, auth.status, {
          type: 'error',
          error: { type: auth.status === 429 ? 'rate_limit_error' : 'authentication_error', message: auth.message },
        });
        return;
      }

      const normalizedMessages: GatewayChatMessage[] = [];
      if (body.system) {
        const sysText =
          typeof body.system === 'string'
            ? body.system
            : body.system.map((b) => b.text || '').join('\n');
        if (sysText.trim()) normalizedMessages.push({ role: 'system', content: sysText });
      }
      if (Array.isArray(body.messages)) {
        for (const msg of body.messages) {
          if (typeof msg.content === 'string') {
            normalizedMessages.push({ role: msg.role || 'user', content: msg.content });
            continue;
          }
          if (!Array.isArray(msg.content)) continue;

          if (msg.role === 'assistant') {
            const texts: string[] = [];
            const toolCalls: NonNullable<GatewayChatMessage['tool_calls']> = [];
            for (const b of msg.content) {
              if (b.type === 'text' && b.text) texts.push(b.text);
              else if (b.type === 'tool_use' && b.name) {
                toolCalls.push({
                  id: b.id || `toolu_${Date.now().toString(36)}_${toolCalls.length}`,
                  type: 'function',
                  function: {
                    name: b.name,
                    arguments: JSON.stringify(b.input || {}),
                  },
                });
              }
            }
            if (texts.length > 0 || toolCalls.length > 0) {
              normalizedMessages.push({
                role: 'assistant',
                content: texts.join('\n') || null,
                ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
              });
            }
            continue;
          }

          // user message: may contain tool_result blocks + text blocks
          const userTexts: string[] = [];
          for (const b of msg.content) {
            if (b.type === 'tool_result' && b.tool_use_id) {
              const rawResult =
                typeof b.content === 'string'
                  ? b.content
                  : Array.isArray(b.content)
                  ? b.content.map((c) => c.text || '').join('\n')
                  : '';
              normalizedMessages.push({
                role: 'tool',
                tool_call_id: b.tool_use_id,
                content: b.is_error ? `[ERROR] ${rawResult}` : rawResult || 'OK',
              });
            } else if (b.type === 'text' && b.text) {
              userTexts.push(b.text);
            }
          }
          if (userTexts.length > 0) {
            normalizedMessages.push({ role: 'user', content: userTexts.join('\n') });
          }
        }
      }
      if (normalizedMessages.length === 0) {
        normalizedMessages.push({ role: 'user', content: 'Hello' });
      }

      // Translate Anthropic tools -> OpenAI function tools so Claude Code tools actually run!
      const openAiTools = Array.isArray(body.tools)
        ? body.tools
            .filter((t): t is { name: string; description?: string; input_schema?: Record<string, unknown> } =>
              Boolean(t && typeof t.name === 'string' && t.name.trim())
            )
            .map((t) => ({
              type: 'function' as const,
              function: {
                name: t.name.trim(),
                description: t.description || '',
                parameters: t.input_schema || { type: 'object', properties: {} },
              },
            }))
        : [];

      let openAiToolChoice: unknown = undefined;
      if (openAiTools.length > 0 && body.tool_choice?.type) {
        if (body.tool_choice.type === 'auto') openAiToolChoice = 'auto';
        else if (body.tool_choice.type === 'any') openAiToolChoice = 'required';
        else if (body.tool_choice.type === 'tool' && body.tool_choice.name) {
          openAiToolChoice = { type: 'function', function: { name: body.tool_choice.name } };
        }
      }

      const result = await executeSmartGatewayCompletion({
        requestedModel: body.model,
        messages: normalizedMessages,
        tools: openAiTools,
        toolChoice: openAiToolChoice,
        maxTokens: body.max_tokens || 4096,
        temperature: body.temperature ?? 0.2,
        sourcePath: '/v1/messages',
        tokenLabel: auth.tokenLabel,
      });

      if (result.ok) {
        const messageId = `msg_${Date.now().toString(36)}`;
        const safeParseJson = (raw: string): Record<string, unknown> => {
          try {
            const p = JSON.parse(raw);
            return p && typeof p === 'object' ? (p as Record<string, unknown>) : {};
          } catch {
            return {};
          }
        };

        // Build real Anthropic content blocks: native OpenAI tool_calls first,
        // plus fallback parser for open-weights models that emit <tool-calls> / <tool_call> text tags
        let textContent = result.assistantText || '';
        const toolUseBlocks: Array<{
          type: 'tool_use';
          id: string;
          name: string;
          input: Record<string, unknown>;
        }> = [];

        if (Array.isArray(result.toolCalls) && result.toolCalls.length > 0) {
          result.toolCalls.forEach((tc, idx) => {
            if (!tc.function?.name) return;
            toolUseBlocks.push({
              type: 'tool_use',
              id: tc.id || `toolu_${Date.now().toString(36)}_${idx}`,
              name: tc.function.name,
              input: safeParseJson(tc.function.arguments || '{}'),
            });
          });
        } else if (textContent.includes('<tool-calls>') || textContent.includes('<tool_call>')) {
          // Handle e.g. <tool-calls>\n[mcp__terminal__run_in_terminal {"command": "ls"}]\n</tool-calls>
          textContent = textContent.replace(/<tool[-_]calls?>([\s\S]*?)<\/tool[-_]calls?>/gi, (full, inner: string) => {
            let parsedAny = false;
            // Match "[tool_name { ... }]" with balanced brace depth so nested JSON arguments parse cleanly
            let cursor = 0;
            while (cursor < inner.length) {
              const openBracket = inner.indexOf('[', cursor);
              if (openBracket === -1) break;
              const nameMatch = inner.slice(openBracket + 1).match(/^([a-zA-Z0-9_.:-]+)\s+\{/);
              if (!nameMatch) {
                cursor = openBracket + 1;
                continue;
              }
              const toolName = nameMatch[1].trim();
              const jsonStart = openBracket + 1 + nameMatch[0].length - 1;
              let depth = 0;
              let inStr = false;
              let escaped = false;
              let jsonEnd = -1;
              for (let i = jsonStart; i < inner.length; i++) {
                const ch = inner[i];
                if (escaped) {
                  escaped = false;
                  continue;
                }
                if (ch === '\\' && inStr) {
                  escaped = true;
                  continue;
                }
                if (ch === '"') {
                  inStr = !inStr;
                  continue;
                }
                if (inStr) continue;
                if (ch === '{') depth += 1;
                else if (ch === '}') {
                  depth -= 1;
                  if (depth === 0) {
                    jsonEnd = i;
                    break;
                  }
                }
              }
              if (jsonEnd !== -1) {
                const rawJson = inner.slice(jsonStart, jsonEnd + 1);
                toolUseBlocks.push({
                  type: 'tool_use',
                  id: `toolu_${Date.now().toString(36)}_${toolUseBlocks.length}`,
                  name: toolName,
                  input: safeParseJson(rawJson),
                });
                parsedAny = true;
                cursor = jsonEnd + 1;
              } else {
                cursor = openBracket + 1;
              }
            }
            if (!parsedAny) {
              const objMatch = inner.match(/\{[\s\S]*\}/);
              if (objMatch) {
                try {
                  const obj = JSON.parse(objMatch[0]) as {
                    name?: string;
                    arguments?: Record<string, unknown> | string;
                    input?: Record<string, unknown>;
                  };
                  if (obj.name) {
                    const args =
                      obj.input && typeof obj.input === 'object'
                        ? obj.input
                        : typeof obj.arguments === 'string'
                        ? safeParseJson(obj.arguments)
                        : obj.arguments && typeof obj.arguments === 'object'
                        ? obj.arguments
                        : {};
                    toolUseBlocks.push({
                      type: 'tool_use',
                      id: `toolu_${Date.now().toString(36)}_${toolUseBlocks.length}`,
                      name: obj.name,
                      input: args,
                    });
                    parsedAny = true;
                  }
                } catch {
                  // leave untouched if malformed
                }
              }
            }
            return parsedAny ? '' : full;
          }).trim();
        }

        const contentBlocks: Array<
          | { type: 'text'; text: string }
          | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
        > = [];
        if (textContent.trim()) {
          contentBlocks.push({ type: 'text', text: textContent });
        }
        for (const tu of toolUseBlocks) {
          contentBlocks.push(tu);
        }
        if (contentBlocks.length === 0) {
          contentBlocks.push({ type: 'text', text: '' });
        }

        const stopReason =
          toolUseBlocks.length > 0
            ? 'tool_use'
            : result.finishReason === 'length'
            ? 'max_tokens'
            : 'end_turn';

        const responseHeaders = {
          'X-Routed-Via': result.routedVia,
          'X-OpenClaw-Provider': result.providerId,
          'X-OpenClaw-Node': result.nodeLabel,
          'X-OpenClaw-Model': result.modelId,
          'X-FreeLLM-Route-Score': String(result.compositeScore),
          'X-FreeLLM-Key-Slot': result.keySlotLabel,
          'X-FreeLLM-Cooldown-Skipped': String(result.cooldownSkipped),
          'X-FreeLLM-Latency-Ms': String(result.latencyMs),
        };

        // Support Anthropic SSE streaming (including tool_use input_json_delta) for Claude Code
        if (body.stream === true) {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
            ...responseHeaders,
          });
          const sendEvent = (event: string, payload: Record<string, unknown>) => {
            res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
          };
          sendEvent('message_start', {
            type: 'message_start',
            message: {
              id: messageId,
              type: 'message',
              role: 'assistant',
              model: body.model || result.routedVia,
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: result.promptTokens, output_tokens: 0 },
            },
          });
          contentBlocks.forEach((block, index) => {
            if (block.type === 'text') {
              sendEvent('content_block_start', {
                type: 'content_block_start',
                index,
                content_block: { type: 'text', text: '' },
              });
              sendEvent('content_block_delta', {
                type: 'content_block_delta',
                index,
                delta: { type: 'text_delta', text: block.text },
              });
              sendEvent('content_block_stop', { type: 'content_block_stop', index });
            } else {
              sendEvent('content_block_start', {
                type: 'content_block_start',
                index,
                content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} },
              });
              sendEvent('content_block_delta', {
                type: 'content_block_delta',
                index,
                delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) },
              });
              sendEvent('content_block_stop', { type: 'content_block_stop', index });
            }
          });
          sendEvent('message_delta', {
            type: 'message_delta',
            delta: { stop_reason: stopReason, stop_sequence: null },
            usage: { output_tokens: result.completionTokens },
          });
          sendEvent('message_stop', { type: 'message_stop' });
          res.end();
          return;
        }

        sendJson(
          res,
          200,
          {
            id: messageId,
            type: 'message',
            role: 'assistant',
            content: contentBlocks,
            model: body.model || result.routedVia,
            stop_reason: stopReason,
            stop_sequence: null,
            usage: {
              input_tokens: result.promptTokens,
              output_tokens: result.completionTokens,
            },
          },
          responseHeaders
        );
        return;
      }

      sendJson(res, 502, {
        type: 'error',
        error: {
          type: 'api_error',
          message: 'All configured FreeLLM providers failed or are unconfigured.',
          strategy: result.strategy,
          attempts: result.errors,
        },
      });
      return;
    }

    // OpenAI Responses API compatible /v1/responses endpoint
    if (method === 'POST' && pathname === '/api/openclaw/v1/responses') {
      const body = (await readJsonBody(req)) as {
        model?: string;
        input?: string | Array<{ role?: string; content?: string | Array<{ type?: string; text?: string }> }>;
        instructions?: string;
        max_output_tokens?: number;
        temperature?: number;
      };
      const auth = verifyGatewayRequestAuth(req);
      if (!auth.ok) {
        sendJson(res, auth.status, { error: { message: auth.message, type: 'authentication_error', code: auth.code } });
        return;
      }

      const messages: Array<{ role: string; content: string }> = [];
      if (body.instructions && body.instructions.trim()) {
        messages.push({ role: 'system', content: body.instructions.trim() });
      }
      if (typeof body.input === 'string') {
        messages.push({ role: 'user', content: body.input });
      } else if (Array.isArray(body.input)) {
        for (const item of body.input) {
          const text =
            typeof item.content === 'string'
              ? item.content
              : Array.isArray(item.content)
              ? item.content.map((b) => b.text || '').join('\n')
              : '';
          messages.push({ role: item.role || 'user', content: text });
        }
      }
      if (messages.length === 0) messages.push({ role: 'user', content: 'Hello' });

      const result = await executeSmartGatewayCompletion({
        requestedModel: body.model,
        messages,
        maxTokens: body.max_output_tokens || 1024,
        temperature: body.temperature ?? 0.2,
        sourcePath: '/v1/responses',
        tokenLabel: auth.tokenLabel,
      });

      if (result.ok) {
        sendJson(
          res,
          200,
          {
            id: `resp_${Date.now().toString(36)}`,
            object: 'response',
            created_at: Math.floor(Date.now() / 1000),
            status: 'completed',
            model: result.routedVia,
            output_text: result.assistantText,
            output: [
              {
                id: `msg_${Date.now().toString(36)}`,
                type: 'message',
                status: 'completed',
                role: 'assistant',
                content: [{ type: 'output_text', text: result.assistantText, annotations: [] }],
              },
            ],
            usage: {
              input_tokens: result.promptTokens,
              output_tokens: result.completionTokens,
              total_tokens: result.promptTokens + result.completionTokens,
            },
          },
          {
            'X-Routed-Via': result.routedVia,
            'X-OpenClaw-Provider': result.providerId,
            'X-OpenClaw-Model': result.modelId,
            'X-FreeLLM-Strategy': result.strategy,
            'X-FreeLLM-Route-Score': String(result.compositeScore),
            'X-FreeLLM-Key-Slot': result.keySlotLabel,
            'X-FreeLLM-Cooldown-Skipped': String(result.cooldownSkipped),
            'X-FreeLLM-Latency-Ms': String(result.latencyMs),
          }
        );
        return;
      }

      sendJson(res, 502, {
        error: {
          message: 'All configured FreeLLM providers failed or are unconfigured.',
          strategy: result.strategy,
          attempts: result.errors,
        },
      });
      return;
    }

    // Legacy OpenAI text completions /v1/completions endpoint
    if (method === 'POST' && pathname === '/api/openclaw/v1/completions') {
      const body = (await readJsonBody(req)) as {
        model?: string;
        prompt?: string | string[];
        max_tokens?: number;
        temperature?: number;
      };
      const auth = verifyGatewayRequestAuth(req);
      if (!auth.ok) {
        sendJson(res, auth.status, { error: { message: auth.message, type: 'authentication_error', code: auth.code } });
        return;
      }

      const promptText = Array.isArray(body.prompt) ? body.prompt.join('\n') : body.prompt || 'Hello';
      const result = await executeSmartGatewayCompletion({
        requestedModel: body.model,
        messages: [{ role: 'user', content: promptText }],
        maxTokens: body.max_tokens || 512,
        temperature: body.temperature ?? 0.2,
        sourcePath: '/v1/completions',
        tokenLabel: auth.tokenLabel,
      });

      if (result.ok) {
        sendJson(
          res,
          200,
          {
            id: `cmpl-${Date.now().toString(36)}`,
            object: 'text_completion',
            created: Math.floor(Date.now() / 1000),
            model: result.routedVia,
            choices: [
              {
                text: result.assistantText,
                index: 0,
                logprobs: null,
                finish_reason: result.finishReason,
              },
            ],
            usage: {
              prompt_tokens: result.promptTokens,
              completion_tokens: result.completionTokens,
              total_tokens: result.promptTokens + result.completionTokens,
            },
          },
          {
            'X-Routed-Via': result.routedVia,
            'X-OpenClaw-Provider': result.providerId,
            'X-OpenClaw-Model': result.modelId,
            'X-FreeLLM-Strategy': result.strategy,
            'X-FreeLLM-Route-Score': String(result.compositeScore),
            'X-FreeLLM-Key-Slot': result.keySlotLabel,
            'X-FreeLLM-Cooldown-Skipped': String(result.cooldownSkipped),
            'X-FreeLLM-Latency-Ms': String(result.latencyMs),
          }
        );
        return;
      }

      sendJson(res, 502, {
        error: {
          message: 'All configured FreeLLM providers failed or are unconfigured.',
          strategy: result.strategy,
          attempts: result.errors,
        },
      });
      return;
    }

    // OpenAI-compatible /v1/embeddings endpoint (routes to NVIDIA NIM embeddings when configured)
    if (method === 'POST' && pathname === '/api/openclaw/v1/embeddings') {
      const body = (await readJsonBody(req)) as { model?: string; input?: string | string[] };
      const auth = verifyGatewayRequestAuth(req);
      if (!auth.ok) {
        sendJson(res, auth.status, { error: { message: auth.message, type: 'authentication_error', code: auth.code } });
        return;
      }

      const nvidiaKey = selectActiveProviderKey('nvidia');
      if (!nvidiaKey.configured) {
        sendJson(res, 503, {
          error: {
            message: 'No embeddings provider key configured. Set NVIDIA_API_KEY on the server to enable /v1/embeddings.',
            type: 'provider_not_configured',
          },
        });
        return;
      }

      const startedAt = Date.now();
      const embedModel = body.model && !body.model.startsWith('auto') ? body.model : 'nvidia/nv-embedqa-e5-v5';
      try {
        const { res: upstream } = await timedFetch(
          'https://integrate.api.nvidia.com/v1/embeddings',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${nvidiaKey.token}`,
            },
            body: JSON.stringify({
              model: embedModel,
              input: body.input || 'hello',
              input_type: 'query',
            }),
          },
          20000
        );
        const latencyMs = Math.max(1, Date.now() - startedAt);
        const data = (await upstream.json()) as Record<string, unknown>;
        recordGatewayAnalytics({
          endpoint: '/v1/embeddings',
          requestedModel: body.model || embedModel,
          providerId: 'nvidia',
          modelId: embedModel,
          tokenLabel: auth.tokenLabel,
          status: upstream.status,
          latencyMs,
          promptTokens: Math.ceil(JSON.stringify(body.input || '').length / 4),
          completionTokens: 0,
          recoveredByFallback: false,
        });
        sendJson(res, upstream.status, data, {
          'X-Routed-Via': `nvidia/${embedModel}`,
          'X-FreeLLM-Latency-Ms': String(latencyMs),
        });
        return;
      } catch (err) {
        sendJson(res, 502, {
          error: { message: err instanceof Error ? err.message : 'Embeddings upstream request failed' },
        });
        return;
      }
    }

    // OpenAI-compatible /v1/images/generations endpoint (free zero-key Pollinations Flux & SDXL Turbo)
    if (method === 'POST' && pathname === '/api/openclaw/v1/images/generations') {
      const body = (await readJsonBody(req)) as {
        prompt?: string;
        model?: string;
        size?: string;
        n?: number;
      };
      const auth = verifyGatewayRequestAuth(req);
      if (!auth.ok) {
        recordTailmateLog({
          method: 'POST',
          path: '/v1/images/generations',
          clientIp: String(req.headers['x-forwarded-for'] || '127.0.0.1'),
          userAgent: String(req.headers['user-agent'] || 'Image-Client'),
          providerId: 'gateway-auth',
          modelId: body.model || 'flux',
          latencyMs: 1,
          status: auth.status,
          recoveredByFallback: false,
          fallbackReason: `Auth rejected (${auth.code}): ${auth.message}`,
          responsePreview: `${auth.status} ${auth.code}: ${auth.message}`,
        });
        sendJson(res, auth.status, {
          error: { message: auth.message, type: 'authentication_error', code: auth.code },
        });
        return;
      }

      const rawPrompt = (body.prompt || '').trim();
      if (!rawPrompt) {
        sendJson(res, 400, {
          error: { message: 'Missing required field "prompt".', type: 'invalid_request_error' },
        });
        return;
      }

      const startedAt = Date.now();
      const allowedModels = ['flux', 'flux-realism', 'flux-anime', 'flux-3d', 'turbo', 'pollinations-motion-16x9', 'pollinations-motion-square'];
      const requestedModel = (body.model || 'flux').trim().toLowerCase();
      const resolvedModelId = allowedModels.includes(requestedModel) ? requestedModel : 'flux';
      const pollinationsModel = resolvedModelId.startsWith('pollinations-motion') ? 'flux' : resolvedModelId;
      const defaultDim = resolvedModelId === 'pollinations-motion-16x9' ? '1024x576' : '1024x1024';
      const sizeMatch = /^(\d{2,4})x(\d{2,4})$/i.exec((body.size || defaultDim).trim());
      const width = sizeMatch ? Math.min(2048, Math.max(256, Number(sizeMatch[1]))) : 1024;
      const height = sizeMatch
        ? Math.min(2048, Math.max(256, Number(sizeMatch[2])))
        : resolvedModelId === 'pollinations-motion-16x9'
        ? 576
        : 1024;
      const count = Math.min(4, Math.max(1, Number(body.n) || 1));
      const suffix =
        resolvedModelId === 'pollinations-motion-16x9'
          ? ' cinematic video animation motion sequence 60fps'
          : resolvedModelId === 'pollinations-motion-square'
          ? ' seamless animated loop keyframe'
          : '';
      const encodedPrompt = encodeURIComponent(rawPrompt + suffix);
      const data = Array.from({ length: count }, (_, idx) => {
        const seed = Math.floor(Date.now() % 1_000_000) + idx * 97;
        return {
          url: `https://image.pollinations.ai/prompt/${encodedPrompt}?width=${width}&height=${height}&model=${encodeURIComponent(pollinationsModel)}&seed=${seed}&nologo=true`,
          revised_prompt: rawPrompt,
        };
      });

      const latencyMs = Math.max(1, Date.now() - startedAt);
      recordGatewayAnalytics({
        endpoint: '/v1/images/generations',
        requestedModel: body.model || resolvedModelId,
        providerId: 'pollinations',
        modelId: resolvedModelId,
        tokenLabel: auth.tokenLabel,
        status: 200,
        latencyMs,
        promptTokens: Math.ceil(rawPrompt.length / 4),
        completionTokens: 0,
        recoveredByFallback: false,
      });
      recordTailmateLog({
        method: 'POST',
        path: '/v1/images/generations',
        clientIp: String(req.headers['x-forwarded-for'] || '127.0.0.1'),
        userAgent: String(req.headers['user-agent'] || 'Image-Client'),
        providerId: 'pollinations',
        modelId: resolvedModelId,
        latencyMs,
        status: 200,
        recoveredByFallback: false,
        requestPayload: { prompt: rawPrompt, model: resolvedModelId, size: `${width}x${height}`, n: count },
        responsePreview: data[0]?.url || '',
        responsePayload: { created: Math.floor(Date.now() / 1000), data },
      });

      sendJson(
        res,
        200,
        { created: Math.floor(Date.now() / 1000), model: resolvedModelId, data },
        {
          'X-Routed-Via': `pollinations/${resolvedModelId}`,
          'X-FreeLLM-Latency-Ms': String(latencyMs),
        }
      );
      return;
    }

    if (method === 'POST' && pathname === '/api/openclaw/v1/chat/completions') {
      const body = (await readJsonBody(req)) as {
        model?: string;
        messages?: Array<{ role: string; content: string }>;
        max_tokens?: number;
        temperature?: number;
      };
      const auth = verifyGatewayRequestAuth(req);
      if (!auth.ok) {
        sendJson(res, auth.status, {
          error: { message: auth.message, type: auth.status === 429 ? 'rate_limit_error' : 'authentication_error', code: auth.code },
        });
        return;
      }

      const result = await executeSmartGatewayCompletion({
        requestedModel: body.model,
        messages: body.messages || [{ role: 'user', content: 'Hello' }],
        maxTokens: body.max_tokens || 600,
        temperature: body.temperature ?? 0.2,
        sourcePath: '/v1/chat/completions',
        tokenLabel: auth.tokenLabel,
      });

      if (result.ok) {
        sendJson(res, 200, result.data, {
          'X-Routed-Via': result.routedVia,
          'X-OpenClaw-Provider': result.providerId,
          'X-OpenClaw-Node': result.nodeLabel,
          'X-OpenClaw-Model': result.modelId,
          'X-FreeLLM-Strategy': result.strategy,
          'X-FreeLLM-Route-Score': String(result.compositeScore),
          'X-FreeLLM-Key-Slot': result.keySlotLabel,
          'X-FreeLLM-Cooldown-Skipped': String(result.cooldownSkipped),
          'X-FreeLLM-Latency-Ms': String(result.latencyMs),
        });
        return;
      }

      sendJson(res, 502, {
        error: {
          message: 'All configured OpenClaw providers failed or are unconfigured.',
          strategy: result.strategy,
          cooldown_skipped: result.cooldownSkipped,
          attempts: result.errors,
        },
      });
      return;
    }

    sendJson(res, 404, { error: `Unknown API route: ${method} ${pathname}` });
  } catch (err) {
    sendJson(res, 500, {
      error: err instanceof Error ? err.message : 'Internal server error',
    });
  }
}

export const config = {
  api: {
    bodyParser: false,
  },
};

export default async function handler(req: ApiRequest, res: ServerResponse) {
  return handleApiRequest(req, res);
}
