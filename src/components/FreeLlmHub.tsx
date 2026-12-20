import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Check,
  CheckCircle2,
  Copy,
  Gauge,
  KeyRound,
  Layers,
  Lock,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  Unlock,
  Zap,
} from 'lucide-react';
import type {
  CustomFallbackChain,
  FreeLlmStrategy,
  GatewayRouteTrace,
  GatewayTokenPublic,
  KeyPoolSummary,
  RankedRouteCandidate,
  TokenScope,
  VirtualModelAlias,
} from '../../api/index';

interface FreeLlmHubProps {
  onNavigateTab: (tab: 'tailmate' | 'configs' | 'sandbox') => void;
}

interface FreeLlmStateResponse {
  strategy: FreeLlmStrategy;
  viewStrategy: FreeLlmStrategy;
  authMode: 'optional' | 'required';
  virtualAliases: Array<{ id: VirtualModelAlias; strategy: FreeLlmStrategy; description: string }>;
  customChains: CustomFallbackChain[];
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
    totalPromptTokens: number;
    totalCompletionTokens: number;
    totalTokens: number;
    rateLimitsCaught: number;
    activeTokensCount: number;
  };
}

interface TokensResponse {
  authMode: 'optional' | 'required';
  masterEnvConfigured: boolean;
  tokens: GatewayTokenPublic[];
}

interface AnalyticsResponse {
  summary: {
    totalRequests: number;
    successRate: number;
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    failoversTriggered: number;
    rateLimitsCaught: number;
  };
  providers: Array<{
    providerId: string;
    requests: number;
    successes: number;
    errors: number;
    rateLimits: number;
    successRate: number;
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    avgLatencyMs: number;
  }>;
  recentTraces: GatewayRouteTrace[];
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
    alias: 'auto:balanced',
    weights: '33% Speed · 34% Cap · 33% Rel',
    summary: 'All-round default blending latency, model quality, and uptime.',
    Icon: Activity,
  },
  {
    id: 'fastest',
    label: 'Fastest',
    alias: 'auto:fast',
    weights: '65% Speed · 25% Rel · 10% Cap',
    summary: 'Picks lowest measured TTFT models for snappiest chat replies.',
    Icon: Zap,
  },
  {
    id: 'smartest',
    label: 'Smartest',
    alias: 'auto:smart',
    weights: '65% Cap · 25% Rel · 10% Speed',
    summary: 'Favors 120B/70B/R1/4o tiers for hard coding and reasoning.',
    Icon: Sparkles,
  },
  {
    id: 'reliable',
    label: 'Most Reliable',
    alias: 'auto:reliable',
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

type HubSubTab = 'router' | 'tokens' | 'analytics' | 'playground';
type SnippetTab = 'claude-code' | 'codex' | 'cursor' | 'curl';
type WireProtocol = 'chat' | 'responses' | 'messages' | 'completions' | 'embeddings';

export function FreeLlmHub({ onNavigateTab }: FreeLlmHubProps) {
  const [subTab, setSubTab] = useState<HubSubTab>('router');
  const [data, setData] = useState<FreeLlmStateResponse | null>(null);
  const [tokensData, setTokensData] = useState<TokensResponse>({
    authMode: 'optional',
    masterEnvConfigured: false,
    tokens: [],
  });
  const [analytics, setAnalytics] = useState<AnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Token creation state
  const [newTokenLabel, setNewTokenLabel] = useState('Claude Code Dev');
  const [newTokenScope, setNewTokenScope] = useState<TokenScope>('all');
  const [newTokenRpm, setNewTokenRpm] = useState('60');
  const [newTokenBudget, setNewTokenBudget] = useState('250000');
  const [revealedToken, setRevealedToken] = useState<{ label: string; value: string } | null>(null);

  // Custom chain creation state
  const [chainName, setChainName] = useState('');
  const [chainDesc, setChainDesc] = useState('');
  const [chainModels, setChainModels] = useState<string[]>([]);

  // Playground / launcher state
  const [snippetTab, setSnippetTab] = useState<SnippetTab>('claude-code');
  const [testProtocol, setTestProtocol] = useState<WireProtocol>('chat');
  const [testModel, setTestModel] = useState('auto:smart');
  const [testBearerToken, setTestBearerToken] = useState('');
  const [testPrompt, setTestPrompt] = useState('Reply with one short sentence confirming the active smart route.');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    status: number;
    headers: Record<string, string>;
    body: unknown;
  } | null>(null);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://your-app.vercel.app';
  const STRATEGY_STORAGE_KEY = 'freellm_selected_strategy_v1';
  const VALID_STRATEGIES: FreeLlmStrategy[] = ['manual', 'balanced', 'fastest', 'smartest', 'reliable'];

  const selectedStrategyRef = useRef<FreeLlmStrategy | null>(
    (() => {
      try {
        const raw = localStorage.getItem(STRATEGY_STORAGE_KEY) as FreeLlmStrategy | null;
        return raw && VALID_STRATEGIES.includes(raw) ? raw : null;
      } catch {
        return null;
      }
    })()
  );
  const fetchSeqRef = useRef(0);

  async function fetchAll(silent = false) {
    const seq = ++fetchSeqRef.current;
    if (!silent) setLoading(true);
    try {
      const pinnedStrategy = selectedStrategyRef.current;
      const stateUrl = pinnedStrategy
        ? `/api/freellm/state?strategy=${encodeURIComponent(pinnedStrategy)}`
        : '/api/freellm/state';
      const [stateRes, tokRes, anaRes] = await Promise.all([
        fetch(stateUrl, { cache: 'no-store' }),
        fetch('/api/freellm/tokens', { cache: 'no-store' }),
        fetch('/api/freellm/analytics', { cache: 'no-store' }),
      ]);
      if (!stateRes.ok) throw new Error(`HTTP ${stateRes.status}`);
      const [stateJson, tokJson, anaJson] = await Promise.all([
        stateRes.json() as Promise<FreeLlmStateResponse>,
        tokRes.ok ? (tokRes.json() as Promise<TokensResponse>) : Promise.resolve(tokensData),
        anaRes.ok ? (anaRes.json() as Promise<AnalyticsResponse>) : Promise.resolve(analytics),
      ]);
      // Drop stale overlapping poll responses so user clicks never flip back
      if (seq !== fetchSeqRef.current) return;
      setData(
        pinnedStrategy
          ? { ...stateJson, strategy: pinnedStrategy }
          : stateJson
      );
      setTokensData(tokJson);
      if (anaJson) setAnalytics(anaJson);
      setError(null);
    } catch (err) {
      if (seq === fetchSeqRef.current) {
        setError(err instanceof Error ? err.message : 'Unable to reach FreeLLM router state.');
      }
    } finally {
      if (!silent && seq === fetchSeqRef.current) setLoading(false);
    }
  }

  useEffect(() => {
    void fetchAll(false);
    const poll = window.setInterval(() => {
      void fetchAll(true);
    }, 8000);
    return () => window.clearInterval(poll);
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

  function copySnippet(text: string, id: string) {
    void navigator.clipboard.writeText(text);
    setCopiedKey(id);
    window.setTimeout(() => setCopiedKey(null), 1800);
  }

  async function handleSelectStrategy(strategy: FreeLlmStrategy) {
    // Cancel any in-flight poll responses and persist choice locally immediately
    fetchSeqRef.current += 1;
    selectedStrategyRef.current = strategy;
    try {
      localStorage.setItem(STRATEGY_STORAGE_KEY, strategy);
    } catch {
      // ignore quota errors
    }
    setData((prev) => (prev ? { ...prev, strategy, viewStrategy: strategy } : prev));
    setBusyAction(`strategy:${strategy}`);
    setNotice(null);
    try {
      const res = await fetch('/api/freellm/strategy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ strategy }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { strategy: FreeLlmStrategy; rankedModels?: RankedRouteCandidate[] };
      setData((prev) =>
        prev
          ? {
              ...prev,
              strategy: json.strategy,
              viewStrategy: json.strategy,
              rankedModels: Array.isArray(json.rankedModels) && json.rankedModels.length > 0 ? json.rankedModels : prev.rankedModels,
            }
          : prev
      );
      setNotice(`Routing strategy locked to "${strategy}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to switch strategy.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSimulateCooldown(providerId?: string, modelId?: string) {
    setBusyAction(modelId ? `sim:${providerId}:${modelId}` : 'sim:top');
    try {
      const res = await fetch('/api/freellm/cooldowns/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ providerId, modelId, statusCode: 429, durationSec: 90 }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { target: string; durationSec: number };
      setNotice(`Opened ${json.durationSec}s circuit breaker on ${json.target}. Traffic skips automatically to the next healthy route.`);
      await fetchAll(true);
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
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { cleared: number };
      setNotice(json.cleared > 0 ? `Cleared ${json.cleared} cooldown breaker(s).` : 'No active breakers to clear.');
      await fetchAll(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear cooldowns.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRotateProviderKey(providerId: 'nvidia' | 'github' | 'openrouter') {
    setBusyAction(`rotate:${providerId}`);
    try {
      const res = await fetch('/api/freellm/keys/rotate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ providerId }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { activeSlotIndex: number; keyPools: KeyPoolSummary[] };
      setData((prev) => (prev ? { ...prev, keyPools: json.keyPools } : prev));
      setNotice(`Rotated ${providerId.toUpperCase()} key slot to #${json.activeSlotIndex + 1}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to rotate key slot.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleCreateToken(e: React.FormEvent) {
    e.preventDefault();
    setBusyAction('token:create');
    setError(null);
    try {
      const res = await fetch('/api/freellm/tokens', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: newTokenLabel,
          allowedScope: newTokenScope,
          rpmLimit: Math.max(0, Number(newTokenRpm) || 0),
          dailyTokenBudget: Math.max(0, Number(newTokenBudget) || 0),
        }),
      });
      const json = (await res.json()) as { token?: GatewayTokenPublic; plaintextToken?: string; error?: string };
      if (!res.ok || !json.plaintextToken || !json.token) {
        throw new Error(json.error || `HTTP ${res.status}`);
      }
      setRevealedToken({ label: json.token.label, value: json.plaintextToken });
      setTestBearerToken(json.plaintextToken);
      setNotice(`Created API token "${json.token.label}". Copy it now — it is stored as a SHA-256 hash and will not be shown again.`);
      await fetchAll(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create API token.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleToggleAuthMode(nextMode: 'optional' | 'required') {
    setBusyAction('token:authmode');
    try {
      const res = await fetch('/api/freellm/tokens/auth-mode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: nextMode }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setTokensData((prev) => ({ ...prev, authMode: nextMode }));
      setNotice(
        nextMode === 'required'
          ? 'Strict Bearer token auth ENABLED on all /v1/* endpoints. Unauthenticated calls now receive HTTP 401.'
          : 'Auth mode set to optional. Calls without a token are allowed; freellmapi-* tokens are still validated and metered.'
      );
      await fetchAll(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to toggle auth mode.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleToggleToken(id: string, enabled: boolean) {
    setBusyAction(`tok:toggle:${id}`);
    try {
      const res = await fetch('/api/freellm/tokens/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, enabled }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await fetchAll(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update token.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRotateGatewayToken(id: string, label: string) {
    setBusyAction(`tok:rotate:${id}`);
    try {
      const res = await fetch('/api/freellm/tokens/rotate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      const json = (await res.json()) as { plaintextToken?: string; error?: string };
      if (!res.ok || !json.plaintextToken) throw new Error(json.error || `HTTP ${res.status}`);
      setRevealedToken({ label: `${label} (rotated)`, value: json.plaintextToken });
      setTestBearerToken(json.plaintextToken);
      setNotice(`Rotated "${label}". Previous token value is immediately invalidated.`);
      await fetchAll(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to rotate token.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDeleteToken(id: string) {
    setBusyAction(`tok:del:${id}`);
    try {
      const res = await fetch(`/api/freellm/tokens?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setNotice('API token revoked and removed.');
      await fetchAll(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke token.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleCreateChain(e: React.FormEvent) {
    e.preventDefault();
    if (!chainName.trim() || chainModels.length === 0) return;
    setBusyAction('chain:create');
    try {
      const res = await fetch('/api/freellm/chains', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: chainName.trim(),
          description: chainDesc.trim(),
          models: chainModels,
        }),
      });
      const json = (await res.json()) as { error?: string; chain?: CustomFallbackChain };
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      setChainName('');
      setChainDesc('');
      setChainModels([]);
      setNotice(`Saved custom fallback chain "${json.chain?.id}". Use it directly as the "model" parameter on any /v1/* endpoint.`);
      await fetchAll(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save chain.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDeleteChain(id: string) {
    setBusyAction(`chain:del:${id}`);
    try {
      const res = await fetch(`/api/freellm/chains?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setNotice(`Removed fallback chain "${id}".`);
      await fetchAll(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete chain.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRunPlaygroundTest() {
    setTesting(true);
    setTestResult(null);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (testBearerToken.trim()) {
        headers.Authorization = `Bearer ${testBearerToken.trim()}`;
      }

      let url = '/v1/chat/completions';
      let payload: Record<string, unknown> = {};
      if (testProtocol === 'chat') {
        url = '/v1/chat/completions';
        payload = { model: testModel, max_tokens: 200, messages: [{ role: 'user', content: testPrompt }] };
      } else if (testProtocol === 'responses') {
        url = '/v1/responses';
        payload = { model: testModel, max_output_tokens: 200, input: testPrompt };
      } else if (testProtocol === 'messages') {
        url = '/v1/messages';
        payload = { model: testModel, max_tokens: 200, messages: [{ role: 'user', content: testPrompt }] };
      } else if (testProtocol === 'completions') {
        url = '/v1/completions';
        payload = { model: testModel, max_tokens: 180, prompt: testPrompt };
      } else {
        url = '/v1/embeddings';
        payload = { model: 'nvidia/nv-embedqa-e5-v5', input: testPrompt };
      }

      const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(payload) });
      const body = await res.json();
      setTestResult({
        ok: res.ok,
        status: res.status,
        headers: {
          routedVia: res.headers.get('X-Routed-Via') || '-',
          strategy: res.headers.get('X-FreeLLM-Strategy') || '-',
          score: res.headers.get('X-FreeLLM-Route-Score') || '-',
          latencyMs: res.headers.get('X-FreeLLM-Latency-Ms') || '-',
          keySlot: res.headers.get('X-FreeLLM-Key-Slot') || '-',
          cooldownSkipped: res.headers.get('X-FreeLLM-Cooldown-Skipped') || '0',
        },
        body,
      });
      await fetchAll(true);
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

  const hasRevealedToken = Boolean(revealedToken?.value);
  const exampleToken = revealedToken?.value || 'YOUR_TOKEN_HERE';

  const snippets: Record<SnippetTab, { title: string; subtitle: string; code: string }> = {
    'claude-code': {
      title: 'Claude Code (Anthropic /v1/messages)',
      subtitle: hasRevealedToken
        ? 'Uses your newly issued unmasked token. Unsets ANTHROPIC_API_KEY so Claude Code sends this token instead of a stale Anthropic key.'
        : 'Generate a token in API Tokens tab to auto-fill it here (never paste the masked ... preview).',
      code: `unset ANTHROPIC_API_KEY
export ANTHROPIC_BASE_URL="${origin}"
export ANTHROPIC_AUTH_TOKEN="${exampleToken}"
export ANTHROPIC_MODEL="auto:smart"
claude`,
    },
    codex: {
      title: 'OpenAI SDK / Codex CLI (/v1/chat/completions & /v1/responses)',
      subtitle: 'Works with virtual aliases (auto:smart, auto:fast, auto:reliable) or custom fallback chains (coding-fast).',
      code: `export OPENAI_BASE_URL="${origin}/v1"
export OPENAI_API_KEY="${exampleToken}"

import OpenAI from "openai";
const client = new OpenAI({
  baseURL: "${origin}/v1",
  apiKey: "${exampleToken}",
});
const res = await client.chat.completions.create({
  model: "coding-fast", // or auto, auto:smart, auto:fast, auto:reliable
  messages: [{ role: "user", content: "Explain circuit-breaker failover." }],
});`,
    },
    cursor: {
      title: 'Cursor / Cline / Continue',
      subtitle: 'Configure custom OpenAI-compatible provider with your single unified gateway token.',
      code: `Base URL:  ${origin}/v1
API Key:   ${exampleToken}
Models:    auto, auto:smart, auto:fast, auto:reliable, coding-fast, reasoning-pro`,
    },
    curl: {
      title: 'cURL — All Unified Wire Endpoints',
      subtitle: 'Test auth, model discovery, chat, responses, Anthropic messages, legacy completions, and embeddings.',
      code: `# 1) Model catalog (aliases + custom chains + live models)
curl ${origin}/v1/models -H "Authorization: Bearer ${exampleToken}"

# 2) OpenAI Chat Completions
curl -X POST ${origin}/v1/chat/completions \\
  -H "Authorization: Bearer ${exampleToken}" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"auto:fast","messages":[{"role":"user","content":"Hi!"}]}'

# 3) OpenAI Responses API
curl -X POST ${origin}/v1/responses \\
  -H "Authorization: Bearer ${exampleToken}" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"auto:smart","input":"Summarize zero-cost LLM routing."}'

# 4) Anthropic Messages API
curl -X POST ${origin}/v1/messages \\
  -H "x-api-key: ${exampleToken}" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"reasoning-pro","max_tokens":256,"messages":[{"role":"user","content":"Hello!"}]}'`,
    },
  };

  if (loading && !data) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 flex items-center justify-center gap-3 text-sm text-slate-600">
        <RefreshCw className="w-4 h-4 animate-spin text-slate-500" />
        Loading FreeLLM API Gateway...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header + Sub-Tab Navigation */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-lg font-bold text-slate-900">FreeLLM API Gateway</h1>
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded border ${
                  tokensData.authMode === 'required'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-slate-100 border-slate-200 text-slate-700'
                }`}
              >
                {tokensData.authMode === 'required' ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                {tokensData.authMode === 'required' ? 'Token Auth Enforced' : 'Open / Optional Auth'}
              </span>
            </div>
            <p className="text-xs text-slate-600 max-w-3xl">
              Single unified gateway exposing <span className="font-mono">/v1/chat/completions</span>,{' '}
              <span className="font-mono">/v1/responses</span>, <span className="font-mono">/v1/messages</span>,{' '}
              <span className="font-mono">/v1/completions</span>, <span className="font-mono">/v1/embeddings</span>, and{' '}
              <span className="font-mono">/v1/models</span> with hashed <span className="font-mono">freellmapi-*</span>{' '}
              tokens, custom fallback chains, cooldown breakers, and live token analytics.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void fetchAll(false)}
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
              TailMate Logs
            </button>
          </div>
        </div>

        {/* Sub-Tabs */}
        <div className="px-5 border-t border-slate-200 flex gap-1 overflow-x-auto bg-slate-50/60">
          {(
            [
              ['router', 'Router & Chains', Layers],
              ['tokens', `API Tokens (${tokensData.tokens.length})`, KeyRound],
              ['analytics', 'Analytics', BarChart3],
              ['playground', 'Playground & Launchers', Play],
            ] as Array<[HubSubTab, string, typeof Layers]>
          ).map(([id, label, Icon]) => {
            const active = subTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setSubTab(id)}
                className={`inline-flex items-center gap-2 px-4 py-3 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'border-slate-900 text-slate-900'
                    : 'border-transparent text-slate-500 hover:text-slate-800'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {label}
              </button>
            );
          })}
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

      {/* One-Time Plaintext Token Reveal Banner */}
      {revealedToken && (
        <div className="bg-slate-900 text-white border border-slate-800 rounded-xl p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs font-semibold">
              <KeyRound className="w-4 h-4 text-teal-300" />
              <span>Copy API Token for &ldquo;{revealedToken.label}&rdquo; — shown once only</span>
            </div>
            <button
              type="button"
              onClick={() => setRevealedToken(null)}
              className="text-xs text-slate-400 hover:text-white underline cursor-pointer"
            >
              Hide
            </button>
          </div>
          <div className="flex items-center gap-2">
            <code className="flex-1 px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 font-mono text-xs text-teal-200 break-all">
              {revealedToken.value}
            </code>
            <button
              type="button"
              onClick={() => copySnippet(revealedToken.value, 'revealed')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-white text-slate-900 hover:bg-slate-100 shrink-0 cursor-pointer"
            >
              {copiedKey === 'revealed' ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedKey === 'revealed' ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>
      )}

      {/* KPI Summary Strip */}
      {data && (
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-medium text-slate-500">Active Strategy</p>
            <p className="mt-1 text-lg font-bold text-slate-900 capitalize">{data.strategy}</p>
            <p className="mt-0.5 text-[11px] font-mono text-slate-500">
              {data.metrics.failoversTriggered} failovers
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-medium text-slate-500">Healthy Routes</p>
            <p className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900">
              {data.metrics.healthyModels}
              <span className="text-sm font-normal text-slate-400"> / {data.metrics.totalModels}</span>
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500">{data.metrics.activeBreakers} cooling down</p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-medium text-slate-500">Total Tokens</p>
            <p className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900">
              {data.metrics.totalTokens.toLocaleString()}
            </p>
            <p className="mt-0.5 text-[11px] font-mono text-slate-500">
              {data.metrics.totalPromptTokens.toLocaleString()} in · {data.metrics.totalCompletionTokens.toLocaleString()} out
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-medium text-slate-500">Active API Tokens</p>
            <p className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900">
              {data.metrics.activeTokensCount}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500">SHA-256 hashed at rest</p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-medium text-slate-500">Avg Healthy Latency</p>
            <p className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900">
              {data.metrics.avgCompositeLatencyMs > 0 ? `${data.metrics.avgCompositeLatencyMs} ms` : '—'}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500">{data.metrics.rateLimitsCaught} HTTP 429s caught</p>
          </div>
        </div>
      )}

      {/* ---------------- SUB-TAB 1: ROUTER & CHAINS ---------------- */}
      {subTab === 'router' && data && (
        <div className="space-y-6">
          {/* Strategy Picker */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">Routing Strategy &amp; Virtual Aliases</h2>
              <span className="text-xs text-slate-500">Pass any alias as model in /v1/* requests</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              {STRATEGIES.map(({ id, label, alias, weights, summary, Icon }) => {
                const active = data.strategy === id;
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
                    <p className="mt-2 text-[10px] font-mono text-slate-400">{weights}</p>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Ranked Leaderboard */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Live Ranked Fallback Chain{' '}
                  <span className="font-mono text-xs font-normal text-slate-500">({data.strategy})</span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Cooling-down or dead routes sink automatically until their adaptive timer expires.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleSimulateCooldown()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100 disabled:opacity-60 cursor-pointer"
                >
                  <ShieldAlert className="w-3.5 h-3.5" />
                  Simulate 429 Failover
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null || data.metrics.activeBreakers === 0}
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
                    <th className="py-2.5 px-4">Cap</th>
                    <th className="py-2.5 px-4">Rel</th>
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-4 text-right">Breaker</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {data.rankedModels.map((m, idx) => (
                    <tr key={`${m.providerId}-${m.modelId}`} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-4 font-mono text-slate-400 tabular-nums">{idx + 1}</td>
                      <td className="py-2.5 px-4">
                        <div className="font-semibold text-slate-900">{m.label}</div>
                        <div className="text-[11px] font-mono text-slate-500 flex items-center gap-2">
                          <span>{m.providerId}/{m.modelId}</span>
                          {m.totalKeySlots > 1 && (
                            <span className="px-1.5 rounded bg-slate-100 text-slate-600">
                              key #{m.activeKeySlot + 1}/{m.totalKeySlots}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-bold tabular-nums text-slate-900 w-7">{m.compositeScore}</span>
                          <div className="w-14 h-1.5 rounded-full bg-slate-200 overflow-hidden">
                            <div
                              className={`h-full rounded-full ${m.cooldownRemainingSec > 0 ? 'bg-amber-500' : 'bg-slate-900'}`}
                              style={{ width: `${Math.min(100, m.compositeScore)}%` }}
                            />
                          </div>
                        </div>
                      </td>
                      <td className="py-2.5 px-4 font-mono tabular-nums text-slate-700">
                        {m.avgLatencyMs}ms
                      </td>
                      <td className="py-2.5 px-4 font-mono tabular-nums text-slate-700">{m.capabilityScore}</td>
                      <td className="py-2.5 px-4 font-mono tabular-nums text-slate-700">
                        {m.reliabilityScore}%
                        {m.rateLimitCount > 0 && (
                          <span className="ml-1 text-[10px] text-amber-700">({m.rateLimitCount}×429)</span>
                        )}
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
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
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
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
                            onClick={() => void handleSimulateCooldown(m.providerId, m.modelId)}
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

          {/* Custom Fallback Chains + Server-Side Provider Key Pools */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">Custom Fallback Chains</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Define named ordered model cascades and call them directly as <span className="font-mono">model</span>.
                </p>
              </div>

              <div className="space-y-2.5">
                {data.customChains.map((c) => (
                  <div key={c.id} className="border border-slate-200 rounded-lg p-3 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <code className="text-xs font-bold text-slate-900 bg-slate-100 px-1.5 py-0.5 rounded">
                          {c.id}
                        </code>
                        <p className="text-[11px] text-slate-500 mt-1">{c.description}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleDeleteChain(c.id)}
                        className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                        title="Delete chain"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono text-slate-700">
                      {c.models.map((mid, i) => (
                        <span key={`${c.id}-${mid}`} className="inline-flex items-center gap-1">
                          <span className="px-2 py-0.5 rounded bg-slate-50 border border-slate-200">{mid}</span>
                          {i < c.models.length - 1 && <span className="text-slate-400">→</span>}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>

              <form onSubmit={(e) => void handleCreateChain(e)} className="pt-3 border-t border-slate-200 space-y-2.5">
                <p className="text-xs font-semibold text-slate-900">Create / Update Chain</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    placeholder="Chain name (e.g. my-coder)"
                    value={chainName}
                    onChange={(e) => setChainName(e.target.value)}
                    className="px-3 py-2 text-xs rounded-lg border border-slate-300 font-mono"
                  />
                  <input
                    type="text"
                    placeholder="Short description"
                    value={chainDesc}
                    onChange={(e) => setChainDesc(e.target.value)}
                    className="px-3 py-2 text-xs rounded-lg border border-slate-300"
                  />
                </div>
                <select
                  value=""
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val && !chainModels.includes(val)) {
                      setChainModels((prev) => [...prev, val]);
                    }
                  }}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 bg-white font-mono"
                >
                  <option value="">+ Add model to chain order...</option>
                  {data.rankedModels.map((m) => (
                    <option key={`${m.providerId}-${m.modelId}`} value={m.modelId}>
                      {m.providerId}/{m.modelId} ({m.label})
                    </option>
                  ))}
                </select>
                {chainModels.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {chainModels.map((mid, i) => (
                      <button
                        key={mid}
                        type="button"
                        onClick={() => setChainModels((prev) => prev.filter((x) => x !== mid))}
                        className="px-2 py-1 rounded bg-slate-900 text-white text-[11px] font-mono hover:bg-red-700 cursor-pointer"
                        title="Click to remove"
                      >
                        {i + 1}. {mid} ×
                      </button>
                    ))}
                  </div>
                )}
                <button
                  type="submit"
                  disabled={!chainName.trim() || chainModels.length === 0 || busyAction === 'chain:create'}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Save Fallback Chain
                </button>
              </form>
            </section>

            {/* Server-Side Multi-Key Rotation Pools */}
            <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-slate-700" />
                  Upstream Provider Key Rotation (Server Env)
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Provider API keys remain strictly server-side in environment variables. Supply comma-separated
                  plural vars to auto-rotate slots on HTTP 429.
                </p>
              </div>

              <div className="space-y-3">
                {data.keyPools.map((pool) => (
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
                        onClick={() => void handleRotateProviderKey(pool.providerId)}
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
          </div>
        </div>
      )}

      {/* ---------------- SUB-TAB 2: API TOKENS ---------------- */}
      {subTab === 'tokens' && (
        <div className="space-y-6">
          {/* Auth Enforcement Toggle */}
          <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-slate-900">Unified Gateway Bearer Token Enforcement</h2>
              <p className="text-xs text-slate-500 max-w-2xl">
                Issue scoped <span className="font-mono">freellmapi-*</span> access tokens for Claude Code, Codex CLI,
                Cursor, or external apps. Tokens are SHA-256 hashed at rest with per-token RPM and daily token budgets.
                {tokensData.masterEnvConfigured && (
                  <span className="ml-1 text-emerald-700 font-medium">
                    Master env token detected (accepted alongside issued tokens).
                  </span>
                )}
              </p>
            </div>
            <div className="inline-flex rounded-lg border border-slate-300 p-0.5 bg-slate-100 shrink-0">
              <button
                type="button"
                disabled={busyAction === 'token:authmode'}
                onClick={() => void handleToggleAuthMode('optional')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  tokensData.authMode === 'optional' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                Optional
              </button>
              <button
                type="button"
                disabled={busyAction === 'token:authmode'}
                onClick={() => void handleToggleAuthMode('required')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  tokensData.authMode === 'required' ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-600'
                }`}
              >
                Required (Strict 401)
              </button>
            </div>
          </section>

          {/* Create Token Form */}
          <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900">Generate New Gateway API Token</h2>
            <form onSubmit={(e) => void handleCreateToken(e)} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
              <label className="space-y-1 text-xs">
                <span className="font-medium text-slate-700">Token Label</span>
                <input
                  type="text"
                  required
                  value={newTokenLabel}
                  onChange={(e) => setNewTokenLabel(e.target.value)}
                  placeholder="e.g. Cursor Desktop"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-medium text-slate-700">Allowed Strategy Scope</span>
                <select
                  value={newTokenScope}
                  onChange={(e) => setNewTokenScope(e.target.value as TokenScope)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-mono"
                >
                  <option value="all">all strategies</option>
                  <option value="balanced">balanced only</option>
                  <option value="fastest">fastest only</option>
                  <option value="smartest">smartest only</option>
                  <option value="reliable">reliable only</option>
                </select>
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-medium text-slate-700">RPM Limit (0 = ∞)</span>
                <input
                  type="number"
                  min="0"
                  max="10000"
                  value={newTokenRpm}
                  onChange={(e) => setNewTokenRpm(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs font-mono"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-medium text-slate-700">Daily Token Budget (0 = ∞)</span>
                <input
                  type="number"
                  min="0"
                  step="1000"
                  value={newTokenBudget}
                  onChange={(e) => setNewTokenBudget(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs font-mono"
                />
              </label>
              <button
                type="submit"
                disabled={busyAction === 'token:create'}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-60 cursor-pointer h-[34px]"
              >
                <Plus className="w-3.5 h-3.5" />
                Issue Token
              </button>
            </form>
          </section>

          {/* Issued Tokens Table */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">Issued Gateway Tokens</h2>
              <span className="text-xs text-slate-500">
                Accepted via <code className="font-mono">Authorization: Bearer</code> or <code className="font-mono">x-api-key</code>
              </span>
            </div>

            {tokensData.tokens.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No gateway tokens issued yet. Create one above to protect and meter your <span className="font-mono">/v1/*</span> endpoints.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase tracking-wide">
                      <th className="py-2.5 px-4">Label / Masked Token</th>
                      <th className="py-2.5 px-4">Scope</th>
                      <th className="py-2.5 px-4">Rate Limit</th>
                      <th className="py-2.5 px-4">Budget Used</th>
                      <th className="py-2.5 px-4">Requests</th>
                      <th className="py-2.5 px-4">Status</th>
                      <th className="py-2.5 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {tokensData.tokens.map((tok) => {
                      const pct =
                        tok.dailyTokenBudget > 0
                          ? Math.min(100, Math.round((tok.totalTokens / tok.dailyTokenBudget) * 100))
                          : 0;
                      return (
                        <tr key={tok.id} className="hover:bg-slate-50/70">
                          <td className="py-3 px-4">
                            <div className="font-semibold text-slate-900">{tok.label}</div>
                            <div className="text-[11px] font-mono text-slate-500">{tok.maskedToken}</div>
                          </td>
                          <td className="py-3 px-4 font-mono text-[11px] text-slate-700">{tok.allowedScope}</td>
                          <td className="py-3 px-4 font-mono tabular-nums text-slate-700">
                            {tok.rpmLimit > 0 ? `${tok.rpmLimit} RPM` : 'Unlimited'}
                          </td>
                          <td className="py-3 px-4">
                            <div className="space-y-1">
                              <div className="font-mono tabular-nums text-[11px] text-slate-700">
                                {tok.totalTokens.toLocaleString()}
                                {tok.dailyTokenBudget > 0
                                  ? ` / ${tok.dailyTokenBudget.toLocaleString()} (${pct}%)`
                                  : ' (∞)'}
                              </div>
                              {tok.dailyTokenBudget > 0 && (
                                <div className="w-28 h-1.5 rounded-full bg-slate-200 overflow-hidden">
                                  <div
                                    className={`h-full rounded-full ${pct >= 90 ? 'bg-red-600' : pct >= 70 ? 'bg-amber-500' : 'bg-slate-900'}`}
                                    style={{ width: `${pct}%` }}
                                  />
                                </div>
                              )}
                            </div>
                          </td>
                          <td className="py-3 px-4 font-mono tabular-nums text-slate-700">
                            {tok.requestsCount}
                            {tok.lastRoute && (
                              <div className="text-[10px] text-slate-400 truncate max-w-[140px]">{tok.lastRoute}</div>
                            )}
                          </td>
                          <td className="py-3 px-4">
                            {tok.enabled ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-emerald-50 text-emerald-800 border border-emerald-200">
                                Active
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-slate-100 text-slate-600">
                                Paused
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => void handleToggleToken(tok.id, !tok.enabled)}
                                className="p-1.5 rounded border border-slate-200 text-slate-600 hover:bg-slate-100 cursor-pointer"
                                title={tok.enabled ? 'Pause token' : 'Resume token'}
                              >
                                {tok.enabled ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleRotateGatewayToken(tok.id, tok.label)}
                                className="p-1.5 rounded border border-slate-200 text-slate-600 hover:bg-slate-100 cursor-pointer"
                                title="Rotate token value"
                              >
                                <RotateCw className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteToken(tok.id)}
                                className="p-1.5 rounded border border-slate-200 text-red-600 hover:bg-red-50 cursor-pointer"
                                title="Revoke token"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* ---------------- SUB-TAB 3: ANALYTICS ---------------- */}
      {subTab === 'analytics' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900">Provider Distribution</h2>
                <span className="text-xs font-mono text-slate-500">
                  {analytics?.summary.totalRequests || 0} total reqs · {analytics?.summary.successRate ?? 100}% ok
                </span>
              </div>
              {(!analytics || analytics.providers.length === 0) ? (
                <div className="p-6 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-lg">
                  Send a request via Playground &amp; Launchers or any <span className="font-mono">/v1/*</span> client to populate live analytics.
                </div>
              ) : (
                <div className="space-y-3">
                  {analytics.providers.map((p) => {
                    const sharePct =
                      analytics.summary.totalRequests > 0
                        ? Math.round((p.requests / analytics.summary.totalRequests) * 100)
                        : 0;
                    return (
                      <div key={p.providerId} className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold uppercase text-slate-900">{p.providerId}</span>
                          <span className="font-mono text-slate-600 tabular-nums">
                            {p.requests} reqs ({sharePct}%) · {p.totalTokens.toLocaleString()} tok · {p.avgLatencyMs}ms avg
                          </span>
                        </div>
                        <div className="w-full h-2 rounded-full bg-slate-100 overflow-hidden">
                          <div className="h-full bg-slate-900 rounded-full" style={{ width: `${sharePct}%` }} />
                        </div>
                        <div className="flex items-center gap-3 text-[11px] font-mono text-slate-500">
                          <span>Success: {p.successRate}%</span>
                          <span>Errors: {p.errors}</span>
                          <span>429s: {p.rateLimits}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <h2 className="text-sm font-semibold text-slate-900">Recent Route Traces (<span className="font-mono">X-Routed-Via</span>)</h2>
              {(!analytics || analytics.recentTraces.length === 0) ? (
                <div className="p-6 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-lg">
                  No gateway route traces yet.
                </div>
              ) : (
                <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
                  {analytics.recentTraces.map((tr) => (
                    <div key={tr.id} className="py-2.5 flex items-start justify-between gap-3 text-xs">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span
                            className={`px-1.5 py-0.5 rounded font-mono text-[10px] font-bold ${
                              tr.status >= 200 && tr.status < 300
                                ? 'bg-emerald-50 text-emerald-800'
                                : 'bg-amber-100 text-amber-900'
                            }`}
                          >
                            {tr.status}
                          </span>
                          <span className="font-mono font-semibold text-slate-900 truncate">{tr.endpoint}</span>
                          <span className="text-[10px] font-mono text-slate-500">token:{tr.tokenLabel}</span>
                        </div>
                        <div className="mt-1 text-[11px] font-mono text-slate-500 truncate">
                          {tr.requestedModel} → <span className="text-slate-800">{tr.routedVia}</span>
                        </div>
                      </div>
                      <div className="text-right font-mono text-[11px] text-slate-600 shrink-0 tabular-nums">
                        <div>{tr.latencyMs}ms</div>
                        <div className="text-slate-400">{tr.totalTokens} tok</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </div>
      )}

      {/* ---------------- SUB-TAB 4: PLAYGROUND & LAUNCHERS ---------------- */}
      {subTab === 'playground' && (
        <div className="space-y-6">
          <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Multi-Protocol Gateway Playground</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Test OpenAI Chat, OpenAI Responses, Anthropic Messages, legacy Completions, and Embeddings with optional
                Bearer token verification.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <label className="space-y-1 text-xs">
                <span className="font-medium text-slate-700">Endpoint / Wire Format</span>
                <select
                  value={testProtocol}
                  onChange={(e) => setTestProtocol(e.target.value as WireProtocol)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-mono"
                >
                  <option value="chat">POST /v1/chat/completions</option>
                  <option value="responses">POST /v1/responses</option>
                  <option value="messages">POST /v1/messages (Anthropic)</option>
                  <option value="completions">POST /v1/completions (Legacy)</option>
                  <option value="embeddings">POST /v1/embeddings</option>
                </select>
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-medium text-slate-700">Model / Alias / Custom Chain</span>
                <select
                  value={testModel}
                  onChange={(e) => setTestModel(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-mono"
                >
                  <optgroup label="Virtual Aliases">
                    <option value="auto">auto</option>
                    <option value="auto:balanced">auto:balanced</option>
                    <option value="auto:fast">auto:fast</option>
                    <option value="auto:smart">auto:smart</option>
                    <option value="auto:reliable">auto:reliable</option>
                  </optgroup>
                  {(data?.customChains || []).length > 0 && (
                    <optgroup label="Custom Fallback Chains">
                      {(data?.customChains || []).map((c) => (
                        <option key={c.id} value={c.id}>{c.id}</option>
                      ))}
                    </optgroup>
                  )}
                  <optgroup label="Concrete Models">
                    {(data?.rankedModels || []).slice(0, 12).map((m) => (
                      <option key={`${m.providerId}-${m.modelId}`} value={m.modelId}>
                        {m.providerId}/{m.modelId}
                      </option>
                    ))}
                  </optgroup>
                </select>
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-medium text-slate-700">Bearer API Token (optional unless Strict)</span>
                <input
                  type="text"
                  value={testBearerToken}
                  onChange={(e) => setTestBearerToken(e.target.value)}
                  placeholder="freellmapi-..."
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs font-mono"
                />
              </label>
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={testPrompt}
                onChange={(e) => setTestPrompt(e.target.value)}
                className="flex-1 px-3 py-2 rounded-lg border border-slate-300 text-xs"
              />
              <button
                type="button"
                disabled={testing || !testPrompt.trim()}
                onClick={() => void handleRunPlaygroundTest()}
                className="inline-flex items-center justify-center gap-2 px-5 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-60 shrink-0 cursor-pointer"
              >
                {testing ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                {testing ? 'Routing...' : 'Send Request'}
              </button>
            </div>

            {testResult && (
              <div className="border border-slate-200 rounded-lg overflow-hidden">
                <div
                  className={`px-3 py-2 text-[11px] font-mono flex flex-wrap items-center gap-x-4 gap-y-1 border-b ${
                    testResult.ok
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : 'bg-amber-50 border-amber-200 text-amber-900'
                  }`}
                >
                  <span className="font-bold">HTTP {testResult.status}</span>
                  {testResult.headers.routedVia && <span>X-Routed-Via: {testResult.headers.routedVia}</span>}
                  {testResult.headers.strategy && <span>Strategy: {testResult.headers.strategy}</span>}
                  {testResult.headers.score && <span>Score: {testResult.headers.score}</span>}
                  {testResult.headers.latencyMs && <span>Latency: {testResult.headers.latencyMs}ms</span>}
                  {testResult.headers.cooldownSkipped && <span>Skipped: {testResult.headers.cooldownSkipped}</span>}
                </div>
                <pre className="p-3 bg-slate-950 text-slate-100 text-[11px] font-mono overflow-x-auto max-h-60">
                  {JSON.stringify(testResult.body, null, 2)}
                </pre>
              </div>
            )}
          </section>

          {/* Coding Agent Launchers */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">Coding Agent Launchers &amp; Wire Snippets</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Copy-paste setup for Claude Code, Codex CLI, Cursor, Continue, and cURL using your unified API token.
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    ['claude-code', 'Claude Code'],
                    ['codex', 'OpenAI / Codex'],
                    ['cursor', 'Cursor / Continue'],
                    ['curl', 'cURL (All /v1/*)'],
                  ] as Array<[SnippetTab, string]>
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setSnippetTab(id)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors cursor-pointer ${
                      snippetTab === id ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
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
                  {copiedKey === snippetTab ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedKey === snippetTab ? 'Copied' : 'Copy'}
                </button>
              </div>
              <pre className="p-4 rounded-lg bg-slate-950 text-slate-100 text-xs font-mono overflow-x-auto leading-relaxed">
                {snippets[snippetTab].code}
              </pre>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
