import type { IncomingMessage, ServerResponse } from 'node:http';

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
  updatedAt: string;
}

export interface DiscoveredModel {
  id: string;
  label: string;
  providerId: 'nvidia' | 'github' | 'colab' | 'kaggle';
  contextWindow: string;
  speedNote: string;
  rateCeiling: string;
  bestFor: string;
  streamRequiredOnVercel: boolean;
  source: 'live_api' | 'fallback_seed';
  isNew?: boolean;
  healthStatus?: 'healthy' | 'unhealthy' | 'untested';
  lastHttpStatus?: number;
}

interface ModelHealthEntry {
  status: 'healthy' | 'unhealthy';
  httpStatus: number;
  latencyMs: number | null;
  checkedAt: string;
}

export interface ProviderSyncResult {
  providerId: 'nvidia' | 'github' | 'colab' | 'kaggle';
  status: 'live_synced' | 'fallback_seed' | 'auth_missing' | 'unreachable';
  count: number;
  lastSyncedAt: string | null;
  addedIds: string[];
  removedIds: string[];
  detail: string;
}

const modelHealthMap = new Map<string, ModelHealthEntry>();

const activeRouting: RoutingState = {
  primaryProvider: 'nvidia',
  primaryModel: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
  fallbackOrder: ['nvidia', 'github', 'kaggle', 'colab'],
  fluidCompute: true,
  autoFailoverPercent: 85,
  autoHealModel: true,
  autoSyncMinutes: 15,
  colabTunnelHost: process.env.COLAB_TUNNEL_URL || '',
  kaggleTunnelHost: process.env.KAGGLE_TUNNEL_URL || '',
  updatedAt: new Date().toISOString(),
};

const SEED_MODELS: Record<'nvidia' | 'github' | 'colab' | 'kaggle', DiscoveredModel[]> = {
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

const previousLiveIds: Record<'nvidia' | 'github' | 'colab' | 'kaggle', string[]> = {
  nvidia: [],
  github: [],
  colab: [],
  kaggle: [],
};

let cachedModels: DiscoveredModel[] = [
  ...SEED_MODELS.nvidia,
  ...SEED_MODELS.github,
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

function normalizeTunnelOpenAiBase(rawUrl: string): string {
  const clean = rawUrl.trim().replace(/\/+$/, '');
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

async function fetchTunnelModels(
  providerId: 'colab' | 'kaggle',
  baseUrl: string
): Promise<{ models: DiscoveredModel[]; status: ProviderSyncResult['status']; detail: string }> {
  const rawTrimmed = baseUrl.trim().replace(/\/+$/, '');
  if (!rawTrimmed) {
    return {
      models: SEED_MODELS[providerId],
      status: 'fallback_seed',
      detail: `No ${providerId} tunnel URL set yet (showing default template models).`,
    };
  }
  if (!isSafePublicHttpsUrl(rawTrimmed)) {
    return {
      models: SEED_MODELS[providerId],
      status: 'unreachable',
      detail: 'Tunnel URL must be a valid public https:// endpoint.',
    };
  }

  const trimmed = normalizeTunnelOpenAiBase(rawTrimmed);
  const headers = buildTunnelHeaders(process.env.TUNNEL_BEARER_TOKEN || '');

  try {
    const { res } = await timedFetch(`${trimmed}/models`, { headers }, 5500);
    if (res.ok) {
      const json = (await res.json()) as { data?: Array<{ id?: string }> };
      const ids = (json.data || []).map((m) => m.id).filter((id): id is string => Boolean(id));
      if (ids.length > 0) {
        return {
          models: ids.map((id) => ({
            id,
            label: `${formatModelLabel(id)} (${providerId === 'colab' ? 'Colab' : 'Kaggle'})`,
            providerId,
            contextWindow: 'Dynamic',
            speedNote: 'Live Tunnel',
            rateCeiling: providerId === 'colab' ? 'Session active' : '30 hrs/wk pool',
            bestFor: 'Discovered automatically from running notebook tunnel',
            streamRequiredOnVercel: true,
            source: 'live_api',
          })),
          status: 'live_synced',
          detail: `Synced ${ids.length} live model(s) from ${providerId} /models.`,
        };
      }
    }
  } catch {
    // try Ollama tags below
  }

  try {
    const origin = new URL(trimmed).origin;
    const { res } = await timedFetch(`${origin}/api/tags`, { headers }, 5500);
    if (res.ok) {
      const json = (await res.json()) as { models?: Array<{ name?: string }> };
      const ids = (json.models || []).map((m) => m.name).filter((id): id is string => Boolean(id));
      if (ids.length > 0) {
        return {
          models: ids.map((id) => ({
            id,
            label: `${formatModelLabel(id)} (${providerId === 'colab' ? 'Colab' : 'Kaggle'})`,
            providerId,
            contextWindow: 'Dynamic',
            speedNote: 'Live Ollama',
            rateCeiling: providerId === 'colab' ? 'Session active' : '30 hrs/wk pool',
            bestFor: 'Discovered automatically from Ollama /api/tags',
            streamRequiredOnVercel: true,
            source: 'live_api',
          })),
          status: 'live_synced',
          detail: `Synced ${ids.length} live Ollama model(s) from ${providerId}.`,
        };
      }
    }
  } catch {
    // unreachable
  }

  return {
    models: SEED_MODELS[providerId],
    status: 'unreachable',
    detail: `${providerId} tunnel unreachable right now (notebook may be asleep).`,
  };
}

async function syncAllProviderModels(options: {
  colabTunnelUrl?: string;
  kaggleTunnelUrl?: string;
  autoHeal?: boolean;
} = {}) {
  const now = new Date().toISOString();
  const syncResults: Record<'nvidia' | 'github' | 'colab' | 'kaggle', ProviderSyncResult> = {
    nvidia: { providerId: 'nvidia', status: 'fallback_seed', count: 0, lastSyncedAt: now, addedIds: [], removedIds: [], detail: '' },
    github: { providerId: 'github', status: 'fallback_seed', count: 0, lastSyncedAt: now, addedIds: [], removedIds: [], detail: '' },
    colab: { providerId: 'colab', status: 'fallback_seed', count: 0, lastSyncedAt: now, addedIds: [], removedIds: [], detail: '' },
    kaggle: { providerId: 'kaggle', status: 'fallback_seed', count: 0, lastSyncedAt: now, addedIds: [], removedIds: [], detail: '' },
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

  const colabRes = await fetchTunnelModels(
    'colab',
    options.colabTunnelUrl ?? activeRouting.colabTunnelHost ?? process.env.COLAB_TUNNEL_URL ?? ''
  );
  syncResults.colab = {
    providerId: 'colab',
    status: colabRes.status,
    count: colabRes.models.length,
    lastSyncedAt: now,
    addedIds: [],
    removedIds: [],
    detail: colabRes.detail,
  };

  const kaggleRes = await fetchTunnelModels(
    'kaggle',
    options.kaggleTunnelUrl ?? activeRouting.kaggleTunnelHost ?? process.env.KAGGLE_TUNNEL_URL ?? ''
  );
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

function resolveProviderTarget(providerId: string, tunnelUrlOverride?: string) {
  if (providerId === 'nvidia') {
    return {
      endpoint: 'https://integrate.api.nvidia.com/v1/chat/completions',
      authEnvName: 'NVIDIA_API_KEY',
      token: process.env.NVIDIA_API_KEY || '',
      configured: Boolean(process.env.NVIDIA_API_KEY),
    };
  }
  if (providerId === 'github') {
    return {
      endpoint: 'https://models.inference.ai.azure.com/chat/completions',
      authEnvName: 'GITHUB_TOKEN',
      token: process.env.GITHUB_TOKEN || '',
      configured: Boolean(process.env.GITHUB_TOKEN),
    };
  }
  if (providerId === 'colab') {
    const effectiveUrl = (tunnelUrlOverride || activeRouting.colabTunnelHost || process.env.COLAB_TUNNEL_URL || '').trim();
    const base = normalizeTunnelOpenAiBase(effectiveUrl || 'https://your-colab-tunnel.ngrok-free.app/v1');
    return {
      endpoint: `${base}/chat/completions`,
      authEnvName: 'COLAB_TUNNEL_URL + TUNNEL_BEARER_TOKEN',
      token: process.env.TUNNEL_BEARER_TOKEN || '',
      configured: Boolean(effectiveUrl && isSafePublicHttpsUrl(effectiveUrl)),
    };
  }
  const effectiveUrl = (tunnelUrlOverride || activeRouting.kaggleTunnelHost || process.env.KAGGLE_TUNNEL_URL || '').trim();
  const base = normalizeTunnelOpenAiBase(effectiveUrl || 'https://your-kaggle-tunnel.trycloudflare.com/v1');
  return {
    endpoint: `${base}/chat/completions`,
    authEnvName: 'KAGGLE_TUNNEL_URL + TUNNEL_BEARER_TOKEN',
    token: process.env.TUNNEL_BEARER_TOKEN || '',
    configured: Boolean(effectiveUrl && isSafePublicHttpsUrl(effectiveUrl)),
  };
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

async function readJsonBody(req: ApiRequest): Promise<Record<string, unknown>> {
  if (req.body !== undefined) {
    if (typeof req.body === 'string') {
      try {
        const parsed = JSON.parse(req.body);
        return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
      } catch {
        return {};
      }
    }
    if (typeof req.body === 'object' && req.body !== null) {
      return req.body as Record<string, unknown>;
    }
  }
  if (req.readableEnded) return {};
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk);
    total += buf.length;
    if (total > 512 * 1024) break;
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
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
  const pathname = rawPath.replace(/\/+$/, '') || '/';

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
        colabConfigured: Boolean(process.env.COLAB_TUNNEL_URL || activeRouting.colabTunnelHost),
        kaggleConfigured: Boolean(process.env.KAGGLE_TUNNEL_URL || activeRouting.kaggleTunnelHost),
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
        if (typeof body.colabTunnelHost === 'string') {
          activeRouting.colabTunnelHost = body.colabTunnelHost.trim();
        }
        if (typeof body.kaggleTunnelHost === 'string') {
          activeRouting.kaggleTunnelHost = body.kaggleTunnelHost.trim();
        }
        activeRouting.updatedAt = new Date().toISOString();
        sendJson(res, 200, activeRouting);
        return;
      }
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
          autoHeal?: boolean;
        };
        if (typeof body.colabTunnelUrl === 'string') {
          activeRouting.colabTunnelHost = body.colabTunnelUrl.trim();
        }
        if (typeof body.kaggleTunnelUrl === 'string') {
          activeRouting.kaggleTunnelHost = body.kaggleTunnelUrl.trim();
        }
        const autoHealQuery = parsedUrl.searchParams.get('autoHeal');
        const payload = await syncAllProviderModels({
          colabTunnelUrl: body.colabTunnelUrl,
          kaggleTunnelUrl: body.kaggleTunnelUrl,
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

      const cleanUrl = body.tunnelUrl.trim().replace(/\/+$/, '');
      const normalizedV1 = cleanUrl.endsWith('/v1') ? cleanUrl : `${cleanUrl}/v1`;
      if (body.provider === 'colab') {
        activeRouting.colabTunnelHost = normalizedV1;
      } else {
        activeRouting.kaggleTunnelHost = normalizedV1;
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
        tunnelUrl: normalizedV1,
        routing: activeRouting,
        discoveredCount: syncResult.models.filter((m) => m.providerId === body.provider).length,
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/probe') {
      const body = (await readJsonBody(req)) as {
        colabTunnelUrl?: string;
        kaggleTunnelUrl?: string;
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

      const colabUrl = (body.colabTunnelUrl || activeRouting.colabTunnelHost || process.env.COLAB_TUNNEL_URL || '').trim();
      if (!colabUrl) {
        results.colab = {
          status: 'unconfigured',
          latencyMs: null,
          detail: 'No Colab ngrok or Cloudflare tunnel URL configured yet.',
        };
      } else if (!isSafePublicHttpsUrl(colabUrl)) {
        results.colab = {
          status: 'unreachable',
          latencyMs: null,
          detail: 'Tunnel URL must be a valid public https:// endpoint.',
        };
      } else {
        try {
          const target = `${normalizeTunnelOpenAiBase(colabUrl)}/models`;
          const { res: colabRes, latencyMs } = await timedFetch(target, {
            headers: buildTunnelHeaders(process.env.TUNNEL_BEARER_TOKEN || ''),
          });
          results.colab = {
            status: colabRes.ok ? 'reachable' : 'unreachable',
            latencyMs,
            detail: colabRes.ok
              ? 'Colab tunnel /v1/models responded.'
              : `Colab tunnel returned HTTP ${colabRes.status} (session may be asleep).`,
          };
        } catch {
          results.colab = {
            status: 'unreachable',
            latencyMs: null,
            detail: 'Colab tunnel unreachable (notebook offline or timed out).',
          };
        }
      }

      const kaggleUrl = (body.kaggleTunnelUrl || activeRouting.kaggleTunnelHost || process.env.KAGGLE_TUNNEL_URL || '').trim();
      if (!kaggleUrl) {
        results.kaggle = {
          status: 'unconfigured',
          latencyMs: null,
          detail: 'No Kaggle Cloudflare/ngrok tunnel URL configured yet.',
        };
      } else if (!isSafePublicHttpsUrl(kaggleUrl)) {
        results.kaggle = {
          status: 'unreachable',
          latencyMs: null,
          detail: 'Tunnel URL must be a valid public https:// endpoint.',
        };
      } else {
        try {
          const target = `${normalizeTunnelOpenAiBase(kaggleUrl)}/models`;
          const { res: kagRes, latencyMs } = await timedFetch(target, {
            headers: buildTunnelHeaders(process.env.TUNNEL_BEARER_TOKEN || ''),
          });
          results.kaggle = {
            status: kagRes.ok ? 'reachable' : 'unreachable',
            latencyMs,
            detail: kagRes.ok
              ? 'Kaggle 2xT4 tunnel /v1/models responded.'
              : `Kaggle tunnel returned HTTP ${kagRes.status} (notebook may be idle).`,
          };
        } catch {
          results.kaggle = {
            status: 'unreachable',
            latencyMs: null,
            detail: 'Kaggle tunnel unreachable (notebook offline or timed out).',
          };
        }
      }

      sendJson(res, 200, { probedAt: new Date().toISOString(), results });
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

      const target = resolveProviderTarget(providerId, body.tunnelUrl);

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

      if (!target.configured) {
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

      const primaryTimeout = Math.min(timeoutBudgetMs, 18000);
      const firstAttempt = await callUpstreamChatStreaming({
        providerId,
        modelId,
        endpoint: target.endpoint,
        token: target.token,
        prompt,
        timeoutMs: primaryTimeout,
      });

      if (firstAttempt.ok) {
        sendJson(res, 200, {
          mode: 'live_success',
          httpStatus: firstAttempt.httpStatus,
          latencyMs: firstAttempt.latencyMs,
          timeoutBudgetMs,
          withinVercelLimit: firstAttempt.latencyMs < timeoutBudgetMs,
          providerId,
          modelId,
          endpoint: target.endpoint,
          authEnvName: target.authEnvName,
          fallbackChain: activeRouting.fallbackOrder.filter((p) => p !== providerId),
          requestPayload,
          responsePreview: firstAttempt.text,
        });
        return;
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
          const fbTarget = resolveProviderTarget(cand.providerId);
          if (!fbTarget.configured) continue;

          const fbAttempt = await callUpstreamChatStreaming({
            providerId: cand.providerId,
            modelId: cand.modelId,
            endpoint: fbTarget.endpoint,
            token: fbTarget.token,
            prompt,
            timeoutMs: 15000,
          });

          if (fbAttempt.ok) {
            sendJson(res, 200, {
              mode: 'live_success',
              recoveredByFallback: true,
              primaryAttemptError: `${providerId}/${modelId} returned HTTP ${firstAttempt.httpStatus}: ${firstAttempt.text}`,
              httpStatus: fbAttempt.httpStatus,
              latencyMs: fbAttempt.latencyMs,
              timeoutBudgetMs,
              withinVercelLimit: fbAttempt.latencyMs < timeoutBudgetMs,
              providerId: cand.providerId,
              modelId: cand.modelId,
              endpoint: fbTarget.endpoint,
              authEnvName: fbTarget.authEnvName,
              fallbackChain: activeRouting.fallbackOrder.filter((p) => p !== cand.providerId),
              requestPayload: { ...requestPayload, model: cand.modelId },
              responsePreview: fbAttempt.text,
            });
            return;
          }
        }
      }

      sendJson(res, 200, {
        mode: 'live_error',
        httpStatus: firstAttempt.httpStatus,
        latencyMs: firstAttempt.latencyMs,
        timeoutBudgetMs,
        withinVercelLimit: firstAttempt.latencyMs < timeoutBudgetMs,
        providerId,
        modelId,
        endpoint: target.endpoint,
        authEnvName: target.authEnvName,
        fallbackChain: activeRouting.fallbackOrder.filter((p) => p !== providerId),
        requestPayload,
        responsePreview: firstAttempt.text,
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/openclaw/v1/chat/completions') {
      const body = (await readJsonBody(req)) as {
        model?: string;
        messages?: Array<{ role: string; content: string }>;
        max_tokens?: number;
        temperature?: number;
      };

      const cascade = [
        activeRouting.primaryProvider,
        ...activeRouting.fallbackOrder.filter((p) => p !== activeRouting.primaryProvider),
      ];

      const defaultModels: Record<string, string> = {
        nvidia: activeRouting.primaryProvider === 'nvidia'
          ? activeRouting.primaryModel
          : 'nvidia/nemotron-3.5-super-vl-120b-a12b',
        github: activeRouting.primaryProvider === 'github'
          ? activeRouting.primaryModel
          : 'gpt-4o-mini',
        colab: activeRouting.primaryProvider === 'colab'
          ? activeRouting.primaryModel
          : 'qwen3.5:9b',
        kaggle: activeRouting.primaryProvider === 'kaggle'
          ? activeRouting.primaryModel
          : 'qwen2.5-coder:32b-instruct-q4_K_M',
      };

      const errors: Array<{ provider: string; reason: string }> = [];

      for (const provider of cascade) {
        let endpoint = '';
        let token = '';
        if (provider === 'nvidia') {
          if (!process.env.NVIDIA_API_KEY) {
            errors.push({ provider, reason: 'NVIDIA_API_KEY not set' });
            continue;
          }
          endpoint = 'https://integrate.api.nvidia.com/v1/chat/completions';
          token = process.env.NVIDIA_API_KEY;
        } else if (provider === 'github') {
          if (!process.env.GITHUB_TOKEN) {
            errors.push({ provider, reason: 'GITHUB_TOKEN not set' });
            continue;
          }
          endpoint = 'https://models.inference.ai.azure.com/chat/completions';
          token = process.env.GITHUB_TOKEN;
        } else if (provider === 'colab') {
          const base = (activeRouting.colabTunnelHost || process.env.COLAB_TUNNEL_URL || '').trim();
          if (!base || !isSafePublicHttpsUrl(base)) {
            errors.push({ provider, reason: 'COLAB_TUNNEL_URL not configured' });
            continue;
          }
          endpoint = `${normalizeTunnelOpenAiBase(base)}/chat/completions`;
          token = process.env.TUNNEL_BEARER_TOKEN || '';
        } else if (provider === 'kaggle') {
          const base = (activeRouting.kaggleTunnelHost || process.env.KAGGLE_TUNNEL_URL || '').trim();
          if (!base || !isSafePublicHttpsUrl(base)) {
            errors.push({ provider, reason: 'KAGGLE_TUNNEL_URL not configured' });
            continue;
          }
          endpoint = `${normalizeTunnelOpenAiBase(base)}/chat/completions`;
          token = process.env.TUNNEL_BEARER_TOKEN || '';
        }

        try {
          const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            ...(provider === 'colab' || provider === 'kaggle' ? buildTunnelHeaders(token) : {}),
          };
          if (token) headers.Authorization = `Bearer ${token}`;
          const modelToUse = body.model && provider === activeRouting.primaryProvider
            ? body.model
            : defaultModels[provider];

          const { res: upstream } = await timedFetch(
            endpoint,
            {
              method: 'POST',
              headers,
              body: JSON.stringify({
                model: modelToUse,
                messages: body.messages || [{ role: 'user', content: 'Hello' }],
                max_tokens: body.max_tokens || 600,
                temperature: body.temperature ?? 0.2,
                stream: false,
              }),
            },
            activeRouting.fluidCompute ? 45000 : 8500
          );

          if (upstream.ok) {
            const data = await upstream.json();
            sendJson(res, 200, data, {
              'X-OpenClaw-Provider': provider,
              'X-OpenClaw-Model': modelToUse,
            });
            return;
          }
          if ((upstream.status === 404 || upstream.status === 410) && activeRouting.autoHealModel) {
            void syncAllProviderModels({ autoHeal: true });
          }
          errors.push({ provider, reason: `HTTP ${upstream.status}` });
        } catch (err) {
          errors.push({
            provider,
            reason: err instanceof Error ? err.message : 'Request failed',
          });
        }
      }

      sendJson(res, 502, {
        error: {
          message: 'All configured OpenClaw providers failed or are unconfigured.',
          attempts: errors,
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

export default async function handler(req: ApiRequest, res: ServerResponse) {
  return handleApiRequest(req, res);
}
