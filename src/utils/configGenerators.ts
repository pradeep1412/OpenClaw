import { MODELS, type InferenceProviderId, type ModelSpec, type TunnelNode } from '../data/platforms';

export interface GeneratorConfigInput {
  primaryProvider: InferenceProviderId;
  primaryModel: string;
  fallbackOrder: InferenceProviderId[];
  fluidCompute: boolean;
  autoFailoverPercent: number;
  colabTunnelHost: string;
  kaggleTunnelHost: string;
  colabTunnels?: TunnelNode[];
  kaggleTunnels?: TunnelNode[];
}

export function generateOpenClawJson(
  cfg: GeneratorConfigInput,
  liveModels: ModelSpec[] = MODELS
): string {
  const catalog = liveModels.length > 0 ? liveModels : MODELS;
  const ordered = [
    cfg.primaryProvider,
    ...cfg.fallbackOrder.filter((p) => p !== cfg.primaryProvider),
  ];

  const defaultModelFor = (provider: InferenceProviderId) => {
    if (provider === cfg.primaryProvider) return cfg.primaryModel;
    return catalog.find((m) => m.providerId === provider)?.id || '';
  };

  const doc = {
    gateway: {
      mode: 'vercel-hobby',
      stream: true,
      requestTimeoutMs: cfg.fluidCompute ? 55000 : 9000,
      authTokenEnv: 'OPENCLAW_GATEWAY_SECRET',
      autoSyncCatalog: true,
    },
    agents: {
      defaults: {
        model: {
          primary: `${cfg.primaryProvider}/${cfg.primaryModel}`,
          fallbacks: ordered.slice(1).map((p) => `${p}/${defaultModelFor(p)}`),
        },
        autoFailoverQuotaPercent: cfg.autoFailoverPercent,
      },
    },
    models: {
      providers: {
        nvidia: {
          baseUrl: 'https://integrate.api.nvidia.com/v1',
          apiKeyEnv: 'NVIDIA_API_KEY',
          api: 'openai-completions',
          rateLimitRpm: 40,
          dynamicDiscoveryUrl: 'https://integrate.api.nvidia.com/v1/models',
          models: catalog
            .filter((m) => m.providerId === 'nvidia')
            .map((m) => ({ id: m.id, name: m.label })),
        },
        github: {
          baseUrl: 'https://models.inference.ai.azure.com',
          apiKeyEnv: 'GITHUB_TOKEN',
          api: 'openai-completions',
          rateLimitRpm: 15,
          models: catalog
            .filter((m) => m.providerId === 'github')
            .map((m) => ({ id: m.id, name: m.label })),
        },
        openrouter: {
          baseUrl: 'https://openrouter.ai/api/v1',
          apiKeyEnv: 'OPENROUTER_API_KEY',
          api: 'openai-completions',
          rateLimitRpm: 20,
          dynamicDiscoveryUrl: 'https://openrouter.ai/api/v1/models',
          models: catalog
            .filter((m) => m.providerId === 'openrouter')
            .map((m) => ({ id: m.id, name: m.label })),
        },
        colab: {
          baseUrl: cfg.colabTunnels?.find((n) => n.enabled)?.url || cfg.colabTunnelHost || '${COLAB_TUNNEL_URL}',
          poolNodes: (cfg.colabTunnels || []).filter((n) => n.enabled).map((n) => ({
            label: n.label,
            baseUrl: n.url,
          })),
          apiKeyEnv: 'TUNNEL_BEARER_TOKEN',
          api: 'openai-completions',
          models: catalog
            .filter((m) => m.providerId === 'colab')
            .map((m) => ({ id: m.id, name: m.label })),
        },
        kaggle: {
          baseUrl: cfg.kaggleTunnels?.find((n) => n.enabled)?.url || cfg.kaggleTunnelHost || '${KAGGLE_TUNNEL_URL}',
          poolNodes: (cfg.kaggleTunnels || []).filter((n) => n.enabled).map((n) => ({
            label: n.label,
            baseUrl: n.url,
          })),
          apiKeyEnv: 'TUNNEL_BEARER_TOKEN',
          api: 'openai-completions',
          models: catalog
            .filter((m) => m.providerId === 'kaggle')
            .map((m) => ({ id: m.id, name: m.label })),
        },
      },
    },
  };

  return JSON.stringify(doc, null, 2);
}

export function generateVercelJson(cfg: GeneratorConfigInput): string {
  const maxDuration = cfg.fluidCompute ? 60 : 10;
  const doc = {
    $schema: 'https://openapi.vercel.sh/vercel.json',
    framework: 'vite',
    buildCommand: 'npm run build',
    outputDirectory: 'dist',
    functions: {
      'api/index.ts': {
        maxDuration,
        memory: 1024,
      },
    },
    rewrites: [
      {
        source: '/v1/(.*)',
        destination: '/api/index?__path=/api/openclaw/v1/$1',
      },
      {
        source: '/api/(.*)',
        destination: '/api/index?__path=/api/$1',
      },
      {
        source: '/((?!api/).*)',
        destination: '/index.html',
      },
    ],
    headers: [
      {
        source: '/api/(.*)',
        headers: [
          { key: 'Cache-Control', value: 'no-store, no-transform' },
          { key: 'X-Accel-Buffering', value: 'no' },
        ],
      },
    ],
  };

  return JSON.stringify(doc, null, 2);
}

export function generateTunnelScript(): string {
  return `#!/usr/bin/env python3
"""
Run inside Google Colab (T4 15GB) or Kaggle (2x T4 32GB).
Starts Ollama + Cloudflare Tunnel and auto-registers the new URL with your Vercel OpenClaw router.
"""
import json
import os
import re
import subprocess
import time
import urllib.request

PROVIDER = os.environ.get("CLAWMESH_PROVIDER", "colab")  # "colab" or "kaggle"
ACCOUNT_LABEL = os.environ.get("CLAWMESH_ACCOUNT_LABEL", "")  # e.g. "Colab Account 1"
MODEL_ID = os.environ.get("OPENCLAW_LOCAL_MODEL", "qwen2.5:14b-instruct-q4_K_M")
CLAWMESH_URL = os.environ.get("CLAWMESH_VERCEL_URL", "").rstrip("/")
GATEWAY_SECRET = os.environ.get("OPENCLAW_GATEWAY_SECRET", "")

# 1. Install Ollama & cloudflared (skip if cached)
subprocess.run("curl -fsSL https://ollama.com/install.sh | sh", shell=True, check=True)
subprocess.run(
    "wget -q https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 -O /usr/local/bin/cloudflared && chmod +x /usr/local/bin/cloudflared",
    shell=True,
    check=True,
)

# 2. Launch Ollama server bound to localhost:11434
env = os.environ.copy()
env["OLLAMA_HOST"] = "127.0.0.1:11434"
env["OLLAMA_ORIGINS"] = "*"
subprocess.Popen(["ollama", "serve"], env=env)
time.sleep(4)

# 3. Pull model (fast if pre-mounted from Kaggle Dataset)
subprocess.run(["ollama", "pull", MODEL_ID], check=True)

# 4. Start Cloudflare Quick Tunnel and auto-register URL with Vercel ClawMesh
proc = subprocess.Popen(
    ["cloudflared", "tunnel", "--url", "http://127.0.0.1:11434"],
    stdout=subprocess.PIPE,
    stderr=subprocess.STDOUT,
    text=True,
)

registered = False
for line in proc.stdout:
    print(line, end="")
    match = re.search(r"(https://[a-z0-9-]+\\.trycloudflare\\.com)", line)
    if match and not registered:
        tunnel_v1 = match.group(1) + "/v1"
        print(f"\\n[ClawMesh] Live OpenAI Endpoint: {tunnel_v1}")
        if CLAWMESH_URL:
            req = urllib.request.Request(
                f"{CLAWMESH_URL}/api/tunnel/register",
                data=json.dumps({
                    "provider": PROVIDER,
                    "tunnelUrl": tunnel_v1,
                    **({"accountLabel": ACCOUNT_LABEL} if ACCOUNT_LABEL else {}),
                    "activate": False,
                }).encode("utf-8"),
                headers={
                    "Content-Type": "application/json",
                    **({"Authorization": f"Bearer {GATEWAY_SECRET}"} if GATEWAY_SECRET else {}),
                },
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=8) as resp:
                print(f"[ClawMesh] Auto-registered with Vercel: {resp.read().decode()}")
        registered = True
`;
}

export function generateGitHubWatchdogYaml(): string {
  return `name: OpenClaw Auto-Sync & Watchdog

on:
  schedule:
    # Runs every 30 minutes (~1,440 runs/mo, well under GitHub Free's 2,000 Actions mins/mo)
    - cron: "*/30 * * * *"
  workflow_dispatch:

jobs:
  sync-models-and-heal:
    runs-on: ubuntu-latest
    timeout-minutes: 2
    steps:
      - name: Sync NVIDIA NIM, GitHub, Colab & Kaggle Model Catalogs
        env:
          VERCEL_OPENCLAW_URL: \${{ vars.VERCEL_OPENCLAW_URL }}
          OPENCLAW_GATEWAY_SECRET: \${{ secrets.OPENCLAW_GATEWAY_SECRET }}
        run: |
          if [ -z "\$VERCEL_OPENCLAW_URL" ]; then
            echo "VERCEL_OPENCLAW_URL repository variable is not set yet. Add it under Settings -> Secrets and variables -> Actions -> Variables."
            exit 0
          fi

          BASE_URL="\${VERCEL_OPENCLAW_URL%/}"
          if [ -n "\$OPENCLAW_GATEWAY_SECRET" ]; then
            curl -fsS -X POST "\$BASE_URL/api/models/sync?autoHeal=true" \\
              -H "Content-Type: application/json" \\
              -H "Authorization: Bearer \$OPENCLAW_GATEWAY_SECRET" \\
              -o sync_result.json
          else
            curl -fsS -X POST "\$BASE_URL/api/models/sync?autoHeal=true" \\
              -H "Content-Type: application/json" \\
              -o sync_result.json
          fi

          cat sync_result.json
`;
}

export function generateEnvFile(): string {
  return `# Paste these keys into Vercel Dashboard -> Project -> Settings -> Environment Variables
OPENCLAW_GATEWAY_SECRET=replace-with-32-char-random-secret

# Primary: NVIDIA NIM Free Tier (build.nvidia.com)
NVIDIA_API_KEY=nvapi-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx

# Secondary Fallback: GitHub Models & Actions (PAT with models:read)
GITHUB_TOKEN=github_pat_xxxxxxxxxxxxxxxxxxxxxxxx

# OpenRouter Free Tier (openrouter.ai/keys)
OPENROUTER_API_KEY=sk-or-v1-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx

# On-Demand GPU Tunnels: Multiple Google Colab & Kaggle accounts (comma-separated, /v1 optional)
COLAB_TUNNEL_URLS=https://colab-acct1.ngrok-free.app,https://colab-acct2.ngrok-free.app
KAGGLE_TUNNEL_URLS=https://kaggle-acct1.trycloudflare.com/v1,https://kaggle-acct2.trycloudflare.com/v1
TUNNEL_BEARER_TOKEN=shared-tunnel-secret
`;
}
