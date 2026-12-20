import { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Gauge,
  KeyRound,
  Play,
  RefreshCw,
  RotateCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  Zap,
} from 'lucide-react';
import type {
  FreeLlmStrategy,
  KeyPoolSummary,
  RankedRouteCandidate,
  VirtualModelAlias,
} from '../../api/index';

interface FreeLlmHubProps {
  onNavigateTab: (tab: 'tailmate' | 'configs' | 'sandbox') => void;
}

interface FreeLlmStateResponse {
  strategy: FreeLlmStrategy;
  viewStrategy: FreeLlmStrategy;
  virtualAliases: Array<{ id: VirtualModelAlias; strategy: FreeLlmStrategy; description: string }>;
  rankedModels: RankedRouteCandidate[];
  activeCooldowns: RankedRouteCandidate[];
  keyPools: KeyPoolSummary[];
  metrics: {
    totalRouted: number;
    failoversTriggered: number;
    activeBreakers: number;
    healthyModels: number;
    totalModels: number;
    avgCompositeLatencyMs: number;
  };
  endpoints: {
    openaiModels: string;
    openaiChat: string;
    anthropicMessages: string;
    apiAliasChat: string;
    apiAliasMessages: string;
  };
}

const STRATEGIES: Array<{
  id: FreeLlmStrategy;
  label: string;
  alias: string;
  weights: string;
  summary: string;
  Icon: typeof Zap;
}> = [
  {
    id: 'balanced',
    label: 'Balanced',
    alias: 'auto / balanced',
    weights: '33% Speed · 34% Cap · 33% Rel',
    summary: 'All-round default blending latency, model quality, and uptime.',
    Icon: Activity,
  },
  {
    id: 'fastest',
    label: 'Fastest',
    alias: 'fast',
    weights: '65% Speed · 25% Rel · 10% Cap',
    summary: 'Picks the lowest measured TTFT models for snappiest chat replies.',
    Icon: Zap,
  },
  {
    id: 'smartest',
    label: 'Smartest',
    alias: 'smart',
    weights: '65% Cap · 25% Rel · 10% Speed',
    summary: 'Favors 120B/70B/R1/4o tiers for hard coding and reasoning.',
    Icon: Sparkles,
  },
  {
    id: 'reliable',
    label: 'Most Reliable',
    alias: 'reliable',
    weights: '70% Rel · 15% Speed · 15% Cap',
    summary: 'Pins routes with highest success rate and zero recent cooldowns.',
    Icon: ShieldCheck,
  },
  {
    id: 'manual',
    label: 'Manual Order',
    alias: 'custom',
    weights: '70% Fallback Order · 30% Rel',
    summary: 'Follows your Model Switcher primary and fallback cascade strictly.',
    Icon: Gauge,
  },
];

type SnippetTab = 'claude-code' | 'codex' | 'cursor' | 'curl';

export function FreeLlmHub({ onNavigateTab }: FreeLlmHubProps) {
  const [data, setData] = useState<FreeLlmStateResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [snippetTab, setSnippetTab] = useState<SnippetTab>('claude-code');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Live alias tester state
  const [testAlias, setTestAlias] = useState<VirtualModelAlias>('auto');
  const [testProtocol, setTestProtocol] = useState<'openai' | 'anthropic'>('openai');
  const [testPrompt, setTestPrompt] = useState('Reply with one short sentence confirming the active smart route.');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    status: number;
    headers: Record<string, string>;
    body: unknown;
  } | null>(null);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://your-app.vercel.app';

  async function fetchState(silent = false) {
    if (!silent) setLoading(true);
    try {
      const res = await fetch('/api/freellm/state');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as FreeLlmStateResponse;
      setData(json);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach FreeLLM router state.');
    } finally {
      if (!silent) setLoading(false);
    }
  }

  useEffect(() => {
    void fetchState(false);
    const poll = window.setInterval(() => {
      void fetchState(true);
    }, 8000);
    return () => window.clearInterval(poll);
  }, []);

  // Client-side 1s countdown ticker for active cooldown badges
  useEffect(() => {
    const tick = window.setInterval(() => {
      setData((prev) => {
        if (!prev) return prev;
        const hasActive = prev.rankedModels.some((m) => m.cooldownRemainingSec > 0);
        if (!hasActive) return prev;
        const nextRanked = prev.rankedModels.map((m) =>
          m.cooldownRemainingSec > 0
            ? {
                ...m,
                cooldownRemainingSec: m.cooldownRemainingSec - 1,
                available: m.configured && m.cooldownRemainingSec - 1 === 0,
              }
            : m
        );
        const nextCooldowns = nextRanked.filter((m) => m.cooldownRemainingSec > 0);
        return {
          ...prev,
          rankedModels: nextRanked,
          activeCooldowns: nextCooldowns,
          metrics: {
            ...prev.metrics,
            activeBreakers: nextCooldowns.length,
            healthyModels: nextRanked.filter((m) => m.available).length,
          },
        };
      });
    }, 1000);
    return () => window.clearInterval(tick);
  }, []);

  async function handleSelectStrategy(strategy: FreeLlmStrategy) {
    setBusyAction(`strategy:${strategy}`);
    setNotice(null);
    try {
      const res = await fetch('/api/freellm/strategy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ strategy }),
      });
      if (!res.ok) throw new Error(`Failed to update strategy (HTTP ${res.status})`);
      setNotice(`Routing strategy switched to "${strategy}". /v1/chat/completions and /v1/messages now rank using this strategy.`);
      await fetchState(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to switch strategy.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSimulateCooldown(providerId?: string, modelId?: string, statusCode = 429) {
    setBusyAction(modelId ? `sim:${providerId}:${modelId}` : 'sim:top');
    setNotice(null);
    try {
      const res = await fetch('/api/freellm/cooldowns/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ providerId, modelId, statusCode, durationSec: 90 }),
      });
      if (!res.ok) throw new Error(`Simulation failed (HTTP ${res.status})`);
      const json = (await res.json()) as { target: string; status: number; durationSec: number };
      setNotice(
        `Opened ${json.durationSec}s circuit breaker on ${json.target} (HTTP ${json.status}). Next request automatically skips to the highest-ranked healthy route.`
      );
      await fetchState(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to simulate cooldown.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleClearCooldowns(providerId?: string, modelId?: string) {
    setBusyAction(modelId ? `clear:${providerId}:${modelId}` : 'clear:all');
    try {
      const res = await fetch('/api/freellm/cooldowns/clear', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(providerId && modelId ? { providerId, modelId } : {}),
      });
      if (!res.ok) throw new Error(`Clear failed (HTTP ${res.status})`);
      const json = (await res.json()) as { cleared: number };
      setNotice(
        json.cleared > 0
          ? `Cleared ${json.cleared} cooldown breaker(s). Models restored to active rotation.`
          : 'No active cooldown breakers to clear.'
      );
      await fetchState(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear cooldowns.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRotateKey(providerId: 'nvidia' | 'github' | 'openrouter') {
    setBusyAction(`rotate:${providerId}`);
    try {
      const res = await fetch('/api/freellm/keys/rotate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ providerId }),
      });
      if (!res.ok) throw new Error(`Rotation failed (HTTP ${res.status})`);
      const json = (await res.json()) as { activeSlotIndex: number; keyPools: KeyPoolSummary[] };
      setData((prev) => (prev ? { ...prev, keyPools: json.keyPools } : prev));
      setNotice(`Rotated ${providerId.toUpperCase()} active key slot to #${json.activeSlotIndex + 1}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to rotate key slot.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRunAliasTest() {
    setTesting(true);
    setTestResult(null);
    try {
      const url = testProtocol === 'anthropic' ? '/v1/messages' : '/v1/chat/completions';
      const payload =
        testProtocol === 'anthropic'
          ? {
              model: testAlias,
              max_tokens: 180,
              messages: [{ role: 'user', content: testPrompt }],
            }
          : {
              model: testAlias,
              max_tokens: 180,
              messages: [{ role: 'user', content: testPrompt }],
            };

      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = await res.json();
      setTestResult({
        ok: res.ok,
        status: res.status,
        headers: {
          strategy: res.headers.get('X-FreeLLM-Strategy') || '-',
          provider: res.headers.get('X-OpenClaw-Provider') || '-',
          model: res.headers.get('X-OpenClaw-Model') || '-',
          score: res.headers.get('X-FreeLLM-Route-Score') || '-',
          latencyMs: res.headers.get('X-FreeLLM-Latency-Ms') || '-',
          keySlot: res.headers.get('X-FreeLLM-Key-Slot') || '-',
          cooldownSkipped: res.headers.get('X-FreeLLM-Cooldown-Skipped') || '0',
        },
        body,
      });
      await fetchState(true);
    } catch (err) {
      setTestResult({
        ok: false,
        status: 0,
        headers: {},
        body: { error: err instanceof Error ? err.message : 'Network error' },
      });
    } finally {
      setTesting(false);
    }
  }

  function copySnippet(text: string, id: string) {
    void navigator.clipboard.writeText(text);
    setCopiedKey(id);
    window.setTimeout(() => setCopiedKey(null), 1800);
  }

  const snippets: Record<SnippetTab, { title: string; subtitle: string; code: string }> = {
    'claude-code': {
      title: 'Claude Code (Anthropic /v1/messages)',
      subtitle: 'Routes Claude Code native Anthropic wire traffic across your free model pool.',
      code: `export ANTHROPIC_BASE_URL="${origin}"
export ANTHROPIC_AUTH_TOKEN="freellm-local-proxy"
export ANTHROPIC_MODEL="smart"
claude`,
    },
    codex: {
      title: 'OpenAI SDK / Codex CLI (/v1/chat/completions)',
      subtitle: 'Drop-in OpenAI-compatible base URL using virtual aliases: auto, fast, smart, reliable.',
      code: `export OPENAI_BASE_URL="${origin}/v1"
export OPENAI_API_KEY="freellm-local-proxy"

# Node.js / OpenAI SDK
import OpenAI from "openai";
const client = new OpenAI({
  baseURL: "${origin}/v1",
  apiKey: "freellm-local-proxy",
});
const res = await client.chat.completions.create({
  model: "auto", // balanced | fast | smart | reliable
  messages: [{ role: "user", content: "Summarize failover routing." }],
});`,
    },
    cursor: {
      title: 'Cursor / Cline / Continue',
      subtitle: 'Configure custom OpenAI-compatible provider inside your IDE.',
      code: `Base URL:  ${origin}/v1
API Key:   freellm-local-proxy
Models:    auto, fast, smart, reliable, balanced

# Continue config.json snippet
{
  "models": [
    {
      "title": "FreeLLM Auto Router",
      "provider": "openai",
      "model": "smart",
      "apiBase": "${origin}/v1",
      "apiKey": "freellm-local-proxy"
    }
  ]
}`,
    },
    curl: {
      title: 'cURL (Models, OpenAI & Anthropic Wire)',
      subtitle: 'Verify the unified model catalog and both wire protocols directly.',
      code: `# 1) List real models + virtual aliases
curl ${origin}/v1/models

# 2) OpenAI format with virtual alias
curl -X POST ${origin}/v1/chat/completions \\
  -H "Content-Type: application/json" \\
  -d '{"model":"fast","messages":[{"role":"user","content":"Hello!"}]}'

# 3) Anthropic Messages format
curl -X POST ${origin}/v1/messages \\
  -H "Content-Type: application/json" \\
  -d '{"model":"smart","max_tokens":256,"messages":[{"role":"user","content":"Hello!"}]}'`,
    },
  };

  if (loading && !data) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 flex items-center justify-center gap-3 text-sm text-slate-600">
        <RefreshCw className="w-4 h-4 animate-spin text-slate-500" />
        Loading FreeLLM Smart Router telemetry...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <h1 className="text-lg font-bold text-slate-900">FreeLLM Smart Router</h1>
            <span className="px-2 py-0.5 text-[11px] font-mono font-medium rounded bg-slate-900 text-white">
              /v1/chat/completions · /v1/messages · /v1/models
            </span>
          </div>
          <p className="text-xs text-slate-600 max-w-2xl">
            Aggregates your free-tier providers behind unified OpenAI and Anthropic endpoints with live
            latency/reliability scoring, virtual model aliases (<span className="font-mono">auto</span>,{' '}
            <span className="font-mono">fast</span>, <span className="font-mono">smart</span>,{' '}
            <span className="font-mono">reliable</span>), adaptive 429/5xx cooldowns, and multi-key rotation.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void fetchState(false)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => onNavigateTab('tailmate')}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 cursor-pointer"
          >
            <Terminal className="w-3.5 h-3.5" />
            Inspect in TailMate
          </button>
        </div>
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 rounded-xl px-4 py-3 text-xs text-red-800 flex items-center justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="font-medium underline cursor-pointer">
            Dismiss
          </button>
        </div>
      )}

      {notice && (
        <div className="bg-teal-50 border border-teal-200 rounded-xl px-4 py-3 text-xs text-teal-900 flex items-center justify-between gap-3">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="font-medium underline cursor-pointer shrink-0">
            Dismiss
          </button>
        </div>
      )}

      {/* KPI Summary Strip */}
      {data && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-medium text-slate-500">Active Strategy</p>
            <p className="mt-1 text-xl font-bold text-slate-900 capitalize">{data.strategy}</p>
            <p className="mt-1 text-[11px] font-mono text-slate-500">
              {data.metrics.totalRouted} routed · {data.metrics.failoversTriggered} failovers
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-medium text-slate-500">Healthy Routes</p>
            <p className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-900">
              {data.metrics.healthyModels}
              <span className="text-sm font-normal text-slate-400"> / {data.metrics.totalModels}</span>
            </p>
            <p className="mt-1 text-[11px] text-slate-500">Configured &amp; ready for traffic</p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-medium text-slate-500">Active Cooldown Breakers</p>
            <p
              className={`mt-1 text-xl font-bold font-mono tabular-nums ${
                data.metrics.activeBreakers > 0 ? 'text-amber-700' : 'text-emerald-700'
              }`}
            >
              {data.metrics.activeBreakers}
            </p>
            <p className="mt-1 text-[11px] text-slate-500">Auto-skipping 429 / 5xx / dead models</p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-medium text-slate-500">Avg Healthy Latency</p>
            <p className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-900">
              {data.metrics.avgCompositeLatencyMs > 0 ? `${data.metrics.avgCompositeLatencyMs} ms` : '—'}
            </p>
            <p className="mt-1 text-[11px] text-slate-500">Live EMA across ready routes</p>
          </div>
        </div>
      )}

      {/* Strategy Selector */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900">Routing Strategy &amp; Virtual Model Aliases</h2>
          <span className="text-xs text-slate-500">Override per request by sending alias as model name</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {STRATEGIES.map(({ id, label, alias, weights, summary, Icon }) => {
            const active = data?.strategy === id;
            return (
              <button
                key={id}
                type="button"
                disabled={busyAction === `strategy:${id}`}
                onClick={() => void handleSelectStrategy(id)}
                className={`text-left p-4 rounded-xl border transition-colors cursor-pointer ${
                  active
                    ? 'bg-slate-900 text-white border-slate-900 shadow-sm'
                    : 'bg-white text-slate-900 border-slate-200 hover:border-slate-400'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <Icon className={`w-4 h-4 ${active ? 'text-teal-300' : 'text-slate-600'}`} />
                  <span
                    className={`text-[10px] font-mono px-1.5 py-0.5 rounded ${
                      active ? 'bg-white/15 text-white' : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {alias}
                  </span>
                </div>
                <p className="mt-2.5 text-sm font-semibold">{label}</p>
                <p className={`mt-1 text-[11px] leading-snug ${active ? 'text-slate-300' : 'text-slate-500'}`}>
                  {summary}
                </p>
                <p className={`mt-2 text-[10px] font-mono ${active ? 'text-slate-400' : 'text-slate-400'}`}>
                  {weights}
                </p>
              </button>
            );
          })}
        </div>
      </section>

      {/* Live Ranked Model Leaderboard & Adaptive Cooldown Controls */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Live Ranked Fallback Chain{' '}
              <span className="font-mono text-xs font-normal text-slate-500">({data?.strategy || 'balanced'})</span>
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Requests cascade top-to-bottom automatically. Cooling-down or dead routes sink immediately.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleSimulateCooldown(undefined, undefined, 429)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100 disabled:opacity-60 cursor-pointer"
            >
              <ShieldAlert className="w-3.5 h-3.5" />
              Simulate 429 Cooldown
            </button>
            <button
              type="button"
              disabled={busyAction !== null || (data?.metrics.activeBreakers || 0) === 0}
              onClick={() => void handleClearCooldowns()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
            >
              <RotateCw className="w-3.5 h-3.5" />
              Reset Breakers
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase tracking-wide">
                <th className="py-2.5 px-4">#</th>
                <th className="py-2.5 px-4">Model / Provider</th>
                <th className="py-2.5 px-4">Score</th>
                <th className="py-2.5 px-4">Speed</th>
                <th className="py-2.5 px-4">Capability</th>
                <th className="py-2.5 px-4">Reliability</th>
                <th className="py-2.5 px-4">Status</th>
                <th className="py-2.5 px-4 text-right">Circuit Control</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {(data?.rankedModels || []).map((m, idx) => (
                <tr key={`${m.providerId}-${m.modelId}`} className="hover:bg-slate-50/70">
                  <td className="py-3 px-4 font-mono text-slate-400 tabular-nums">{idx + 1}</td>
                  <td className="py-3 px-4">
                    <div className="font-semibold text-slate-900">{m.label}</div>
                    <div className="text-[11px] font-mono text-slate-500 flex items-center gap-2">
                      <span>{m.providerId}/{m.modelId}</span>
                      {m.totalKeySlots > 1 && (
                        <span className="px-1.5 py-0.2 rounded bg-slate-100 text-slate-600">
                          key #{m.activeKeySlot + 1}/{m.totalKeySlots}
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="py-3 px-4">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-bold tabular-nums text-slate-900 w-7">
                        {m.compositeScore}
                      </span>
                      <div className="w-16 h-1.5 rounded-full bg-slate-200 overflow-hidden">
                        <div
                          className={`h-full rounded-full ${
                            m.cooldownRemainingSec > 0 ? 'bg-amber-500' : 'bg-slate-900'
                          }`}
                          style={{ width: `${Math.min(100, m.compositeScore)}%` }}
                        />
                      </div>
                    </div>
                  </td>
                  <td className="py-3 px-4 font-mono tabular-nums text-slate-700">
                    {m.avgLatencyMs}ms <span className="text-slate-400">({m.speedScore})</span>
                  </td>
                  <td className="py-3 px-4 font-mono tabular-nums text-slate-700">{m.capabilityScore}</td>
                  <td className="py-3 px-4 font-mono tabular-nums text-slate-700">
                    {m.reliabilityScore}%
                    {m.rateLimitCount > 0 && (
                      <span className="ml-1.5 text-[10px] text-amber-700">({m.rateLimitCount}×429)</span>
                    )}
                  </td>
                  <td className="py-3 px-4 whitespace-nowrap">
                    {m.cooldownRemainingSec > 0 ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-amber-100 text-amber-900">
                        <AlertTriangle className="w-3 h-3" />
                        {m.cooldownType === 'dead' ? 'Dead' : 'Cooldown'} {m.cooldownRemainingSec}s
                      </span>
                    ) : m.configured ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-emerald-50 text-emerald-800 border border-emerald-200">
                        <CheckCircle2 className="w-3 h-3" />
                        Ready
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-slate-100 text-slate-500">
                        Env Missing
                      </span>
                    )}
                  </td>
                  <td className="py-3 px-4 text-right whitespace-nowrap">
                    {m.cooldownRemainingSec > 0 ? (
                      <button
                        type="button"
                        onClick={() => void handleClearCooldowns(m.providerId, m.modelId)}
                        className="px-2.5 py-1 text-[11px] font-medium rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        Clear
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleSimulateCooldown(m.providerId, m.modelId, 429)}
                        className="px-2.5 py-1 text-[11px] font-medium rounded border border-slate-200 bg-white text-slate-600 hover:border-amber-300 hover:text-amber-800 hover:bg-amber-50 cursor-pointer"
                      >
                        Trip 429
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Server-Side Multi-Key Rotation Pools + Live Alias Tester */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Key Rotation Pools */}
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-slate-700" />
                Multi-Key Rotation Pools (Server Env)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Keys stay strictly server-side in environment variables (comma-separated plural vars enable
                automatic rotation on HTTP 429).
              </p>
            </div>
          </div>

          <div className="space-y-3">
            {(data?.keyPools || []).map((pool) => (
              <div key={pool.providerId} className="border border-slate-200 rounded-lg p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <span className="text-xs font-bold uppercase text-slate-900">{pool.providerId}</span>
                    <span className="ml-2 text-[11px] font-mono text-slate-500">
                      {pool.envVarsChecked.join(' · ')}
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={pool.totalSlots <= 1 || busyAction === `rotate:${pool.providerId}`}
                    onClick={() => void handleRotateKey(pool.providerId)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                  >
                    <RotateCw className="w-3 h-3" />
                    Rotate Slot
                  </button>
                </div>

                <div className="flex flex-wrap gap-2">
                  {pool.slots.map((slot) => {
                    const isActive = slot.configured && slot.slotIndex === pool.activeSlotIndex;
                    return (
                      <div
                        key={`${pool.providerId}-${slot.slotIndex}`}
                        className={`px-2.5 py-1.5 rounded-md border text-[11px] font-mono flex items-center gap-2 ${
                          !slot.configured
                            ? 'bg-slate-50 border-slate-200 text-slate-400'
                            : slot.cooldownRemainingSec > 0
                            ? 'bg-amber-50 border-amber-300 text-amber-900'
                            : isActive
                            ? 'bg-slate-900 border-slate-900 text-white'
                            : 'bg-white border-slate-200 text-slate-700'
                        }`}
                      >
                        <span>#{slot.slotIndex + 1}</span>
                        <span>{slot.maskedHint}</span>
                        {slot.cooldownRemainingSec > 0 && <span>({slot.cooldownRemainingSec}s)</span>}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Live Virtual Alias Tester */}
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              <Play className="w-4 h-4 text-slate-700" />
              Test Virtual Alias &amp; Wire Protocol
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Fires a live request through your unified endpoint and captures the winning route headers in TailMate.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1 text-xs">
              <span className="font-medium text-slate-700">Wire Protocol</span>
              <select
                value={testProtocol}
                onChange={(e) => setTestProtocol(e.target.value as 'openai' | 'anthropic')}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-mono text-slate-900"
              >
                <option value="openai">OpenAI /v1/chat/completions</option>
                <option value="anthropic">Anthropic /v1/messages</option>
              </select>
            </label>
            <label className="space-y-1 text-xs">
              <span className="font-medium text-slate-700">Virtual Alias</span>
              <select
                value={testAlias}
                onChange={(e) => setTestAlias(e.target.value as VirtualModelAlias)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-mono text-slate-900"
              >
                <option value="auto">auto (balanced)</option>
                <option value="fast">fast (lowest latency)</option>
                <option value="smart">smart (highest capability)</option>
                <option value="reliable">reliable (highest uptime)</option>
                <option value="balanced">balanced</option>
              </select>
            </label>
          </div>

          <label className="block space-y-1 text-xs">
            <span className="font-medium text-slate-700">Prompt</span>
            <input
              type="text"
              value={testPrompt}
              onChange={(e) => setTestPrompt(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs text-slate-900"
            />
          </label>

          <button
            type="button"
            disabled={testing || !testPrompt.trim()}
            onClick={() => void handleRunAliasTest()}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-60 cursor-pointer"
          >
            {testing ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
            {testing
              ? 'Routing request...'
              : `Send via ${testProtocol === 'anthropic' ? '/v1/messages' : '/v1/chat/completions'}`}
          </button>

          {testResult && (
            <div className="border border-slate-200 rounded-lg overflow-hidden">
              <div
                className={`px-3 py-2 text-[11px] font-mono flex flex-wrap items-center gap-x-3 gap-y-1 border-b ${
                  testResult.ok
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-amber-50 border-amber-200 text-amber-900'
                }`}
              >
                <span className="font-bold">HTTP {testResult.status}</span>
                {testResult.headers.provider && (
                  <span>
                    Route: {testResult.headers.provider}/{testResult.headers.model}
                  </span>
                )}
                {testResult.headers.strategy && <span>Strategy: {testResult.headers.strategy}</span>}
                {testResult.headers.score && <span>Score: {testResult.headers.score}</span>}
                {testResult.headers.latencyMs && <span>Latency: {testResult.headers.latencyMs}ms</span>}
                {testResult.headers.cooldownSkipped && (
                  <span>Skipped: {testResult.headers.cooldownSkipped}</span>
                )}
              </div>
              <pre className="p-3 bg-slate-950 text-slate-100 text-[11px] font-mono overflow-x-auto max-h-44">
                {JSON.stringify(testResult.body, null, 2)}
              </pre>
            </div>
          )}
        </section>
      </div>

      {/* Coding Agent Launchers & Universal Endpoints */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Coding Agent Launchers &amp; Wire Snippets</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Connect Claude Code, Codex CLI, Cursor, Continue, or any OpenAI/Anthropic SDK to this unified gateway.
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ['claude-code', 'Claude Code'],
                ['codex', 'OpenAI / Codex'],
                ['cursor', 'Cursor / Continue'],
                ['curl', 'cURL'],
              ] as Array<[SnippetTab, string]>
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setSnippetTab(id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors cursor-pointer ${
                  snippetTab === id
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="p-5 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-xs font-semibold text-slate-900">{snippets[snippetTab].title}</h3>
              <p className="text-xs text-slate-500">{snippets[snippetTab].subtitle}</p>
            </div>
            <button
              type="button"
              onClick={() => copySnippet(snippets[snippetTab].code, snippetTab)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 shrink-0 cursor-pointer"
            >
              {copiedKey === snippetTab ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  Copy
                </>
              )}
            </button>
          </div>
          <pre className="p-4 rounded-lg bg-slate-950 text-slate-100 text-xs font-mono overflow-x-auto leading-relaxed">
            {snippets[snippetTab].code}
          </pre>
        </div>
      </section>
    </div>
  );
}
