import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Database,
  Eye,
  EyeOff,
  Film,
  Image as ImageIcon,
  Layers,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Trash2,
  Zap,
} from 'lucide-react';
import type { InferenceProviderId } from '../data/platforms';

export interface GatewayChatModel {
  modelId: string;
  label: string;
  providerId: InferenceProviderId;
  contextWindow: string;
  rateCeiling: string;
  avgLatencyMs: number;
  successCount: number;
  errorCount: number;
  rateLimitCount: number;
  cooldownType: 'none' | 'minute' | 'day' | 'dead';
  cooldownRemainingSec: number;
  cooldownReason: string | null;
  lastStatus: number | null;
  lastUsedAt: string | null;
  configured: boolean;
  available: boolean;
  verified: boolean;
  slotIndex: number | null;
  isPrimary: boolean;
}

export interface GatewaySelectedSlot {
  slotIndex: number;
  roleLabel: string;
  claudeAlias: string;
  altClaudeAlias: string | null;
  providerId: InferenceProviderId;
  modelId: string;
  label: string;
  verified: boolean;
  configured: boolean;
  cooldownRemainingSec: number;
  avgLatencyMs: number;
}

export interface GatewayMediaModel {
  id: string;
  label: string;
  providerId: string;
  category: 'image' | 'video' | 'embedding';
  endpoint: string;
  authRequiredLabel: string;
  description: string;
  defaultSize?: string;
  configured?: boolean;
  available?: boolean;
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

interface GatewayStateResponse {
  openclawSecretConfigured: boolean;
  authRequired: boolean;
  activePrimary: {
    providerId: InferenceProviderId;
    modelId: string;
  };
  selectedSlots: GatewaySelectedSlot[];
  models: GatewayChatModel[];
  mediaModels: GatewayMediaModel[];
  recentTraces: GatewayRouteTrace[];
  metrics: {
    verifiedCount: number;
    totalChatModels: number;
    mediaCount: number;
    totalRouted: number;
    failoversTriggered: number;
    activeBreakers: number;
    totalTokens: number;
    rateLimitsCaught: number;
  };
}

interface FreeLlmHubProps {
  primaryProvider: InferenceProviderId;
  primaryModel: string;
  onSelectModel: (providerId: InferenceProviderId, modelId: string) => void;
  onNavigateTab?: (tab: 'tailmate' | 'overview' | 'configs' | 'discord-cron') => void;
}

type CategoryFilter = 'all' | 'chat' | 'image' | 'video' | 'embedding';
type SnippetTab = 'claude' | 'openai' | 'curl-image' | 'curl-chat';
type TesterMode = 'chat' | 'messages' | 'image';

const PROVIDER_LABELS: Record<string, string> = {
  nvidia: 'NVIDIA NIM',
  github: 'GitHub Models',
  openrouter: 'OpenRouter Free',
  colab: 'Colab Tunnel',
  kaggle: 'Kaggle Tunnel',
  pollinations: 'Pollinations',
};

const PROVIDER_BADGE: Record<string, string> = {
  nvidia: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  github: 'bg-slate-100 text-slate-800 border-slate-200',
  openrouter: 'bg-purple-50 text-purple-800 border-purple-200',
  colab: 'bg-amber-50 text-amber-800 border-amber-200',
  kaggle: 'bg-sky-50 text-sky-800 border-sky-200',
  pollinations: 'bg-indigo-50 text-indigo-800 border-indigo-200',
};

export function FreeLlmHub({
  primaryProvider,
  primaryModel,
  onSelectModel,
  onNavigateTab,
}: FreeLlmHubProps) {
  const [data, setData] = useState<GatewayStateResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [category, setCategory] = useState<CategoryFilter>('all');
  const [search, setSearch] = useState('');
  const [showUnconfigured, setShowUnconfigured] = useState(false);

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [snippetTab, setSnippetTab] = useState<SnippetTab>('claude');

  const [testerMode, setTesterMode] = useState<TesterMode>('chat');
  const [testerSecret, setTesterSecret] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const [testerModel, setTesterModel] = useState('auto');
  const [testerPrompt, setTesterPrompt] = useState('Reply with a single sentence confirming the gateway is live.');
  const [testerRunning, setTesterRunning] = useState(false);
  const [testerResult, setTesterResult] = useState<{
    ok: boolean;
    status: number;
    latencyMs: number;
    routedVia?: string;
    bodyText: string;
    imageUrl?: string;
  } | null>(null);

  const fetchSeqRef = useRef(0);
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://your-app.vercel.app';

  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 3000);
  }, []);

  const copyText = useCallback(
    async (key: string, text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        setCopiedKey(key);
        window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
      } catch {
        notify('Unable to copy automatically — select the text manually.');
      }
    },
    [notify]
  );

  const loadState = useCallback(async (quiet = false) => {
    const seq = ++fetchSeqRef.current;
    if (!quiet) setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/freellm/state', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status} loading gateway state`);
      const json = (await res.json()) as GatewayStateResponse;
      if (seq !== fetchSeqRef.current) return;
      setData(json);
    } catch (err) {
      if (seq !== fetchSeqRef.current) return;
      setError(err instanceof Error ? err.message : 'Unable to load gateway state');
    } finally {
      if (seq === fetchSeqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadState(false);
    const id = window.setInterval(() => void loadState(true), 10000);
    return () => window.clearInterval(id);
  }, [loadState]);

  const saveSlots = async (nextSlots: Array<{ providerId: InferenceProviderId; modelId: string }>) => {
    if (nextSlots.length < 3) {
      notify('Keep at least 3 models selected for live Claude Code failover.');
      return;
    }
    setBusyAction('save-slots');
    try {
      const res = await fetch('/api/freellm/selected-models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slots: nextSlots }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (nextSlots[0]) {
        onSelectModel(nextSlots[0].providerId, nextSlots[0].modelId);
      }
      notify(`Saved ${nextSlots.length} live model slots (Primary: ${nextSlots[0]?.modelId}).`);
      await loadState(true);
    } catch {
      notify('Could not save model slots.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleAssignSlot = async (slotIdx: number, providerId: InferenceProviderId, modelId: string) => {
    const current = (data?.selectedSlots || []).map((s) => ({
      providerId: s.providerId,
      modelId: s.modelId,
    }));
    while (current.length <= slotIdx) {
      const fill = (data?.models || []).find(
        (m) => !current.some((c) => c.providerId === m.providerId && c.modelId === m.modelId)
      );
      if (!fill) break;
      current.push({ providerId: fill.providerId, modelId: fill.modelId });
    }
    // If model already occupies another slot, swap cleanly so slots stay distinct
    const existingIdx = current.findIndex(
      (s) => s.providerId === providerId && s.modelId === modelId
    );
    if (existingIdx !== -1 && existingIdx !== slotIdx && current[slotIdx]) {
      const tmp = current[slotIdx];
      current[slotIdx] = { providerId, modelId };
      current[existingIdx] = tmp;
    } else {
      current[slotIdx] = { providerId, modelId };
    }
    await saveSlots(current);
  };

  const handleAddSlot = async () => {
    const current = (data?.selectedSlots || []).map((s) => ({
      providerId: s.providerId,
      modelId: s.modelId,
    }));
    const candidate =
      (data?.models || []).find(
        (m) => m.verified && !current.some((c) => c.providerId === m.providerId && c.modelId === m.modelId)
      ) ||
      (data?.models || []).find(
        (m) => !current.some((c) => c.providerId === m.providerId && c.modelId === m.modelId)
      );
    if (!candidate) {
      notify('All available models are already assigned to slots.');
      return;
    }
    await saveSlots([...current, { providerId: candidate.providerId, modelId: candidate.modelId }]);
  };

  const handleRemoveSlot = async (slotIdx: number) => {
    const current = (data?.selectedSlots || []).map((s) => ({
      providerId: s.providerId,
      modelId: s.modelId,
    }));
    if (current.length <= 3) {
      notify('Minimum 3 live model slots are required.');
      return;
    }
    current.splice(slotIdx, 1);
    await saveSlots(current);
  };

  const handleSelectChatModel = async (m: GatewayChatModel) => {
    await handleAssignSlot(0, m.providerId, m.modelId);
  };

  const handleSimulate429 = async (m: GatewayChatModel) => {
    setBusyAction(`trip:${m.providerId}/${m.modelId}`);
    try {
      const res = await fetch('/api/freellm/cooldowns/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          providerId: m.providerId,
          modelId: m.modelId,
          statusCode: 429,
          durationSec: 60,
        }),
      });
      if (!res.ok) throw new Error('Failed to trip cooldown');
      notify(`Simulated 429 on ${m.modelId} — requests now skip to the next healthy model for 60s.`);
      await loadState(true);
    } catch {
      notify('Could not simulate cooldown.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearCooldowns = async () => {
    setBusyAction('clear-cooldowns');
    try {
      await fetch('/api/freellm/cooldowns/clear', { method: 'POST' });
      notify('Cleared all cooldown circuit breakers.');
      await loadState(true);
    } catch {
      notify('Could not clear cooldowns.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleTestMedia = (m: GatewayMediaModel) => {
    if (m.category === 'image' || m.category === 'video') {
      setTesterMode('image');
      setTesterModel(m.id);
      setTesterPrompt(
        m.category === 'video'
          ? 'Futuristic neon Tokyo rain street reflection, dramatic wide shot'
          : 'Minimalist glass desk setup with soft morning light and plants'
      );
      setTesterResult(null);
      document.getElementById('gateway-live-tester')?.scrollIntoView({ behavior: 'smooth' });
    } else {
      void copyText(`media-${m.id}`, m.id);
      notify(`Copied embedding model ID: ${m.id}`);
    }
  };

  const runLiveTest = async () => {
    setTesterRunning(true);
    setTesterResult(null);
    const started = performance.now();
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (testerSecret.trim()) {
        headers['Authorization'] = `Bearer ${testerSecret.trim()}`;
      }

      let url = '/v1/chat/completions';
      let payload: Record<string, unknown> = {
        model: testerModel || 'auto',
        messages: [{ role: 'user', content: testerPrompt }],
        max_tokens: 180,
      };

      if (testerMode === 'messages') {
        url = '/v1/messages';
        payload = {
          model: testerModel || 'auto',
          max_tokens: 180,
          messages: [{ role: 'user', content: testerPrompt }],
        };
      } else if (testerMode === 'image') {
        url = '/v1/images/generations';
        payload = {
          model: testerModel && testerModel !== 'auto' ? testerModel : 'flux',
          prompt: testerPrompt,
          n: 1,
        };
      }

      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
      const latencyMs = Math.round(performance.now() - started);
      const routedVia = res.headers.get('X-Routed-Via') || undefined;
      const json = (await res.json()) as Record<string, unknown>;

      let imageUrl: string | undefined;
      if (testerMode === 'image' && res.ok && Array.isArray(json.data)) {
        const first = json.data[0] as { url?: string } | undefined;
        if (first?.url) imageUrl = first.url;
      }

      setTesterResult({
        ok: res.ok,
        status: res.status,
        latencyMs,
        routedVia,
        bodyText: JSON.stringify(json, null, 2),
        imageUrl,
      });
      void loadState(true);
    } catch (err) {
      setTesterResult({
        ok: false,
        status: 0,
        latencyMs: Math.round(performance.now() - started),
        bodyText: err instanceof Error ? err.message : 'Request failed',
      });
    } finally {
      setTesterRunning(false);
    }
  };

  const q = search.trim().toLowerCase();

  const filteredChatModels = useMemo(() => {
    const list = data?.models || [];
    return list.filter((m) => {
      if (!showUnconfigured && !m.configured && !m.isPrimary && m.modelId !== primaryModel) {
        return false;
      }
      if (!q) return true;
      return (
        m.label.toLowerCase().includes(q) ||
        m.modelId.toLowerCase().includes(q) ||
        m.providerId.toLowerCase().includes(q)
      );
    });
  }, [data?.models, q, showUnconfigured, primaryModel]);

  const unconfiguredCount = useMemo(() => {
    return (data?.models || []).filter((m) => !m.configured).length;
  }, [data?.models]);

  const filteredMediaModels = useMemo(() => {
    const list = data?.mediaModels || [];
    return list.filter((m) => {
      if (category !== 'all' && category !== m.category) return false;
      if (!q) return true;
      return (
        m.label.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q) ||
        m.description.toLowerCase().includes(q) ||
        m.category.toLowerCase().includes(q)
      );
    });
  }, [data?.mediaModels, category, q]);

  const snippets: Record<SnippetTab, { label: string; code: string }> = {
    claude: {
      label: 'Claude Code',
      code: `unset ANTHROPIC_API_KEY
export ANTHROPIC_BASE_URL="${origin}"
export ANTHROPIC_AUTH_TOKEN="$OPENCLAW_GATEWAY_SECRET"
export ANTHROPIC_DEFAULT_OPUS_MODEL="anthropic/claude-fable-5.2"
export ANTHROPIC_DEFAULT_SONNET_MODEL="claude-sonnet-4-5"
export ANTHROPIC_DEFAULT_HAIKU_MODEL="claude-haiku-4-5"
claude`,
    },
    openai: {
      label: 'OpenAI / Codex',
      code: `export OPENAI_BASE_URL="${origin}/v1"
export OPENAI_API_KEY="$OPENCLAW_GATEWAY_SECRET"
# Uses active primary (${primaryProvider}/${primaryModel}) and auto-switches on failure`,
    },
    'curl-image': {
      label: 'Image Gen',
      code: `curl -X POST "${origin}/v1/images/generations" \\
  -H "Authorization: Bearer $OPENCLAW_GATEWAY_SECRET" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"flux","prompt":"Clean architectural studio desk","size":"1024x1024"}'`,
    },
    'curl-chat': {
      label: 'Chat cURL',
      code: `curl -X POST "${origin}/v1/chat/completions" \\
  -H "Authorization: Bearer $OPENCLAW_GATEWAY_SECRET" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"auto","messages":[{"role":"user","content":"Hello"}]}'`,
    },
  };

  const categoryCounts = useMemo(() => {
    const media = data?.mediaModels || [];
    return {
      chat: (data?.models || []).filter((m) => m.verified).length,
      image: media.filter((m) => m.category === 'image').length,
      video: media.filter((m) => m.category === 'video').length,
      embedding: media.filter((m) => m.category === 'embedding').length,
    };
  }, [data]);

  const showChatSection = category === 'all' || category === 'chat';
  const showMediaSection = category !== 'chat';

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              FreeLLM Gateway
            </h1>
            {data?.openclawSecretConfigured ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200">
                <ShieldCheck className="w-3.5 h-3.5" />
                OPENCLAW_GATEWAY_SECRET Active
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                <ShieldAlert className="w-3.5 h-3.5" />
                Secret Not Set (Open Local Mode)
              </span>
            )}
          </div>
          <p className="text-sm text-slate-600">
            Select one primary model below. Every <span className="font-mono text-xs">/v1/*</span> call hits it first and automatically falls back to the next verified healthy model if it fails.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {data && data.metrics.activeBreakers > 0 && (
            <button
              type="button"
              onClick={() => void handleClearCooldowns()}
              disabled={busyAction === 'clear-cooldowns'}
              className="px-3 py-2 text-xs font-medium rounded-lg border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100 cursor-pointer disabled:opacity-60"
            >
              Clear {data.metrics.activeBreakers} Cooldown{data.metrics.activeBreakers > 1 ? 's' : ''}
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadState(false)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          {onNavigateTab && (
            <button
              type="button"
              onClick={() => onNavigateTab('tailmate')}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 cursor-pointer"
            >
              <Terminal className="w-3.5 h-3.5" />
              TailMate Logs
            </button>
          )}
        </div>
      </div>

      {/* Toast & Errors */}
      {toast && (
        <div className="bg-slate-900 text-white text-xs px-4 py-2.5 rounded-lg flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{toast}</span>
        </div>
      )}
      {error && (
        <div className="bg-red-50 border border-red-200 text-red-800 text-xs px-4 py-3 rounded-xl">
          {error}
        </div>
      )}

      {/* Active Primary Callout + 4 Compact KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1">
          <p className="text-xs font-medium text-slate-500">Verified Chat Models</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-slate-900">
            {data ? data.metrics.verifiedCount : '—'}
          </p>
          <p className="text-xs text-slate-500 truncate">
            Active: <span className="font-mono text-slate-800">{primaryModel}</span>
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1">
          <p className="text-xs font-medium text-slate-500">Image, Video & Embed</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-slate-900">
            {data ? data.metrics.mediaCount : '—'}
          </p>
          <p className="text-xs text-slate-500">
            {categoryCounts.image} image · {categoryCounts.video} video · {categoryCounts.embedding} embed
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1">
          <p className="text-xs font-medium text-slate-500">Auto Failovers</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-slate-900">
            {data ? data.metrics.failoversTriggered : '—'}
          </p>
          <p className="text-xs text-slate-500">
            {data?.metrics.activeBreakers || 0} cooling down
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1">
          <p className="text-xs font-medium text-slate-500">Total Tokens Routed</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-slate-900">
            {data ? data.metrics.totalTokens.toLocaleString() : '—'}
          </p>
          <p className="text-xs text-slate-500">
            {data ? data.metrics.totalRouted : 0} requests processed
          </p>
        </div>
      </div>

      {/* Live Claude Code 3-Model Failover Slots */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Live Claude Code Model Slots (Min 3)
            </h2>
            <p className="text-xs text-slate-500">
              Pick at least 3 models in failover order. Claude Desktop & Claude Code aliases (<span className="font-mono">claude-fable-5.2</span>, <span className="font-mono">claude-sonnet-4-5</span>, <span className="font-mono">claude-haiku-4-5</span>) map directly to these slots.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleAddSlot()}
            disabled={busyAction === 'save-slots'}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 cursor-pointer disabled:opacity-60 shrink-0 self-start sm:self-auto"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Backup Slot
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {(data?.selectedSlots || []).map((slot) => (
            <div
              key={`${slot.slotIndex}-${slot.claudeAlias}`}
              className="border border-slate-200 rounded-xl p-3.5 bg-slate-50/70 space-y-2.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="inline-flex items-center justify-center w-5 h-5 rounded-md bg-slate-900 text-white text-[11px] font-bold font-mono shrink-0">
                      {slot.slotIndex + 1}
                    </span>
                    <span className="text-xs font-semibold text-slate-900 truncate">
                      {slot.roleLabel}
                    </span>
                  </div>
                  <div className="flex items-center gap-1 mt-1">
                    <span className="font-mono text-[10px] text-slate-500 truncate">
                      {slot.claudeAlias}
                    </span>
                    <button
                      type="button"
                      onClick={() => void copyText(`alias-${slot.slotIndex}`, slot.claudeAlias)}
                      className="text-slate-400 hover:text-slate-700 cursor-pointer shrink-0"
                      title="Copy Claude alias"
                    >
                      {copiedKey === `alias-${slot.slotIndex}` ? (
                        <Check className="w-3 h-3 text-emerald-600" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                    </button>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {slot.cooldownRemainingSec > 0 ? (
                    <span className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-amber-50 text-amber-800 border border-amber-200 font-mono">
                      {slot.cooldownRemainingSec}s
                    </span>
                  ) : slot.verified ? (
                    <span className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-emerald-50 text-emerald-800 border border-emerald-200">
                      Live
                    </span>
                  ) : (
                    <span className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-slate-100 text-slate-600 border border-slate-200">
                      Missing Key
                    </span>
                  )}
                  {(data?.selectedSlots.length || 0) > 3 && slot.slotIndex >= 3 && (
                    <button
                      type="button"
                      onClick={() => void handleRemoveSlot(slot.slotIndex)}
                      disabled={busyAction === 'save-slots'}
                      className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                      title="Remove slot"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              <select
                value={`${slot.providerId}::${slot.modelId}`}
                disabled={busyAction === 'save-slots'}
                onChange={(e) => {
                  const [prov, ...rest] = e.target.value.split('::');
                  const modelId = rest.join('::');
                  if (prov && modelId) {
                    void handleAssignSlot(slot.slotIndex, prov as InferenceProviderId, modelId);
                  }
                }}
                className="w-full px-2.5 py-2 text-xs rounded-lg border border-slate-300 bg-white text-slate-900 font-mono focus:outline-none focus:ring-2 focus:ring-slate-900/10 focus:border-slate-500 disabled:opacity-60"
              >
                <optgroup label="Verified & Ready">
                  {(data?.models || [])
                    .filter((m) => m.configured)
                    .map((m) => (
                      <option key={`${m.providerId}::${m.modelId}`} value={`${m.providerId}::${m.modelId}`}>
                        {m.providerId}/{m.modelId} {m.avgLatencyMs ? `(${m.avgLatencyMs}ms)` : ''}
                      </option>
                    ))}
                </optgroup>
                {(data?.models || []).some((m) => !m.configured) && (
                  <optgroup label="Unconfigured (Env Missing)">
                    {(data?.models || [])
                      .filter((m) => !m.configured)
                      .map((m) => (
                        <option key={`${m.providerId}::${m.modelId}`} value={`${m.providerId}::${m.modelId}`}>
                          {m.providerId}/{m.modelId} (key missing)
                        </option>
                      ))}
                  </optgroup>
                )}
              </select>

              <div className="flex items-center justify-between text-[11px] text-slate-500">
                <span className="truncate">{slot.label}</span>
                <span className="font-mono tabular-nums shrink-0 ml-2">
                  {slot.avgLatencyMs ? `${slot.avgLatencyMs}ms` : '—'}
                </span>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Auth Info Strip */}
      <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2.5">
          <ShieldCheck className="w-4 h-4 text-slate-700 shrink-0" />
          <p className="text-slate-600">
            Auth uses <span className="font-mono bg-slate-100 px-1.5 py-0.5 rounded text-slate-900">OPENCLAW_GATEWAY_SECRET</span> from Vercel Environment Variables (no token creation needed). Max tokens and large system prompts are automatically normalized for free-tier providers.
          </p>
        </div>
      </div>

      {/* Search & Category Filter */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'all', label: 'All Verified', Icon: Layers },
              { id: 'chat', label: `Chat & Coding (${categoryCounts.chat})`, Icon: Cpu },
              { id: 'image', label: `Image Gen (${categoryCounts.image})`, Icon: ImageIcon },
              { id: 'video', label: `Video Gen (${categoryCounts.video})`, Icon: Film },
              { id: 'embedding', label: `Embeddings (${categoryCounts.embedding})`, Icon: Database },
            ] as const
          ).map(({ id, label, Icon }) => {
            const active = category === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setCategory(id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                  active
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        <div className="relative w-full md:w-72">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter models or providers..."
            className="w-full pl-9 pr-3 py-1.5 text-xs rounded-lg border border-slate-300 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/10 focus:border-slate-500"
          />
        </div>
      </div>

      {/* Chat & Coding Models Table */}
      {showChatSection && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Chat & Coding Models
              </h2>
              <p className="text-xs text-slate-500">
                Click <span className="font-medium text-slate-800">Use</span> to set the primary target. Failures automatically switch down the verified list.
              </p>
            </div>
            {unconfiguredCount > 0 && (
              <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={showUnconfigured}
                  onChange={(e) => setShowUnconfigured(e.target.checked)}
                  className="rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                />
                Show unconfigured ({unconfiguredCount})
              </label>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  <th className="px-5 py-2.5">Model</th>
                  <th className="px-4 py-2.5">Provider</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Context</th>
                  <th className="px-4 py-2.5 text-right">Latency</th>
                  <th className="px-5 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filteredChatModels.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-5 py-8 text-center text-slate-500">
                      {loading
                        ? 'Loading verified models...'
                        : 'No matching models found. Try toggling "Show unconfigured" or clearing your search.'}
                    </td>
                  </tr>
                ) : (
                  filteredChatModels.map((m) => {
                    const isSelected =
                      m.slotIndex === 0 ||
                      (m.providerId === primaryProvider && m.modelId === primaryModel);
                    const assignedSlot = m.slotIndex !== null && m.slotIndex >= 0 ? m.slotIndex + 1 : null;
                    const busy =
                      busyAction === 'save-slots' ||
                      busyAction === `select:${m.providerId}/${m.modelId}` ||
                      busyAction === `trip:${m.providerId}/${m.modelId}`;

                    return (
                      <tr
                        key={`${m.providerId}/${m.modelId}`}
                        className={assignedSlot ? 'bg-slate-50/90' : 'hover:bg-slate-50/60'}
                      >
                        <td className="px-5 py-3">
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-slate-900">{m.label}</span>
                            {assignedSlot && (
                              <span className="px-1.5 py-0.5 text-[10px] font-semibold font-mono rounded bg-slate-900 text-white">
                                Slot {assignedSlot}
                              </span>
                            )}
                          </div>
                          <div className="font-mono text-[11px] text-slate-500 flex items-center gap-1.5">
                            <span className="truncate max-w-xs">{m.modelId}</span>
                            <button
                              type="button"
                              onClick={() => void copyText(m.modelId, m.modelId)}
                              className="text-slate-400 hover:text-slate-700 cursor-pointer shrink-0"
                              title="Copy model ID"
                            >
                              {copiedKey === m.modelId ? (
                                <Check className="w-3 h-3 text-emerald-600" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                            </button>
                          </div>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span
                            className={`inline-flex px-2 py-0.5 text-[11px] font-medium rounded border ${
                              PROVIDER_BADGE[m.providerId] || 'bg-slate-100 text-slate-700 border-slate-200'
                            }`}
                          >
                            {PROVIDER_LABELS[m.providerId] || m.providerId}
                          </span>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          {m.cooldownRemainingSec > 0 ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded bg-amber-50 text-amber-800 border border-amber-200 font-mono tabular-nums">
                              Cooldown {m.cooldownRemainingSec}s
                            </span>
                          ) : m.verified ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded bg-emerald-50 text-emerald-800 border border-emerald-200">
                              <CheckCircle2 className="w-3 h-3" />
                              Verified
                            </span>
                          ) : (
                            <span className="inline-flex items-center px-2 py-0.5 text-[11px] font-medium rounded bg-slate-100 text-slate-600 border border-slate-200">
                              Env Missing
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap text-slate-600 font-mono">
                          {m.contextWindow || '—'}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap font-mono tabular-nums text-slate-700">
                          {m.avgLatencyMs ? `${m.avgLatencyMs}ms` : '—'}
                        </td>
                        <td className="px-5 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            {m.configured && m.cooldownRemainingSec === 0 && (
                              <button
                                type="button"
                                onClick={() => void handleSimulate429(m)}
                                disabled={busy}
                                className="px-2 py-1 text-[11px] font-medium rounded-md border border-slate-200 text-slate-600 hover:bg-amber-50 hover:text-amber-800 hover:border-amber-200 cursor-pointer disabled:opacity-50 mr-1"
                                title="Simulate HTTP 429 cooldown to verify failover"
                              >
                                429
                              </button>
                            )}
                            {[0, 1, 2].map((idx) => {
                              const activeSlot = m.slotIndex === idx;
                              return (
                                <button
                                  key={idx}
                                  type="button"
                                  onClick={() => void handleAssignSlot(idx, m.providerId, m.modelId)}
                                  disabled={busy || activeSlot}
                                  className={`px-2 py-1 text-[11px] font-mono font-semibold rounded-md border transition-colors cursor-pointer disabled:cursor-default ${
                                    activeSlot
                                      ? 'bg-slate-900 text-white border-slate-900'
                                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-900 hover:text-white hover:border-slate-900'
                                  }`}
                                  title={`Assign to Slot ${idx + 1}`}
                                >
                                  S{idx + 1}
                                </button>
                              );
                            })}
                            {!assignedSlot && isSelected && (
                              <button
                                type="button"
                                onClick={() => void handleSelectChatModel(m)}
                                disabled={busy}
                                className="px-2 py-1 text-[11px] font-medium rounded-md bg-slate-900 text-white"
                              >
                                Active
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Image, Video & Embeddings Catalog */}
      {showMediaSection && (
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Image Generation, Video & Embeddings
              </h2>
              <p className="text-xs text-slate-500">
                Free zero-key image & animation endpoints via <span className="font-mono">/v1/images/generations</span> plus semantic embeddings via <span className="font-mono">/v1/embeddings</span>.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredMediaModels.length === 0 ? (
              <div className="col-span-full bg-white border border-slate-200 rounded-xl p-6 text-center text-xs text-slate-500">
                No matching media or embedding models found.
              </div>
            ) : (
              filteredMediaModels.map((m) => (
                <div
                  key={m.id}
                  className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col justify-between gap-3"
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex items-center gap-1.5">
                          {m.category === 'image' && <ImageIcon className="w-3.5 h-3.5 text-indigo-600 shrink-0" />}
                          {m.category === 'video' && <Film className="w-3.5 h-3.5 text-purple-600 shrink-0" />}
                          {m.category === 'embedding' && <Database className="w-3.5 h-3.5 text-emerald-600 shrink-0" />}
                          <h3 className="text-xs font-semibold text-slate-900 truncate">{m.label}</h3>
                        </div>
                        <p className="font-mono text-[11px] text-slate-500 truncate">{m.id}</p>
                      </div>
                      <span
                        className={`shrink-0 px-2 py-0.5 text-[10px] font-medium rounded border ${
                          m.available
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : 'bg-slate-100 text-slate-600 border-slate-200'
                        }`}
                      >
                        {m.available ? m.authRequiredLabel : 'Key Missing'}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 leading-relaxed">{m.description}</p>
                  </div>

                  <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-2">
                    <span className="font-mono text-[11px] text-slate-500 truncate">
                      {m.endpoint}
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => void copyText(`m-${m.id}`, m.id)}
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md border border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        {copiedKey === `m-${m.id}` ? (
                          <Check className="w-3 h-3 text-emerald-600" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                        Copy ID
                      </button>
                      {(m.category === 'image' || m.category === 'video') && (
                        <button
                          type="button"
                          onClick={() => handleTestMedia(m)}
                          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md bg-slate-900 text-white hover:bg-slate-800 cursor-pointer"
                        >
                          <Zap className="w-3 h-3" />
                          Test
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      )}

      {/* Quick Connect & Live Tester */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Quick Connect */}
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Quick Connect</h2>
              <p className="text-xs text-slate-500">
                Point your client to this URL using <span className="font-mono">OPENCLAW_GATEWAY_SECRET</span>.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {(Object.keys(snippets) as SnippetTab[]).map((key) => (
              <button
                key={key}
                type="button"
                onClick={() => setSnippetTab(key)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md border cursor-pointer ${
                  snippetTab === key
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {snippets[key].label}
              </button>
            ))}
          </div>

          <div className="relative">
            <pre className="bg-slate-950 text-slate-100 rounded-lg p-4 text-xs font-mono overflow-x-auto leading-relaxed">
              {snippets[snippetTab].code}
            </pre>
            <button
              type="button"
              onClick={() => void copyText(`snip-${snippetTab}`, snippets[snippetTab].code)}
              className="absolute top-2.5 right-2.5 inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded bg-slate-800 text-slate-200 hover:bg-slate-700 cursor-pointer"
            >
              {copiedKey === `snip-${snippetTab}` ? (
                <>
                  <Check className="w-3 h-3 text-emerald-400" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" />
                  Copy
                </>
              )}
            </button>
          </div>
        </section>

        {/* Live Tester */}
        <section
          id="gateway-live-tester"
          className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Live API Test</h2>
              <p className="text-xs text-slate-500">
                Verify auth, automatic failover, and image generation in place.
              </p>
            </div>
            <div className="inline-flex rounded-lg border border-slate-200 overflow-hidden text-xs">
              {(
                [
                  { id: 'chat', label: 'Chat' },
                  { id: 'messages', label: 'Claude' },
                  { id: 'image', label: 'Image' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => {
                    setTesterMode(m.id);
                    setTesterModel(m.id === 'image' ? 'flux' : 'auto');
                  }}
                  className={`px-2.5 py-1 font-medium cursor-pointer ${
                    testerMode === m.id
                      ? 'bg-slate-900 text-white'
                      : 'bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-slate-600">
                OPENCLAW_GATEWAY_SECRET
              </label>
              <div className="relative">
                <input
                  type={showSecret ? 'text' : 'password'}
                  value={testerSecret}
                  onChange={(e) => setTesterSecret(e.target.value)}
                  placeholder={data?.authRequired ? 'Required secret header...' : 'Optional in open mode'}
                  className="w-full pr-8 pl-2.5 py-1.5 text-xs rounded-lg border border-slate-300 font-mono focus:outline-none focus:border-slate-500"
                />
                <button
                  type="button"
                  onClick={() => setShowSecret((v) => !v)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                  aria-label="Toggle secret visibility"
                >
                  {showSecret ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-medium text-slate-600">Model</label>
              <input
                type="text"
                value={testerModel}
                onChange={(e) => setTesterModel(e.target.value)}
                placeholder={testerMode === 'image' ? 'flux' : 'auto'}
                className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 font-mono focus:outline-none focus:border-slate-500"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-[11px] font-medium text-slate-600">Prompt</label>
            <textarea
              rows={2}
              value={testerPrompt}
              onChange={(e) => setTesterPrompt(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 focus:outline-none focus:border-slate-500 resize-none"
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-slate-500 font-mono">
              POST {testerMode === 'chat' ? '/v1/chat/completions' : testerMode === 'messages' ? '/v1/messages' : '/v1/images/generations'}
            </span>
            <button
              type="button"
              onClick={() => void runLiveTest()}
              disabled={testerRunning}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-60 cursor-pointer"
            >
              <Play className="w-3 h-3" />
              {testerRunning ? 'Testing...' : 'Run Test'}
            </button>
          </div>

          {testerResult && (
            <div className="space-y-2 pt-2 border-t border-slate-100">
              <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
                <span
                  className={`px-2 py-0.5 rounded font-semibold ${
                    testerResult.ok
                      ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                      : 'bg-red-50 text-red-800 border border-red-200'
                  }`}
                >
                  HTTP {testerResult.status}
                </span>
                <span className="text-slate-600">{testerResult.latencyMs}ms</span>
                {testerResult.routedVia && (
                  <span className="text-slate-700 bg-slate-100 px-2 py-0.5 rounded">
                    via {testerResult.routedVia}
                  </span>
                )}
              </div>

              {testerResult.imageUrl && (
                <div className="border border-slate-200 rounded-lg overflow-hidden bg-slate-50">
                  <img
                    src={testerResult.imageUrl}
                    alt={testerPrompt}
                    className="w-full max-h-64 object-contain"
                  />
                </div>
              )}

              <pre className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-[11px] font-mono text-slate-800 max-h-40 overflow-auto">
                {testerResult.bodyText}
              </pre>
            </div>
          )}
        </section>
      </div>

      {/* Recent Activity */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-slate-500" />
            <h2 className="text-sm font-semibold text-slate-900">
              Recent Gateway & Failover Activity
            </h2>
          </div>
          <span className="text-xs text-slate-500 font-mono">
            {data?.recentTraces.length || 0} recent
          </span>
        </div>

        {data && data.recentTraces.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  <th className="px-5 py-2">Endpoint</th>
                  <th className="px-4 py-2">Routed Via</th>
                  <th className="px-4 py-2">Status</th>
                  <th className="px-4 py-2 text-right">Latency</th>
                  <th className="px-5 py-2 text-right">Tokens</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono text-[11px]">
                {data.recentTraces.map((tr) => (
                  <tr key={tr.id} className="hover:bg-slate-50/70">
                    <td className="px-5 py-2.5 text-slate-700">{tr.endpoint}</td>
                    <td className="px-4 py-2.5 text-slate-900">
                      <span>{tr.routedVia}</span>
                      {tr.recoveredByFallback && (
                        <span className="ml-2 px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[10px]">
                          failover
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`px-1.5 py-0.5 rounded ${
                          tr.status >= 200 && tr.status < 300
                            ? 'bg-emerald-50 text-emerald-800'
                            : 'bg-red-50 text-red-800'
                        }`}
                      >
                        {tr.status}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-right text-slate-600 tabular-nums">
                      {tr.latencyMs}ms
                    </td>
                    <td className="px-5 py-2.5 text-right text-slate-600 tabular-nums">
                      {tr.totalTokens.toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="px-5 py-8 text-center text-xs text-slate-500">
            No recent gateway requests yet. Run a live test above or send a request with <span className="font-mono">OPENCLAW_GATEWAY_SECRET</span>.
          </div>
        )}
      </section>
    </div>
  );
}
