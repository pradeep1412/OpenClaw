import { useEffect, useState } from 'react';
import {
  Activity,
  FileCode2,
  GitBranch,
  Layers,
  Menu,
  Terminal,
  X,
  AlertTriangle,
  Download,
  BookOpen,
  Sparkles,
  Bell,
  Gauge,
  Radar,
} from 'lucide-react';
import {
  INITIAL_QUOTAS,
  MODELS,
  type InferenceProviderId,
  type ModelSpec,
  type ProviderSyncInfo,
  type QuotaMetric,
  type TunnelNode,
} from './data/platforms';
import { OverviewRouter, type ProbeEntry } from './components/OverviewRouter';
import { TopologyView } from './components/TopologyView';
import { UsageMonitor, type NodeProbeEntry } from './components/UsageMonitor';
import { ConfigGenerator } from './components/ConfigGenerator';
import { LiveSandbox } from './components/LiveSandbox';
import { SetupGuide } from './components/SetupGuide';
import { OpenRouterModal } from './components/OpenRouterModal';
import { TailmateInspector } from './components/TailmateInspector';
import { DiscordCronManager } from './components/DiscordCronManager';
import { FreeLlmHub } from './components/FreeLlmHub';
import { MissionController } from './components/MissionController';
import { generateOpenClawJson, generateVercelJson } from './utils/configGenerators';

type NavTab = 'overview' | 'missions' | 'freellm' | 'tailmate' | 'discord-cron' | 'setup' | 'topology' | 'usage' | 'configs' | 'sandbox';

interface PersistedState {
  primaryProvider: InferenceProviderId;
  primaryModel: string;
  fallbackOrder: InferenceProviderId[];
  fluidCompute: boolean;
  autoFailoverPercent: number;
  autoHealModel: boolean;
  autoSyncMinutes: number;
  colabTunnelHost: string;
  kaggleTunnelHost: string;
  colabTunnels: TunnelNode[];
  kaggleTunnels: TunnelNode[];
  quotas: QuotaMetric[];
  completedSetupSteps: string[];
}

const STORAGE_KEY = 'clawmesh_state_v1';

const DEFAULT_STATE: PersistedState = {
  primaryProvider: 'nvidia',
  primaryModel: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
  fallbackOrder: ['nvidia', 'github', 'openrouter', 'kaggle', 'colab'],
  fluidCompute: true,
  autoFailoverPercent: 85,
  autoHealModel: true,
  autoSyncMinutes: 15,
  colabTunnelHost: '',
  kaggleTunnelHost: '',
  colabTunnels: [],
  kaggleTunnels: [],
  quotas: INITIAL_QUOTAS,
  completedSetupSteps: [],
};

const NAV_ITEMS: Array<{ id: NavTab; label: string; Icon: typeof Layers }> = [
  { id: 'overview', label: 'Model Switcher', Icon: Layers },
  { id: 'missions', label: 'Mission Control', Icon: Radar },
  { id: 'freellm', label: 'Models & API', Icon: Gauge },
  { id: 'tailmate', label: 'TailMate Logs', Icon: Terminal },
  { id: 'discord-cron', label: 'Discord & Cron', Icon: Bell },
  { id: 'setup', label: 'Setup Guide', Icon: BookOpen },
  { id: 'topology', label: 'Wiring Layouts', Icon: GitBranch },
  { id: 'usage', label: 'Usage & Probes', Icon: Activity },
  { id: 'configs', label: 'Config & Deploy', Icon: FileCode2 },
  { id: 'sandbox', label: 'Route Sandbox', Icon: Terminal },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [state, setState] = useState<PersistedState>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<PersistedState>;
        const validModel = MODELS.some((m) => m.id === parsed.primaryModel);
        const migratedColabTunnels: TunnelNode[] =
          Array.isArray(parsed.colabTunnels) && parsed.colabTunnels.length > 0
            ? parsed.colabTunnels
            : parsed.colabTunnelHost?.trim()
            ? [
                {
                  id: 'colab-1',
                  providerId: 'colab',
                  label: 'Colab Account 1',
                  url: parsed.colabTunnelHost.trim(),
                  enabled: true,
                  priority: 0,
                },
              ]
            : [];
        const migratedKaggleTunnels: TunnelNode[] =
          Array.isArray(parsed.kaggleTunnels) && parsed.kaggleTunnels.length > 0
            ? parsed.kaggleTunnels
            : parsed.kaggleTunnelHost?.trim()
            ? [
                {
                  id: 'kaggle-1',
                  providerId: 'kaggle',
                  label: 'Kaggle Account 1',
                  url: parsed.kaggleTunnelHost.trim(),
                  enabled: true,
                  priority: 0,
                },
              ]
            : [];
        return {
          ...DEFAULT_STATE,
          ...parsed,
          primaryProvider: validModel && parsed.primaryProvider
            ? parsed.primaryProvider
            : DEFAULT_STATE.primaryProvider,
          primaryModel: validModel && parsed.primaryModel
            ? parsed.primaryModel
            : DEFAULT_STATE.primaryModel,
          colabTunnels: migratedColabTunnels,
          kaggleTunnels: migratedKaggleTunnels,
          colabTunnelHost:
            migratedColabTunnels.find((n) => n.enabled)?.url || parsed.colabTunnelHost || '',
          kaggleTunnelHost:
            migratedKaggleTunnels.find((n) => n.enabled)?.url || parsed.kaggleTunnelHost || '',
          quotas: Array.isArray(parsed.quotas) && parsed.quotas.length > 0
            ? parsed.quotas
            : INITIAL_QUOTAS,
          autoHealModel: typeof parsed.autoHealModel === 'boolean' ? parsed.autoHealModel : true,
          autoSyncMinutes: typeof parsed.autoSyncMinutes === 'number' ? parsed.autoSyncMinutes : 15,
          completedSetupSteps: Array.isArray(parsed.completedSetupSteps)
            ? parsed.completedSetupSteps
            : [],
        };
      }
    } catch {
      // Fallback to default state
    }
    return DEFAULT_STATE;
  });

  const [liveModels, setLiveModels] = useState<ModelSpec[]>(MODELS);
  const [syncInfo, setSyncInfo] = useState<Partial<Record<InferenceProviderId, ProviderSyncInfo>>>({});
  const [syncing, setSyncing] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [healNotice, setHealNotice] = useState<string | null>(null);

  const [probeResults, setProbeResults] = useState<Record<string, ProbeEntry>>({});
  const [nodeProbeResults, setNodeProbeResults] = useState<Record<string, NodeProbeEntry>>({});
  const [probing, setProbing] = useState(false);
  const [lastProbedAt, setLastProbedAt] = useState<string | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [openRouterModalOpen, setOpenRouterModalOpen] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore quota errors
    }
  }, [state]);

  async function syncRoutingToServer(next: PersistedState, forcePools = false) {
    try {
      const payload: Record<string, unknown> = {
        primaryProvider: next.primaryProvider,
        primaryModel: next.primaryModel,
        fallbackOrder: next.fallbackOrder,
        fluidCompute: next.fluidCompute,
        autoFailoverPercent: next.autoFailoverPercent,
        autoHealModel: next.autoHealModel,
        autoSyncMinutes: next.autoSyncMinutes,
      };
      if (forcePools || next.colabTunnels.length > 0) {
        payload.colabTunnels = next.colabTunnels;
        payload.colabTunnelHost = next.colabTunnelHost;
      }
      if (forcePools || next.kaggleTunnels.length > 0) {
        payload.kaggleTunnels = next.kaggleTunnels;
        payload.kaggleTunnelHost = next.kaggleTunnelHost;
      }
      await fetch('/api/routing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
    } catch {
      // Non-fatal if offline
    }
  }

  async function syncAllModels(
    colabUrl = state.colabTunnelHost,
    kaggleUrl = state.kaggleTunnelHost,
    autoHeal = state.autoHealModel,
    colabNodes = state.colabTunnels,
    kaggleNodes = state.kaggleTunnels
  ) {
    setSyncing(true);
    try {
      const body: Record<string, unknown> = {
        colabTunnelUrl: colabUrl,
        kaggleTunnelUrl: kaggleUrl,
        autoHeal,
      };
      if (colabNodes.length > 0) body.colabTunnels = colabNodes;
      if (kaggleNodes.length > 0) body.kaggleTunnels = kaggleNodes;

      const res = await fetch('/api/models/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        syncedAt: string;
        models: ModelSpec[];
        providers: Partial<Record<InferenceProviderId, ProviderSyncInfo>>;
        healed: { previousModel: string; nextProvider: InferenceProviderId; nextModel: string } | null;
        routing: {
          colabTunnelHost?: string;
          kaggleTunnelHost?: string;
          colabTunnels?: TunnelNode[];
          kaggleTunnels?: TunnelNode[];
        };
      };
      if (Array.isArray(data.models) && data.models.length > 0) {
        setLiveModels(data.models);
      }
      if (data.providers) {
        setSyncInfo(data.providers);
      }
      setLastSyncedAt(data.syncedAt);

      if (data.healed) {
        setHealNotice(
          `Auto-healed primary route: ${data.healed.previousModel} was unavailable, switched automatically to ${data.healed.nextProvider}/${data.healed.nextModel}.`
        );
        setState((prev) => ({
          ...prev,
          primaryProvider: data.healed!.nextProvider,
          primaryModel: data.healed!.nextModel,
        }));
      }

      // Sync back any tunnel accounts auto-registered from Colab/Kaggle via /api/tunnel/register or server env
      if (data.routing) {
        setState((prev) => {
          const nextColabTunnels =
            Array.isArray(data.routing.colabTunnels) && data.routing.colabTunnels.length > 0
              ? data.routing.colabTunnels
              : prev.colabTunnels;
          const nextKaggleTunnels =
            Array.isArray(data.routing.kaggleTunnels) && data.routing.kaggleTunnels.length > 0
              ? data.routing.kaggleTunnels
              : prev.kaggleTunnels;
          return {
            ...prev,
            colabTunnels: nextColabTunnels,
            kaggleTunnels: nextKaggleTunnels,
            colabTunnelHost: data.routing.colabTunnelHost || prev.colabTunnelHost,
            kaggleTunnelHost: data.routing.kaggleTunnelHost || prev.kaggleTunnelHost,
          };
        });
      }
    } catch {
      // Keep existing catalog if offline
    } finally {
      setSyncing(false);
    }
  }

  async function runLiveProbe(
    colabUrl = state.colabTunnelHost,
    kaggleUrl = state.kaggleTunnelHost,
    colabNodes = state.colabTunnels,
    kaggleNodes = state.kaggleTunnels
  ) {
    setProbing(true);
    setProbeError(null);
    try {
      const body: Record<string, unknown> = {
        colabTunnelUrl: colabUrl,
        kaggleTunnelUrl: kaggleUrl,
      };
      if (colabNodes.length > 0) body.colabTunnels = colabNodes;
      if (kaggleNodes.length > 0) body.kaggleTunnels = kaggleNodes;

      const res = await fetch('/api/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        throw new Error(`Probe endpoint returned HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        probedAt: string;
        results: Record<string, ProbeEntry>;
        nodeResults?: Record<string, NodeProbeEntry>;
      };
      setProbeResults(data.results);
      if (data.nodeResults) {
        setNodeProbeResults(data.nodeResults);
      }
      setLastProbedAt(data.probedAt);
    } catch (err) {
      setProbeError(err instanceof Error ? err.message : 'Unable to run probe.');
    } finally {
      setProbing(false);
    }
  }

  useEffect(() => {
    void syncRoutingToServer(state).then(() => {
      void syncAllModels(
        state.colabTunnelHost,
        state.kaggleTunnelHost,
        state.autoHealModel,
        state.colabTunnels,
        state.kaggleTunnels
      );
      void runLiveProbe();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!state.autoSyncMinutes || state.autoSyncMinutes <= 0) return;
    const ms = state.autoSyncMinutes * 60 * 1000;
    const id = window.setInterval(() => {
      void syncAllModels(
        state.colabTunnelHost,
        state.kaggleTunnelHost,
        state.autoHealModel,
        state.colabTunnels,
        state.kaggleTunnels
      );
    }, ms);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    state.autoSyncMinutes,
    state.autoHealModel,
    state.colabTunnelHost,
    state.kaggleTunnelHost,
    state.colabTunnels,
    state.kaggleTunnels,
  ]);

  function handleSelectModel(providerId: InferenceProviderId, modelId: string) {
    setState((prev) => {
      const next: PersistedState = {
        ...prev,
        primaryProvider: providerId,
        primaryModel: modelId,
      };
      void syncRoutingToServer(next);
      return next;
    });
  }

  function handleMoveFallback(providerId: InferenceProviderId, direction: 'up' | 'down') {
    setState((prev) => {
      const others = prev.fallbackOrder.filter((p) => p !== prev.primaryProvider);
      const idx = others.indexOf(providerId);
      if (idx === -1) return prev;
      const targetIdx = direction === 'up' ? Math.max(0, idx - 1) : Math.min(others.length - 1, idx + 1);
      const reordered = [...others];
      const [moved] = reordered.splice(idx, 1);
      reordered.splice(targetIdx, 0, moved);
      const next: PersistedState = {
        ...prev,
        fallbackOrder: [prev.primaryProvider, ...reordered],
      };
      void syncRoutingToServer(next);
      return next;
    });
  }

  function handleToggleFluidCompute() {
    setState((prev) => {
      const next = { ...prev, fluidCompute: !prev.fluidCompute };
      void syncRoutingToServer(next);
      return next;
    });
  }

  function handleUpdateTunnelPools(colabNodes: TunnelNode[], kaggleNodes: TunnelNode[]) {
    const firstColab = colabNodes.find((n) => n.enabled && n.url.trim())?.url.trim() || '';
    const firstKaggle = kaggleNodes.find((n) => n.enabled && n.url.trim())?.url.trim() || '';
    setState((prev) => {
      const next: PersistedState = {
        ...prev,
        colabTunnels: colabNodes,
        kaggleTunnels: kaggleNodes,
        colabTunnelHost: firstColab,
        kaggleTunnelHost: firstKaggle,
      };
      void syncRoutingToServer(next, true).then(() => {
        void runLiveProbe(firstColab, firstKaggle, colabNodes, kaggleNodes);
        void syncAllModels(firstColab, firstKaggle, next.autoHealModel, colabNodes, kaggleNodes);
      });
      return next;
    });
  }

  function handleAdjustQuota(metricId: string, delta: number) {
    setState((prev) => ({
      ...prev,
      quotas: prev.quotas.map((q) => {
        if (q.id !== metricId) return q;
        const nextVal = Math.max(0, Number((q.used + delta).toFixed(2)));
        return { ...q, used: nextVal };
      }),
    }));
  }

  function handleResetQuota(metricId: string) {
    setState((prev) => ({
      ...prev,
      quotas: prev.quotas.map((q) => (q.id === metricId ? { ...q, used: 0 } : q)),
    }));
  }

  function handleExportQuickBundle() {
    const payload = {
      openclaw: JSON.parse(generateOpenClawJson(state, liveModels)),
      vercel: JSON.parse(generateVercelJson(state)),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'openclaw-vercel-config.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  // Check if active primary provider quota is above autoFailoverPercent
  const primaryOverThreshold = state.quotas.find(
    (q) =>
      q.platformId === state.primaryProvider &&
      (q.used / q.limit) * 100 >= state.autoFailoverPercent
  );

  const recommendedFallbackProvider =
    state.fallbackOrder.find((p) => p !== state.primaryProvider) || 'github';
  const recommendedFallbackModel =
    liveModels.find((m) => m.providerId === recommendedFallbackProvider)?.id ||
    'gpt-4o-mini';

  const currentNavLabel =
    NAV_ITEMS.find((item) => item.id === activeTab)?.label || 'Model Switcher';

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-white border-r border-slate-200">
        <div className="h-16 px-6 flex items-center border-b border-slate-200">
          <span className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap">
            ClawMesh
          </span>
        </div>

        <nav className="flex-1 px-3 py-5 space-y-1" aria-label="Primary Navigation">
          {NAV_ITEMS.map(({ id, label, Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 space-y-1.5">
          <p className="text-xs font-medium text-slate-500">Active OpenClaw Target</p>
          <p className="text-xs font-mono font-medium text-slate-900 truncate">
            {state.primaryProvider}/{state.primaryModel}
          </p>
          <p className="text-xs text-slate-500 font-mono tabular-nums">
            Vercel Cap: {state.fluidCompute ? '60s Fluid' : '10s Standard'}
          </p>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-50 w-64 max-w-xs bg-white border-r border-slate-200 flex flex-col">
            <div className="h-16 px-5 flex items-center justify-between border-b border-slate-200">
              <span className="text-lg font-bold tracking-tight text-slate-900">
                ClawMesh
              </span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 cursor-pointer"
                aria-label="Close navigation menu"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1">
              {NAV_ITEMS.map(({ id, label, Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setActiveTab(id);
                    setMobileMenuOpen(false);
                  }}
                  className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                    activeTab === id
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{label}</span>
                </button>
              ))}
            </nav>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        {/* Top Header Bar (Breadcrumb on left, 2 crisp actions on right) */}
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-8 flex items-center justify-between gap-4 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 -ml-2 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
              aria-label="Open navigation menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm truncate">
              <span className="text-slate-500 hidden sm:inline">OpenClaw Mesh</span>
              <span className="text-slate-300 hidden sm:inline" aria-hidden="true">
                /
              </span>
              <span className="font-semibold text-slate-900 truncate">
                {currentNavLabel}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setOpenRouterModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-purple-300 bg-purple-50 text-purple-900 hover:bg-purple-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-sm"
              title="OpenRouter Free Models Hub"
            >
              <Sparkles className="w-3.5 h-3.5 text-purple-600" />
              OpenRouter Free Models
            </button>
            <button
              type="button"
              onClick={() => void runLiveProbe()}
              disabled={probing}
              className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {probing ? 'Probing...' : 'Probe Limits'}
            </button>
            <button
              type="button"
              onClick={handleExportQuickBundle}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Export Config
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-8 max-w-7xl w-full mx-auto space-y-6">
          {/* Threshold Warning Banner */}
          {primaryOverThreshold && (
            <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 text-sm text-amber-900">
                <AlertTriangle className="w-4 h-4 text-amber-700 mt-0.5 shrink-0" />
                <div>
                  <span className="font-semibold">{primaryOverThreshold.label}</span> has reached{' '}
                  <span className="font-mono tabular-nums">
                    {Math.round((primaryOverThreshold.used / primaryOverThreshold.limit) * 100)}%
                  </span>{' '}
                  of its free-tier limit (threshold: {state.autoFailoverPercent}%).
                </div>
              </div>
              <button
                type="button"
                onClick={() =>
                  handleSelectModel(recommendedFallbackProvider, recommendedFallbackModel)
                }
                className="px-3.5 py-1.5 text-xs font-medium rounded-lg bg-amber-900 text-white hover:bg-amber-800 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Failover to {recommendedFallbackProvider}/{recommendedFallbackModel}
              </button>
            </div>
          )}

          {healNotice && (
            <div className="bg-teal-50 border border-teal-300 rounded-xl px-4 py-3 flex items-center justify-between gap-3 text-xs text-teal-900">
              <span>{healNotice}</span>
              <button
                type="button"
                onClick={() => setHealNotice(null)}
                className="font-medium underline cursor-pointer shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {probeError && (
            <div className="bg-red-50 border border-red-200 rounded-xl px-4 py-3 text-xs text-red-800">
              {probeError}
            </div>
          )}

          {activeTab === 'overview' && (
            <OverviewRouter
              models={liveModels}
              syncInfo={syncInfo}
              syncing={syncing}
              lastSyncedAt={lastSyncedAt}
              autoSyncMinutes={state.autoSyncMinutes}
              autoHealModel={state.autoHealModel}
              primaryProvider={state.primaryProvider}
              primaryModel={state.primaryModel}
              fallbackOrder={state.fallbackOrder}
              fluidCompute={state.fluidCompute}
              quotas={state.quotas}
              probeResults={probeResults}
              onSelectModel={handleSelectModel}
              onMoveFallback={handleMoveFallback}
              onToggleFluidCompute={handleToggleFluidCompute}
              onSyncModels={() =>
                void syncAllModels(state.colabTunnelHost, state.kaggleTunnelHost, state.autoHealModel)
              }
              onChangeAutoSyncMinutes={(mins) =>
                setState((prev) => {
                  const next = { ...prev, autoSyncMinutes: mins };
                  void syncRoutingToServer(next);
                  return next;
                })
              }
              onToggleAutoHeal={() =>
                setState((prev) => {
                  const next = { ...prev, autoHealModel: !prev.autoHealModel };
                  void syncRoutingToServer(next);
                  return next;
                })
              }
              onNavigateTab={(t) => setActiveTab(t)}
              onOpenOpenRouterModal={() => setOpenRouterModalOpen(true)}
            />
          )}

          {activeTab === 'missions' && (
            <MissionController
              models={liveModels}
              primaryProvider={state.primaryProvider}
              primaryModel={state.primaryModel}
              onNavigateTab={(t) => setActiveTab(t)}
            />
          )}

          {activeTab === 'freellm' && (
            <FreeLlmHub
              primaryProvider={state.primaryProvider}
              primaryModel={state.primaryModel}
              onSelectModel={handleSelectModel}
              onNavigateTab={(t) => setActiveTab(t)}
            />
          )}

          {activeTab === 'tailmate' && (
            <TailmateInspector
              models={liveModels}
              primaryProvider={state.primaryProvider}
              primaryModel={state.primaryModel}
              onNavigateTab={(t) => setActiveTab(t)}
            />
          )}

          {activeTab === 'discord-cron' && (
            <DiscordCronManager
              primaryProvider={state.primaryProvider}
              primaryModel={state.primaryModel}
              colabTunnels={state.colabTunnels}
              kaggleTunnels={state.kaggleTunnels}
              onNavigateTab={(t) => setActiveTab(t)}
            />
          )}

          {activeTab === 'setup' && (
            <SetupGuide
              config={state}
              models={liveModels}
              completedSteps={state.completedSetupSteps}
              onToggleStep={(stepId) =>
                setState((prev) => ({
                  ...prev,
                  completedSetupSteps: prev.completedSetupSteps.includes(stepId)
                    ? prev.completedSetupSteps.filter((id) => id !== stepId)
                    : [...prev.completedSetupSteps, stepId],
                }))
              }
              onNavigateTab={(t) => setActiveTab(t)}
            />
          )}

          {activeTab === 'topology' && (
            <TopologyView onOpenConfigs={() => setActiveTab('configs')} />
          )}

          {activeTab === 'usage' && (
            <UsageMonitor
              quotas={state.quotas}
              probeResults={probeResults}
              nodeProbeResults={nodeProbeResults}
              probing={probing}
              lastProbedAt={lastProbedAt}
              autoFailoverPercent={state.autoFailoverPercent}
              colabTunnels={state.colabTunnels}
              kaggleTunnels={state.kaggleTunnels}
              onUpdateTunnelPools={handleUpdateTunnelPools}
              onAdjustQuota={handleAdjustQuota}
              onResetQuota={handleResetQuota}
              onChangeFailoverPercent={(pct) =>
                setState((prev) => ({ ...prev, autoFailoverPercent: pct }))
              }
              onRunProbe={() => {
                void runLiveProbe();
                void syncAllModels(
                  state.colabTunnelHost,
                  state.kaggleTunnelHost,
                  state.autoHealModel,
                  state.colabTunnels,
                  state.kaggleTunnels
                );
              }}
            />
          )}

          {activeTab === 'configs' && <ConfigGenerator config={state} models={liveModels} />}

          {activeTab === 'sandbox' && (
            <LiveSandbox
              models={liveModels}
              primaryProvider={state.primaryProvider}
              primaryModel={state.primaryModel}
              fluidCompute={state.fluidCompute}
              colabTunnelHost={state.colabTunnelHost}
              kaggleTunnelHost={state.kaggleTunnelHost}
              colabTunnels={state.colabTunnels}
              kaggleTunnels={state.kaggleTunnels}
              onSyncProviderModels={() =>
                syncAllModels(
                  state.colabTunnelHost,
                  state.kaggleTunnelHost,
                  state.autoHealModel,
                  state.colabTunnels,
                  state.kaggleTunnels
                )
              }
              onAfterRouteTest={() =>
                void syncAllModels(
                  state.colabTunnelHost,
                  state.kaggleTunnelHost,
                  state.autoHealModel,
                  state.colabTunnels,
                  state.kaggleTunnels
                )
              }
            />
          )}
        </main>
      </div>

      <OpenRouterModal
        isOpen={openRouterModalOpen}
        onClose={() => setOpenRouterModalOpen(false)}
        models={liveModels}
        currentPrimaryModel={state.primaryModel}
        onSelectModel={(providerId, modelId) => handleSelectModel(providerId, modelId)}
      />
    </div>
  );
}
