export type PlatformId = 'vercel' | 'nvidia' | 'github' | 'openrouter' | 'colab' | 'kaggle';
export type InferenceProviderId = 'nvidia' | 'github' | 'openrouter' | 'colab' | 'kaggle';

export interface TunnelNode {
  id: string;
  providerId: 'colab' | 'kaggle';
  label: string;
  url: string;
  enabled: boolean;
  priority: number;
}

export interface ModelSpec {
  id: string;
  label: string;
  providerId: InferenceProviderId;
  contextWindow: string;
  speedNote: string;
  rateCeiling: string;
  bestFor: string;
  streamRequiredOnVercel: boolean;
  source?: 'live_api' | 'fallback_seed';
  isNew?: boolean;
  healthStatus?: 'healthy' | 'unhealthy' | 'untested';
  lastHttpStatus?: number;
  nodeLabel?: string;
}

export interface ProviderSyncInfo {
  providerId: InferenceProviderId;
  status: 'live_synced' | 'fallback_seed' | 'auth_missing' | 'unreachable';
  count: number;
  lastSyncedAt: string | null;
  addedIds: string[];
  removedIds: string[];
  detail: string;
}

export interface QuotaMetric {
  id: string;
  platformId: PlatformId;
  label: string;
  used: number;
  limit: number;
  unit: string;
  resetCadence: string;
  incrementStep: number;
}

export interface PlatformSpec {
  id: PlatformId;
  name: string;
  role: string;
  tierName: string;
  endpointBase: string;
  freeLimitsSummary: string;
  timeoutOrSessionRule: string;
  resetSchedule: string;
  vercelIntegrationNote: string;
  envVars: string[];
}

export const PLATFORMS: PlatformSpec[] = [
  {
    id: 'vercel',
    name: 'Vercel',
    role: 'OpenClaw Gateway & Router Host',
    tierName: 'Hobby Free Tier',
    endpointBase: 'https://<your-app>.vercel.app/api/openclaw',
    freeLimitsSummary: '100 GB bandwidth/mo · 100k Fn invocations · 12 Fn/deploy',
    timeoutOrSessionRule: '10s default timeout (60s–300s with Fluid Compute enabled)',
    resetSchedule: 'Monthly billing cycle',
    vercelIntegrationNote:
      'Enable Fluid Compute and stream SSE chunks immediately so OpenClaw never hits the 10s cold-start or response timeout.',
    envVars: ['OPENCLAW_GATEWAY_SECRET', 'VERCEL_TOKEN', 'VERCEL_PROJECT_ID'],
  },
  {
    id: 'nvidia',
    name: 'NVIDIA NIM',
    role: 'Primary High-Speed LLM Inference',
    tierName: 'Developer Free Credits',
    endpointBase: 'https://integrate.api.nvidia.com/v1',
    freeLimitsSummary: '1,000–5,000 starter credits · 40 RPM ceiling',
    timeoutOrSessionRule: 'Cloud API, 24/7 availability until credits deplete',
    resetSchedule: 'Credit pool (track burn rate)',
    vercelIntegrationNote:
      'Best default primary provider for OpenClaw: OpenAI-compatible /v1/chat/completions with low TTFT (<1.2s).',
    envVars: ['NVIDIA_API_KEY'],
  },
  {
    id: 'github',
    name: 'GitHub Models & Actions',
    role: 'Secondary LLM Fallback & Cron Watchdog',
    tierName: 'Free Personal Plan',
    endpointBase: 'https://models.inference.ai.azure.com',
    freeLimitsSummary: '15 RPM / 150 RPD (mini) · 10 RPM / 50 RPD (4o/R1) · 2,000 Actions mins/mo',
    timeoutOrSessionRule: 'Daily UTC quota reset for Models; 6h max job for Actions',
    resetSchedule: 'Daily 00:00 UTC (Models) · Monthly (Actions)',
    vercelIntegrationNote:
      'Use GPT-4o-mini / Phi-4 as automatic fallback #1 and schedule GitHub Actions every 30 min to probe tunnel health.',
    envVars: ['GITHUB_TOKEN'],
  },
  {
    id: 'openrouter',
    name: 'OpenRouter Free Models',
    role: 'Free-Tier Open-Weights LLM Cloud',
    tierName: 'Free Models Catalog',
    endpointBase: 'https://openrouter.ai/api/v1',
    freeLimitsSummary: 'Select :free models (DeepSeek R1, Llama 3.3 70B, Gemini 2.5 Flash)',
    timeoutOrSessionRule: '20 RPM / 200 RPD free tier limits',
    resetSchedule: 'Rolling limits per key',
    vercelIntegrationNote:
      'Set OPENROUTER_API_KEY in Vercel. ClawMesh queries openrouter.ai/api/v1/models dynamically and routes via OpenAI SDK.',
    envVars: ['OPENROUTER_API_KEY'],
  },
  {
    id: 'colab',
    name: 'Google Colab',
    role: 'On-Demand 15GB T4 Tunnel Worker',
    tierName: 'Free Runtime',
    endpointBase: 'https://<tunnel-id>.ngrok-free.app/v1 (or trycloudflare.com/v1)',
    freeLimitsSummary: '15 GB T4 VRAM · ~2–4 hrs/day dynamic GPU allowance',
    timeoutOrSessionRule: '90 min idle disconnect · 12 hr max session · dynamic cooldowns',
    resetSchedule: 'Rolling 24h compute heuristic',
    vercelIntegrationNote:
      'Run Ollama + ngrok (with ngrok-skip-browser-warning) or cloudflared inside Colab and auto-register via /api/tunnel/register.',
    envVars: ['COLAB_TUNNEL_URL', 'TUNNEL_BEARER_TOKEN'],
  },
  {
    id: 'kaggle',
    name: 'Kaggle Notebooks',
    role: 'Heavyweight 32GB (2xT4) Batch & Inference Node',
    tierName: 'Free Weekly Pool',
    endpointBase: 'https://<tunnel-id>.trycloudflare.com/v1',
    freeLimitsSummary: '30 hrs/wk GPU (2xT4 32GB or P100) · 20 hrs/wk TPU · 100 GB datasets',
    timeoutOrSessionRule: '9–12 hr max continuous session · strict 30h/week hard cap',
    resetSchedule: 'Weekly reset (Saturday 00:00 UTC)',
    vercelIntegrationNote:
      'Store quantized GGUF weights in a private Kaggle Dataset so Ollama boots in <45s, then expose via Cloudflare Tunnel.',
    envVars: ['KAGGLE_TUNNEL_URL', 'TUNNEL_BEARER_TOKEN'],
  },
];

export const MODELS: ModelSpec[] = [
  // NVIDIA NIM (verified live endpoints)
  {
    id: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    label: 'Nemotron 3.5 Super 120B (MoE)',
    providerId: 'nvidia',
    contextWindow: '128K',
    speedNote: '~85 tok/s · ~330ms TTFT',
    rateCeiling: '40 RPM',
    bestFor: 'Default OpenClaw agent, tool calling & vision',
    streamRequiredOnVercel: true,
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
  },
  {
    id: 'minimaxai/minimax-m3.1-flash',
    label: 'MiniMax M3.1 Flash',
    providerId: 'nvidia',
    contextWindow: '128K',
    speedNote: '~90 tok/s',
    rateCeiling: '40 RPM',
    bestFor: 'Lightweight chat & fallback throughput',
    streamRequiredOnVercel: false,
  },
  // GitHub Models
  {
    id: 'gpt-4o-mini',
    label: 'GPT-4o mini (GitHub)',
    providerId: 'github',
    contextWindow: '128K',
    speedNote: '~90 tok/s',
    rateCeiling: '15 RPM · 150 RPD',
    bestFor: 'Fast OpenClaw fallback & triage',
    streamRequiredOnVercel: false,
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
  },
  {
    id: 'DeepSeek-R1',
    label: 'DeepSeek R1 (GitHub)',
    providerId: 'github',
    contextWindow: '64K',
    speedNote: '~38 tok/s',
    rateCeiling: '10 RPM · 50 RPD',
    bestFor: 'Backup reasoning when NVIDIA credits low',
    streamRequiredOnVercel: true,
  },
  // OpenRouter Free Models
  {
    id: 'deepseek/deepseek-r1:free',
    label: 'DeepSeek R1 (OpenRouter Free)',
    providerId: 'openrouter',
    contextWindow: '64K',
    speedNote: '~45 tok/s',
    rateCeiling: 'Free tier limits',
    bestFor: 'Free reasoning via OpenRouter',
    streamRequiredOnVercel: true,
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
  },
  // Google Colab
  {
    id: 'qwen3.5:9b',
    label: 'Qwen 3.5 9B (Colab T4)',
    providerId: 'colab',
    contextWindow: '32K',
    speedNote: '~42 tok/s',
    rateCeiling: 'Unlimited during session',
    bestFor: 'Fast Colab T4 Ollama + ngrok/Cloudflare bursts',
    streamRequiredOnVercel: false,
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
  },
  // Kaggle
  {
    id: 'qwen2.5-coder:32b-instruct-q4_K_M',
    label: 'Qwen 2.5 Coder 32B Q4 (Kaggle 2xT4)',
    providerId: 'kaggle',
    contextWindow: '32K',
    speedNote: '~22 tok/s',
    rateCeiling: '30 hrs/week GPU pool',
    bestFor: 'Heavy 32B local coding without API caps',
    streamRequiredOnVercel: true,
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
  },
];

export const INITIAL_QUOTAS: QuotaMetric[] = [
  {
    id: 'vercel-bandwidth',
    platformId: 'vercel',
    label: 'Vercel Hobby Bandwidth',
    used: 18.4,
    limit: 100,
    unit: 'GB',
    resetCadence: 'Monthly',
    incrementStep: 2.5,
  },
  {
    id: 'nvidia-credits',
    platformId: 'nvidia',
    label: 'NVIDIA NIM Credits Used',
    used: 320,
    limit: 1000,
    unit: 'credits',
    resetCadence: 'Account pool',
    incrementStep: 50,
  },
  {
    id: 'github-models-rpd',
    platformId: 'github',
    label: 'GitHub Models Daily Calls',
    used: 42,
    limit: 150,
    unit: 'req/day',
    resetCadence: 'Daily 00:00 UTC',
    incrementStep: 10,
  },
  {
    id: 'github-actions-mins',
    platformId: 'github',
    label: 'GitHub Actions Runtime',
    used: 340,
    limit: 2000,
    unit: 'min/mo',
    resetCadence: 'Monthly',
    incrementStep: 30,
  },
  {
    id: 'colab-daily-gpu',
    platformId: 'colab',
    label: 'Colab Daily T4 Window',
    used: 1.5,
    limit: 4.0,
    unit: 'hrs/day',
    resetCadence: 'Rolling 24h',
    incrementStep: 0.5,
  },
  {
    id: 'kaggle-weekly-gpu',
    platformId: 'kaggle',
    label: 'Kaggle Weekly 2xT4 Pool',
    used: 11.5,
    limit: 30,
    unit: 'hrs/wk',
    resetCadence: 'Sat 00:00 UTC',
    incrementStep: 1.0,
  },
  {
    id: 'openrouter-free-reqs',
    platformId: 'openrouter',
    label: 'OpenRouter Free Model Requests',
    used: 14,
    limit: 200,
    unit: 'req/day',
    resetCadence: 'Daily rolling',
    incrementStep: 10,
  },
];

export interface TopologyBlueprint {
  id: 'cascade' | 'hybrid-tunnel' | 'async-actions';
  title: string;
  subtitle: string;
  bestFor: string;
  vercelTimeoutRisk: string;
  flowSteps: Array<{
    platformId: PlatformId;
    label: string;
    detail: string;
    protocol: string;
  }>;
  pros: string[];
  caveats: string[];
}

export const TOPOLOGY_BLUEPRINTS: TopologyBlueprint[] = [
  {
    id: 'cascade',
    title: 'Layout A: Vercel Gateway + Cloud API Cascade',
    subtitle: '24/7 zero-GPU-boot uptime using NVIDIA NIM primary and GitHub Models fallback',
    bestFor: 'Always-on Telegram/Discord/Web OpenClaw agents on Vercel Hobby',
    vercelTimeoutRisk: 'Low (SSE stream starts in <1.2s, safely under 10s/60s Hobby cap)',
    flowSteps: [
      {
        platformId: 'vercel',
        label: 'OpenClaw on Vercel Hobby',
        detail: 'Receives chat/webhook request, checks active model pointer & streams response.',
        protocol: 'HTTPS Edge/Node SSE',
      },
      {
        platformId: 'nvidia',
        label: 'NVIDIA NIM (Primary)',
        detail: 'Serves Llama 3.3 70B or Qwen 32B Coder at 40 RPM with zero cold boot.',
        protocol: 'OpenAI /v1/chat/completions',
      },
      {
        platformId: 'github',
        label: 'GitHub Models (Fallback)',
        detail: 'Automatic failover to gpt-4o-mini (150 RPD) when NVIDIA hits 429 or credit cap.',
        protocol: 'Azure/GitHub Inference REST',
      },
    ],
    pros: [
      'Zero manual notebook startup required',
      'Stays inside Vercel 100 GB bandwidth & 60s Fluid Compute limits',
      'Automatic 429/quota failover between NVIDIA and GitHub Models',
    ],
    caveats: [
      'GitHub high-tier models cap at 50 req/day',
      'NVIDIA starter credits eventually deplete on heavy workloads',
    ],
  },
  {
    id: 'hybrid-tunnel',
    title: 'Layout B: Hybrid Burst (Vercel + Colab/Kaggle Tunnels)',
    subtitle: 'Route heavy or uncapped token bursts to Colab T4 / Kaggle 2xT4 via Cloudflare Tunnel',
    bestFor: 'Long coding sessions, private weights, and bypassing API RPD limits',
    vercelTimeoutRisk: 'Medium (Enable Fluid Compute 60s on Vercel; always set stream: true)',
    flowSteps: [
      {
        platformId: 'vercel',
        label: 'OpenClaw Router (Vercel)',
        detail: 'Routes standard chat to NIM/GitHub and heavy bursts to active tunnel URL.',
        protocol: 'HTTPS + Bearer Secret',
      },
      {
        platformId: 'kaggle',
        label: 'Kaggle 2xT4 (30h/wk Pool)',
        detail: 'Runs 32B Q4 models via Ollama behind cloudflared; weights cached in Dataset.',
        protocol: 'Cloudflare Quick/Named Tunnel',
      },
      {
        platformId: 'colab',
        label: 'Colab T4 (Overflow)',
        detail: 'Spun up when Kaggle weekly 30h approaches limit; runs 8B–14B models.',
        protocol: 'Cloudflare Tunnel -> :11434',
      },
      {
        platformId: 'github',
        label: 'GitHub Actions Watchdog',
        detail: 'Pings tunnel /v1/models every 30 min; falls back to cloud APIs if asleep.',
        protocol: 'Cron Schedule -> Webhook',
      },
    ],
    pros: [
      '30 hrs/week of 32GB dual-T4 VRAM on Kaggle for $0',
      'No daily token limits during active notebook sessions',
      'Private Kaggle Dataset storage cuts model download wait to <45s',
    ],
    caveats: [
      'Colab disconnects after ~90 min idle; Kaggle stops after 9–12h max run',
      'Quick Cloudflare URLs rotate on restart unless using a free named tunnel token',
    ],
  },
  {
    id: 'async-actions',
    title: 'Layout C: Zero-Timeout Async Agent (Vercel + GitHub Actions)',
    subtitle: 'Offload multi-minute agent loops from Vercel Hobby to GitHub Actions 6h runners',
    bestFor: 'Deep research, multi-file repo edits, or DeepSeek-R1 loops >60s',
    vercelTimeoutRisk: 'Eliminated (Vercel returns 202 Accepted in <400ms)',
    flowSteps: [
      {
        platformId: 'vercel',
        label: 'Vercel Hobby Webhook',
        detail: 'Validates OPENCLAW_GATEWAY_SECRET and fires repository_dispatch in <400ms.',
        protocol: 'REST Dispatch (202 Accepted)',
      },
      {
        platformId: 'github',
        label: 'GitHub Actions Runner',
        detail: 'Executes multi-step OpenClaw agent loop (2,000 free mins/mo, 6h timeout).',
        protocol: 'ubuntu-latest Runner',
      },
      {
        platformId: 'nvidia',
        label: 'NVIDIA NIM / Kaggle Node',
        detail: 'Runner calls NVIDIA NIM or Kaggle tunnel without any serverless timeout.',
        protocol: 'OpenAI REST + Callback',
      },
    ],
    pros: [
      'Completely eliminates Vercel 10s/60s serverless function timeouts',
      'Public repos get unlimited GitHub Actions minutes (2,000/mo private)',
      'Full execution logs stored automatically in GitHub Actions history',
    ],
    caveats: [
      'Actions cold-start takes ~8–15s before agent execution begins',
      'Requires callback webhook or Telegram bot token to deliver final output',
    ],
  },
];
