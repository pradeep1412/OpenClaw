import { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Play,
  RotateCcw,
  Square,
  XCircle,
  Plus,
  Minus,
  Trash2,
} from 'lucide-react';
import type { ProbeEntry } from './OverviewRouter';
import type { QuotaMetric, TunnelNode } from '../data/platforms';

export interface NodeProbeEntry {
  id: string;
  providerId: 'colab' | 'kaggle';
  label: string;
  url: string;
  status: 'reachable' | 'unreachable';
  latencyMs: number | null;
  detail: string;
  installedModels?: Array<{ id: string; sizeLabel?: string }>;
}

interface UsageMonitorProps {
  quotas: QuotaMetric[];
  probeResults: Record<string, ProbeEntry>;
  nodeProbeResults: Record<string, NodeProbeEntry>;
  probing: boolean;
  lastProbedAt: string | null;
  autoFailoverPercent: number;
  colabTunnels: TunnelNode[];
  kaggleTunnels: TunnelNode[];
  onUpdateTunnelPools: (colabNodes: TunnelNode[], kaggleNodes: TunnelNode[]) => void;
  onAdjustQuota: (metricId: string, delta: number) => void;
  onResetQuota: (metricId: string) => void;
  onChangeFailoverPercent: (pct: number) => void;
  onRunProbe: () => void;
}

export function UsageMonitor({
  quotas,
  probeResults,
  nodeProbeResults,
  probing,
  lastProbedAt,
  autoFailoverPercent,
  colabTunnels,
  kaggleTunnels,
  onUpdateTunnelPools,
  onAdjustQuota,
  onResetQuota,
  onChangeFailoverPercent,
  onRunProbe,
}: UsageMonitorProps) {
  const [colabDraft, setColabDraft] = useState<TunnelNode[]>(colabTunnels);
  const [kaggleDraft, setKaggleDraft] = useState<TunnelNode[]>(kaggleTunnels);
  const [activeTimerTarget, setActiveTimerTarget] = useState<'colab' | 'kaggle' | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  useEffect(() => {
    setColabDraft(colabTunnels);
  }, [colabTunnels]);

  useEffect(() => {
    setKaggleDraft(kaggleTunnels);
  }, [kaggleTunnels]);

  useEffect(() => {
    if (!activeTimerTarget) return;
    const id = window.setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [activeTimerTarget]);

  function stopAndLogTimer() {
    if (!activeTimerTarget) return;
    const hoursAdded = Math.max(0.1, Number((elapsedSeconds / 3600).toFixed(2)));
    const metricId =
      activeTimerTarget === 'colab' ? 'colab-daily-gpu' : 'kaggle-weekly-gpu';
    onAdjustQuota(metricId, hoursAdded);
    setActiveTimerTarget(null);
    setElapsedSeconds(0);
  }

  function formatTimer(secs: number) {
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = secs % 60;
    return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
  }

  function addNode(provider: 'colab' | 'kaggle') {
    const setter = provider === 'colab' ? setColabDraft : setKaggleDraft;
    setter((prev) => [
      ...prev,
      {
        id: `${provider}-${Date.now().toString(36)}`,
        providerId: provider,
        label: `${provider === 'colab' ? 'Colab' : 'Kaggle'} Account ${prev.length + 1}`,
        url: '',
        enabled: true,
        priority: prev.length,
      },
    ]);
  }

  function updateNode(
    provider: 'colab' | 'kaggle',
    id: string,
    patch: Partial<TunnelNode>
  ) {
    const setter = provider === 'colab' ? setColabDraft : setKaggleDraft;
    setter((prev) => prev.map((n) => (n.id === id ? { ...n, ...patch } : n)));
  }

  function removeNode(provider: 'colab' | 'kaggle', id: string) {
    const setter = provider === 'colab' ? setColabDraft : setKaggleDraft;
    setter((prev) =>
      prev.filter((n) => n.id !== id).map((n, idx) => ({ ...n, priority: idx }))
    );
  }

  function cleanUrlInput(raw: string) {
    let u = raw.trim();
    if (u.startsWith('url=')) u = u.slice(4).trim();
    return u.replace(/\/+$/, '');
  }

  function handleSavePools() {
    const cleanColab = colabDraft
      .map((n, idx) => ({
        ...n,
        label: n.label.trim() || `Colab Account ${idx + 1}`,
        url: cleanUrlInput(n.url),
        priority: idx,
      }))
      .filter((n) => n.url.length > 0);

    const cleanKaggle = kaggleDraft
      .map((n, idx) => ({
        ...n,
        label: n.label.trim() || `Kaggle Account ${idx + 1}`,
        url: cleanUrlInput(n.url),
        priority: idx,
      }))
      .filter((n) => n.url.length > 0);

    onUpdateTunnelPools(cleanColab, cleanKaggle);
  }

  const probeEntries: Array<{ id: string; title: string }> = [
    { id: 'github', title: 'GitHub API & Models' },
    { id: 'nvidia', title: 'NVIDIA NIM API' },
    { id: 'vercel', title: 'Vercel Hobby API' },
    { id: 'colab', title: 'Google Colab Tunnel Pool' },
    { id: 'kaggle', title: 'Kaggle 2xT4 Tunnel Pool' },
  ];

  function renderPoolCard(
    provider: 'colab' | 'kaggle',
    title: string,
    subtitle: string,
    placeholder: string,
    nodes: TunnelNode[]
  ) {
    const activeCount = nodes.filter((n) => n.enabled && n.url.trim()).length;
    return (
      <div className="border border-slate-200 rounded-xl p-4 space-y-3 bg-slate-50/50">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              {title}{' '}
              <span className="font-mono text-xs font-normal text-slate-500">
                ({activeCount} active)
              </span>
            </h2>
            <p className="text-xs text-slate-500">{subtitle}</p>
          </div>
          <button
            type="button"
            onClick={() => addNode(provider)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-800 hover:bg-slate-100 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Account
          </button>
        </div>

        {nodes.length === 0 ? (
          <div className="border border-dashed border-slate-300 rounded-lg p-4 text-center text-xs text-slate-500 bg-white">
            No {provider === 'colab' ? 'Colab' : 'Kaggle'} accounts added yet. Click "Add Account" to connect 1 or more notebooks for automatic failover.
          </div>
        ) : (
          <div className="space-y-2.5">
            {nodes.map((node, idx) => {
              const probe = nodeProbeResults[node.id];
              return (
                <div
                  key={node.id}
                  className="bg-white border border-slate-200 rounded-lg p-3 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <span className="text-xs font-mono text-slate-400 shrink-0">
                        #{idx + 1}
                      </span>
                      <input
                        type="text"
                        value={node.label}
                        onChange={(e) =>
                          updateNode(provider, node.id, { label: e.target.value })
                        }
                        aria-label={`${title} label ${idx + 1}`}
                        placeholder={`${provider === 'colab' ? 'Colab' : 'Kaggle'} Account ${idx + 1}`}
                        className="w-full max-w-[200px] px-2.5 py-1 text-xs font-medium text-slate-900 bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-teal-600 focus:bg-white"
                      />
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {probe && (
                        <span
                          className={`text-xs font-mono tabular-nums ${
                            probe.status === 'reachable'
                              ? 'text-emerald-700'
                              : 'text-red-700'
                          }`}
                        >
                          {probe.status === 'reachable'
                            ? `Online · ${probe.latencyMs ?? 0} ms`
                            : probe.detail}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          updateNode(provider, node.id, { enabled: !node.enabled })
                        }
                        className={`px-2 py-1 text-xs font-medium rounded border whitespace-nowrap shrink-0 cursor-pointer ${
                          node.enabled
                            ? 'bg-teal-50 border-teal-300 text-teal-900'
                            : 'bg-slate-100 border-slate-300 text-slate-500'
                        }`}
                      >
                        {node.enabled ? 'Active' : 'Paused'}
                      </button>
                      <button
                        type="button"
                        onClick={() => removeNode(provider, node.id)}
                        aria-label={`Remove ${node.label}`}
                        className="p-1 text-slate-400 hover:text-red-600 rounded cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <input
                    type="url"
                    value={node.url}
                    onChange={(e) =>
                      updateNode(provider, node.id, { url: e.target.value })
                    }
                    aria-label={`${title} URL ${idx + 1}`}
                    placeholder={placeholder}
                    className="w-full px-3 py-1.5 text-xs font-mono bg-slate-50 border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-teal-600 focus:bg-white"
                  />

                  {probe?.status === 'reachable' && (
                    <div className="pt-1 flex flex-wrap items-center gap-1.5 text-xs text-slate-600">
                      <span className="font-mono text-slate-500">ollama list:</span>
                      {probe.installedModels && probe.installedModels.length > 0 ? (
                        probe.installedModels.map((m) => (
                          <span
                            key={m.id}
                            className="font-mono bg-slate-100 border border-slate-200 rounded px-1.5 py-0.5 text-slate-800"
                          >
                            {m.id}
                            {m.sizeLabel ? ` (${m.sizeLabel})` : ''}
                          </span>
                        ))
                      ) : (
                        <span className="text-amber-700 font-medium">
                          empty — run !ollama pull &lt;model&gt; in notebook
                        </span>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {/* 1. Live Server Probe Results & Multi-Account Tunnel Pools */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-5 border-b border-slate-200">
          <div>
            <h1 className="text-xl font-semibold text-slate-900">
              Usage Monitor & Multi-Account Tunnel Pools
            </h1>
            <p className="text-sm text-slate-600 mt-0.5">
              Connect multiple Google Colab and Kaggle accounts with automatic failover across accounts, and probe live API limits.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleSavePools}
              className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Save & Probe Tunnels
            </button>
            <button
              type="button"
              onClick={onRunProbe}
              disabled={probing}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Activity className="w-3.5 h-3.5" />
              {probing ? 'Probing Endpoints...' : 'Run Live Probe'}
            </button>
          </div>
        </div>

        {/* Multi-Account Colab & Kaggle Tunnel Pools */}
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
          {renderPoolCard(
            'colab',
            'Google Colab Accounts',
            'Failover order: Account #1 -> #2 -> #3 (/v1 auto-added)',
            'https://xxxx.ngrok-free.app or https://xxxx.trycloudflare.com/v1',
            colabDraft
          )}
          {renderPoolCard(
            'kaggle',
            'Kaggle 2xT4 Accounts',
            'Combine multiple 30 hrs/wk Kaggle pools automatically',
            'https://xxxx.trycloudflare.com/v1 or https://xxxx.ngrok-free.app',
            kaggleDraft
          )}
        </div>

        {/* Probe Matrix */}
        <div className="border border-slate-200 rounded-lg divide-y divide-slate-200">
          {probeEntries.map((item) => {
            const entry = probeResults[item.id];
            const isReachable = entry?.status === 'reachable';
            const isAuthMissing = entry?.status === 'auth_missing';
            const isUnconfigured = !entry || entry.status === 'unconfigured';

            const StatusIcon = isReachable
              ? CheckCircle2
              : isAuthMissing || isUnconfigured
              ? AlertTriangle
              : XCircle;
            const statusColor = isReachable
              ? 'text-emerald-700'
              : isAuthMissing || isUnconfigured
              ? 'text-amber-700'
              : 'text-red-700';

            return (
              <div
                key={item.id}
                className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
              >
                <div className="space-y-0.5">
                  <p className="text-sm font-medium text-slate-900">{item.title}</p>
                  <p className="text-xs text-slate-600">
                    {entry ? entry.detail : 'Click "Run Live Probe" to query server connectivity.'}
                  </p>
                  {entry?.rateLimit && (
                    <p className="text-xs font-mono tabular-nums text-slate-500">
                      Live GitHub Core Quota: {entry.rateLimit.remaining} / {entry.rateLimit.limit} remaining · Resets {new Date(entry.rateLimit.resetAt).toLocaleTimeString()}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-3 shrink-0 font-mono tabular-nums text-xs">
                  {entry?.latencyMs !== null && entry?.latencyMs !== undefined && (
                    <span className="text-slate-500">{entry.latencyMs} ms</span>
                  )}
                  <span className={`inline-flex items-center gap-1 font-medium ${statusColor}`}>
                    <StatusIcon className="w-3.5 h-3.5 shrink-0" />
                    {entry ? entry.status.replace('_', ' ') : 'pending'}
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        {lastProbedAt && (
          <p className="text-xs text-slate-500 font-mono tabular-nums">
            Last probed at {new Date(lastProbedAt).toLocaleTimeString()}
          </p>
        )}
      </section>

      {/* 2. GPU Session Timer & Auto-Failover Guardrail */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Colab & Kaggle GPU Session Stopwatch
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Colab and Kaggle do not expose free-tier GPU billing APIs. Time your active notebook session and commit elapsed hours to your weekly pool.
            </p>
          </div>

          <div className="flex items-center justify-between bg-slate-50 border border-slate-200 rounded-lg px-4 py-3">
            <div>
              <p className="text-xs text-slate-500">
                {activeTimerTarget
                  ? `Timing ${activeTimerTarget === 'colab' ? 'Google Colab T4' : 'Kaggle 2xT4'}`
                  : 'Stopwatch Idle'}
              </p>
              <p className="text-2xl font-semibold font-mono tabular-nums text-slate-900">
                {formatTimer(elapsedSeconds)}
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {!activeTimerTarget ? (
                <>
                  <button
                    type="button"
                    onClick={() => setActiveTimerTarget('colab')}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-800 hover:bg-slate-100 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                    Start Colab
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTimerTarget('kaggle')}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                    Start Kaggle
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={stopAndLogTimer}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-red-600 text-white hover:bg-red-700 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Square className="w-3.5 h-3.5" />
                  Stop & Log Hours
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Automatic Failover Threshold
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Automatically switch OpenClaw to the next provider in your fallback cascade when tracked usage crosses this threshold.
              </p>
            </div>
            <span className="text-xl font-semibold font-mono tabular-nums text-teal-700 shrink-0">
              {autoFailoverPercent}%
            </span>
          </div>

          <input
            type="range"
            min={50}
            max={98}
            step={1}
            value={autoFailoverPercent}
            onChange={(e) => onChangeFailoverPercent(Number(e.target.value))}
            className="w-full accent-teal-700 cursor-pointer"
            aria-label="Auto failover threshold percentage"
          />

          <div className="flex items-center justify-between text-xs text-slate-500 font-mono tabular-nums">
            <span>50% Conservative</span>
            <span>85% Recommended</span>
            <span>98% Hard Cap</span>
          </div>
        </div>
      </section>

      {/* 3. Full Quota Ledger */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-5 border-b border-slate-200">
          <h2 className="text-base font-semibold text-slate-900">
            Free-Tier Quota Ledger
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Adjust consumed units or reset after your daily, weekly, or monthly cycle renews
          </p>
        </div>

        <div className="divide-y divide-slate-200">
          {quotas.map((metric) => {
            const pct = Math.min(100, Math.round((metric.used / metric.limit) * 100));
            const isDanger = pct >= autoFailoverPercent;
            const isWarn = !isDanger && pct >= 70;
            const barColor = isDanger
              ? 'bg-red-600'
              : isWarn
              ? 'bg-amber-600'
              : 'bg-teal-600';

            return (
              <div
                key={metric.id}
                className="px-5 py-4 flex flex-col md:flex-row md:items-center justify-between gap-4"
              >
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="text-sm font-medium text-slate-900">
                        {metric.label}
                      </span>
                      <span className="mx-2 text-slate-300" aria-hidden="true">
                        ·
                      </span>
                      <span className="text-xs text-slate-500">
                        Resets: {metric.resetCadence}
                      </span>
                    </div>
                    <span className="text-xs font-mono tabular-nums text-slate-700">
                      {metric.used} / {metric.limit} {metric.unit} ({pct}%)
                    </span>
                  </div>

                  <div className="h-2 w-full bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className={`h-full ${barColor} transition-all duration-200`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onAdjustQuota(metric.id, -metric.incrementStep)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-mono rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Minus className="w-3 h-3" />
                    {metric.incrementStep}
                  </button>
                  <button
                    type="button"
                    onClick={() => onAdjustQuota(metric.id, metric.incrementStep)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-mono rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    {metric.incrementStep}
                  </button>
                  <button
                    type="button"
                    onClick={() => onResetQuota(metric.id)}
                    title="Reset usage counter"
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 text-slate-600 hover:text-slate-900 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Reset
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
