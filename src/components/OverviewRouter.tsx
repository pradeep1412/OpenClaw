import { useState } from 'react';
import {
  ArrowRight,
  ArrowUpDown,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Zap,
  SlidersHorizontal,
  RefreshCw,
  Search,
  Sparkles,
} from 'lucide-react';
import {
  MODELS,
  PLATFORMS,
  type InferenceProviderId,
  type ModelSpec,
  type PlatformId,
  type ProviderSyncInfo,
  type QuotaMetric,
} from '../data/platforms';

export interface ProbeEntry {
  status: 'reachable' | 'auth_missing' | 'unreachable' | 'unconfigured';
  latencyMs: number | null;
  detail: string;
  rateLimit?: { remaining: number; limit: number; resetAt: string };
}

interface OverviewRouterProps {
  models: ModelSpec[];
  syncInfo: Partial<Record<InferenceProviderId, ProviderSyncInfo>>;
  syncing: boolean;
  lastSyncedAt: string | null;
  autoSyncMinutes: number;
  autoHealModel: boolean;
  primaryProvider: InferenceProviderId;
  primaryModel: string;
  fallbackOrder: InferenceProviderId[];
  fluidCompute: boolean;
  quotas: QuotaMetric[];
  probeResults: Record<string, ProbeEntry>;
  onSelectModel: (providerId: InferenceProviderId, modelId: string) => void;
  onMoveFallback: (providerId: InferenceProviderId, direction: 'up' | 'down') => void;
  onToggleFluidCompute: () => void;
  onSyncModels: () => void;
  onChangeAutoSyncMinutes: (mins: number) => void;
  onToggleAutoHeal: () => void;
  onNavigateTab: (tab: 'setup' | 'topology' | 'usage' | 'configs' | 'sandbox') => void;
  onOpenOpenRouterModal?: () => void;
}

const PROVIDER_LABELS: Record<InferenceProviderId, string> = {
  nvidia: 'NVIDIA NIM',
  github: 'GitHub Models',
  openrouter: 'OpenRouter Free',
  colab: 'Google Colab',
  kaggle: 'Kaggle 2xT4',
};

export function OverviewRouter({
  models,
  syncInfo,
  syncing,
  lastSyncedAt,
  autoSyncMinutes,
  autoHealModel,
  primaryProvider,
  primaryModel,
  fallbackOrder,
  fluidCompute,
  quotas,
  probeResults,
  onSelectModel,
  onMoveFallback,
  onToggleFluidCompute,
  onSyncModels,
  onChangeAutoSyncMinutes,
  onToggleAutoHeal,
  onNavigateTab,
  onOpenOpenRouterModal,
}: OverviewRouterProps) {
  const [providerFilter, setProviderFilter] = useState<'all' | InferenceProviderId>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const catalog = models.length > 0 ? models : MODELS;
  const activeModelObj = catalog.find((m) => m.id === primaryModel) || catalog[0];
  const orderedChain = [
    primaryProvider,
    ...fallbackOrder.filter((p) => p !== primaryProvider),
  ];

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredModels = catalog.filter((m) => {
    if (providerFilter !== 'all' && m.providerId !== providerFilter) return false;
    if (!normalizedQuery) return true;
    return (
      m.label.toLowerCase().includes(normalizedQuery) ||
      m.id.toLowerCase().includes(normalizedQuery) ||
      m.bestFor.toLowerCase().includes(normalizedQuery)
    );
  });

  const summaryCards = [
    quotas.find((q) => q.id === 'vercel-bandwidth'),
    quotas.find((q) => q.id === 'nvidia-credits'),
    quotas.find((q) => q.id === 'kaggle-weekly-gpu'),
    quotas.find((q) => q.id === 'github-models-rpd'),
  ].filter((q): q is QuotaMetric => Boolean(q));

  function getUsageTone(used: number, limit: number) {
    const pct = (used / limit) * 100;
    if (pct >= 90) {
      return {
        label: 'Near Limit',
        barClass: 'bg-red-600',
        textClass: 'text-red-700',
        Icon: XCircle,
      };
    }
    if (pct >= 75) {
      return {
        label: 'Approaching Cap',
        barClass: 'bg-amber-600',
        textClass: 'text-amber-700',
        Icon: AlertTriangle,
      };
    }
    return {
      label: 'Nominal',
      barClass: 'bg-teal-600',
      textClass: 'text-emerald-700',
      Icon: CheckCircle2,
    };
  }

  function getPlatformProbeText(platformId: PlatformId) {
    const probe = probeResults[platformId];
    if (!probe) {
      return { text: 'Not probed', tone: 'text-slate-500', Icon: SlidersHorizontal };
    }
    if (probe.status === 'reachable') {
      return {
        text: `Reachable (${probe.latencyMs ?? 0} ms)`,
        tone: 'text-emerald-700',
        Icon: CheckCircle2,
      };
    }
    if (probe.status === 'auth_missing') {
      return {
        text: 'Env key pending',
        tone: 'text-amber-700',
        Icon: AlertTriangle,
      };
    }
    if (probe.status === 'unconfigured') {
      return {
        text: 'Tunnel unset',
        tone: 'text-slate-500',
        Icon: SlidersHorizontal,
      };
    }
    return {
      text: 'Unreachable',
      tone: 'text-red-700',
      Icon: XCircle,
    };
  }

  return (
    <div className="space-y-8">
      {/* 1. Primary OpenClaw Router & Fallback Chain */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-6 pb-6 border-b border-slate-200">
          <div className="space-y-1.5 max-w-2xl">
            <p className="text-xs font-medium text-slate-500">
              Active OpenClaw Route · Vercel Free Tier Gateway
            </p>
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
              {activeModelObj.label}
            </h1>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600 font-mono tabular-nums">
              <span>Provider: {PROVIDER_LABELS[primaryProvider]}</span>
              <span aria-hidden="true">·</span>
              <span>Model ID: {primaryModel}</span>
              <span aria-hidden="true">·</span>
              <span>Ceiling: {activeModelObj.rateCeiling}</span>
              <span aria-hidden="true">·</span>
              <span>Context: {activeModelObj.contextWindow}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={onToggleFluidCompute}
              className={`px-3.5 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                fluidCompute
                  ? 'bg-teal-50 border-teal-300 text-teal-900 hover:bg-teal-100'
                  : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
              }`}
            >
              Vercel Fluid Compute: {fluidCompute ? '60s Cap (On)' : '10s Cap (Off)'}
            </button>
            <button
              type="button"
              onClick={() => onNavigateTab('sandbox')}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Zap className="w-3.5 h-3.5" />
              Test Active Route
            </button>
          </div>
        </div>

        {/* Fallback Chain Ordering */}
        <div className="pt-5">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-3">
            <h2 className="text-sm font-semibold text-slate-900">
              Automatic Failover Cascade Order
            </h2>
            <p className="text-xs text-slate-500">
              On HTTP 429 or tunnel timeout, OpenClaw steps down this chain automatically
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {orderedChain.map((provId, idx) => {
              const isPrimary = idx === 0;
              const defaultModel =
                provId === primaryProvider
                  ? activeModelObj
                  : catalog.find((m) => m.providerId === provId);
              return (
                <div
                  key={provId}
                  className={`flex items-center justify-between gap-3 px-4 py-3 rounded-lg border ${
                    isPrimary
                      ? 'border-teal-600 bg-teal-50/40'
                      : 'border-slate-200 bg-slate-50/60'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-xs text-slate-500 font-mono tabular-nums">
                      <span>{idx === 0 ? '01 Primary' : `0${idx + 1} Fallback`}</span>
                    </div>
                    <p className="text-sm font-semibold text-slate-900 truncate">
                      {PROVIDER_LABELS[provId]}
                    </p>
                    <p className="text-xs text-slate-600 truncate font-mono">
                      {defaultModel?.id}
                    </p>
                  </div>
                  {!isPrimary && (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => onMoveFallback(provId, 'up')}
                        title="Move priority higher"
                        className="p-1.5 rounded border border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:border-slate-300 cursor-pointer"
                      >
                        <ArrowUpDown className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* 2. 4-Column Free-Tier Quota Summary Strip */}
      <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {summaryCards.map((metric) => {
          const pct = Math.min(100, Math.round((metric.used / metric.limit) * 100));
          const tone = getUsageTone(metric.used, metric.limit);
          const StatusIcon = tone.Icon;
          return (
            <div
              key={metric.id}
              className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col justify-between gap-3"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-xs font-medium text-slate-500">{metric.label}</p>
                  <p className="mt-1 text-xl font-semibold text-slate-900 font-mono tabular-nums">
                    {metric.used}{' '}
                    <span className="text-xs font-normal text-slate-500">
                      / {metric.limit} {metric.unit}
                    </span>
                  </p>
                </div>
                <span className={`inline-flex items-center gap-1 text-xs font-medium ${tone.textClass}`}>
                  <StatusIcon className="w-3.5 h-3.5 shrink-0" />
                  <span className="font-mono tabular-nums">{pct}%</span>
                </span>
              </div>

              <div className="space-y-1.5">
                <div className="h-1.5 w-full bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className={`h-full ${tone.barClass} transition-all duration-200`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span>{tone.label}</span>
                  <span>Resets: {metric.resetCadence}</span>
                </div>
              </div>
            </div>
          );
        })}
      </section>

      {/* 3. Instant Dynamic Model Switcher Matrix */}
      <section className="bg-white border border-slate-200 rounded-xl">
        <div className="p-5 border-b border-slate-200 space-y-4">
          <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Dynamic OpenClaw Model Switcher
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Auto-discovers live models from NVIDIA NIM, GitHub, Colab, and Kaggle and heals if an endpoint is removed
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
                <span>Auto-sync:</span>
                <select
                  value={autoSyncMinutes}
                  onChange={(e) => onChangeAutoSyncMinutes(Number(e.target.value))}
                  className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600 cursor-pointer"
                >
                  <option value={0}>Manual</option>
                  <option value={15}>Every 15m</option>
                  <option value={60}>Every 1h</option>
                </select>
              </label>

              <button
                type="button"
                onClick={onToggleAutoHeal}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  autoHealModel
                    ? 'bg-teal-50 border-teal-300 text-teal-900 hover:bg-teal-100'
                    : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                }`}
              >
                Auto-Heal: {autoHealModel ? 'On' : 'Off'}
              </button>

              <button
                type="button"
                onClick={onSyncModels}
                disabled={syncing}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                {syncing ? 'Syncing...' : 'Sync Catalogs'}
              </button>

              {onOpenOpenRouterModal && (
                <button
                  type="button"
                  onClick={onOpenOpenRouterModal}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-purple-300 bg-purple-50 text-purple-900 hover:bg-purple-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-sm"
                  title="OpenRouter Free Tier Models Hub"
                >
                  <Sparkles className="w-3.5 h-3.5 text-purple-600" />
                  OpenRouter Free Hub
                </button>
              )}
            </div>
          </div>

          {/* Live Catalog Sync Summary Strip */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 pt-1">
            {(['nvidia', 'github', 'openrouter', 'colab', 'kaggle'] as const).map((pid) => {
              const info = syncInfo[pid];
              const count = catalog.filter((m) => m.providerId === pid).length;
              const statusText =
                info?.status === 'live_synced'
                  ? 'live'
                  : info?.status === 'auth_missing'
                  ? 'key needed'
                  : info?.status === 'unreachable'
                  ? 'offline'
                  : 'template';
              return (
                <span key={pid} className="font-mono tabular-nums">
                  {PROVIDER_LABELS[pid]}: {count} ({statusText})
                </span>
              );
            })}
            {lastSyncedAt && (
              <span className="text-slate-400 font-mono tabular-nums">
                · Synced {new Date(lastSyncedAt).toLocaleTimeString()}
              </span>
            )}
          </div>

          {/* Search & Provider Filter Bar */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="relative flex-1 max-w-sm">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter live models by ID or name..."
                className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600 focus:bg-white"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg shrink-0">
              {(
                [
                  { id: 'all', label: `All (${catalog.length})` },
                  { id: 'nvidia', label: 'NVIDIA NIM' },
                  { id: 'github', label: 'GitHub' },
                  { id: 'openrouter', label: 'OpenRouter' },
                  { id: 'colab', label: 'Colab T4' },
                  { id: 'kaggle', label: 'Kaggle 2xT4' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setProviderFilter(tab.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    providerFilter === tab.id
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {providerFilter === 'openrouter' && (
            <div className="mt-3 p-3.5 bg-gradient-to-r from-purple-50 via-slate-50 to-indigo-50 border border-purple-200 rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-purple-950">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-purple-600 shrink-0" />
                <span>
                  <strong>OpenRouter Free Tier:</strong> Zero-cost open-weights models (DeepSeek R1, Llama 3.3 70B, Gemini 2.5 Flash) ready for OpenClaw with no card required.
                </span>
              </div>
              {onOpenOpenRouterModal && (
                <button
                  type="button"
                  onClick={onOpenOpenRouterModal}
                  className="px-3 py-1.5 bg-purple-600 hover:bg-purple-700 text-white font-medium rounded-md shadow-sm whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                >
                  Explore Free Models Modal
                </button>
              )}
            </div>
          )}
        </div>

        <div className="divide-y divide-slate-200">
          {filteredModels.length === 0 ? (
            <div className="px-5 py-8 text-center text-xs text-slate-500">
              No models match "{searchQuery}". Clear the search filter or click Sync Catalogs.
            </div>
          ) : (
            filteredModels.map((model: ModelSpec) => {
              const isSelected =
                model.providerId === primaryProvider && model.id === primaryModel;
              return (
                <div
                  key={`${model.providerId}-${model.id}`}
                  className={`px-5 py-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3 transition-colors ${
                    isSelected ? 'bg-teal-50/50' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-slate-900">
                        {model.label}
                      </span>
                      <span className="text-xs text-slate-400" aria-hidden="true">
                        ·
                      </span>
                      <span className="text-xs font-medium text-slate-600">
                        {PROVIDER_LABELS[model.providerId]}
                      </span>
                      <span className="text-xs text-slate-400" aria-hidden="true">
                        ·
                      </span>
                      <span className="text-xs font-mono text-slate-500">
                        {model.id}
                      </span>
                      {model.source === 'live_api' && (
                        <>
                          <span className="text-xs text-slate-400" aria-hidden="true">
                            ·
                          </span>
                          <span className="text-xs font-medium text-emerald-700">
                            {model.isNew ? 'New Live Model' : 'Live Catalog'}
                          </span>
                        </>
                      )}
                      {model.healthStatus === 'healthy' && (
                        <>
                          <span className="text-xs text-slate-400" aria-hidden="true">
                            ·
                          </span>
                          <span className="text-xs font-mono font-medium text-emerald-700">
                            Verified {model.lastHttpStatus ?? 200}
                          </span>
                        </>
                      )}
                      {model.healthStatus === 'unhealthy' && (
                        <>
                          <span className="text-xs text-slate-400" aria-hidden="true">
                            ·
                          </span>
                          <span className="text-xs font-mono font-medium text-red-700">
                            Unhealthy ({model.lastHttpStatus ?? 'err'})
                          </span>
                        </>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
                      <span>{model.bestFor}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">Ctx {model.contextWindow}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{model.speedNote}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{model.rateCeiling}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    {model.streamRequiredOnVercel && !fluidCompute && (
                      <span className="text-xs text-amber-700 font-medium">
                        Requires SSE stream on 10s cap
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => onSelectModel(model.providerId, model.id)}
                      className={`px-3.5 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        isSelected
                          ? 'bg-teal-700 text-white'
                          : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-900 hover:text-white hover:border-slate-900'
                      }`}
                    >
                      {isSelected ? 'Active Primary' : 'Switch Model'}
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* 4. Platform Free-Tier Summary Table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-5 border-b border-slate-200 flex items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Connected Free-Tier Platforms
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Hard limits, timeout guardrails, and live probe diagnostics
            </p>
          </div>
          <div className="flex items-center gap-4 shrink-0">
            <button
              type="button"
              onClick={() => onNavigateTab('setup')}
              className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Step-by-Step Setup
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => onNavigateTab('topology')}
              className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:text-teal-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              View Wiring Layouts
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-2.5 px-5">Platform</th>
                <th className="py-2.5 px-4">Role in OpenClaw</th>
                <th className="py-2.5 px-4">Free-Tier Ceiling</th>
                <th className="py-2.5 px-4">Session / Timeout Rule</th>
                <th className="py-2.5 px-5 text-right">Probe Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-sm">
              {PLATFORMS.map((p) => {
                const probe = getPlatformProbeText(p.id);
                const ProbeIcon = probe.Icon;
                return (
                  <tr key={p.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-5 font-medium text-slate-900 whitespace-nowrap">
                      {p.name}
                      <span className="block text-xs font-normal text-slate-500">
                        {p.tierName}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-700">{p.role}</td>
                    <td className="py-3 px-4 text-xs font-mono tabular-nums text-slate-700">
                      {p.freeLimitsSummary}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600">
                      {p.timeoutOrSessionRule}
                    </td>
                    <td className="py-3 px-5 text-right whitespace-nowrap">
                      <span
                        className={`inline-flex items-center justify-end gap-1.5 text-xs font-medium font-mono tabular-nums ${probe.tone}`}
                      >
                        <ProbeIcon className="w-3.5 h-3.5 shrink-0" />
                        {probe.text}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
