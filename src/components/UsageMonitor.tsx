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
} from 'lucide-react';
import type { ProbeEntry } from './OverviewRouter';
import type { QuotaMetric } from '../data/platforms';

interface UsageMonitorProps {
  quotas: QuotaMetric[];
  probeResults: Record<string, ProbeEntry>;
  probing: boolean;
  lastProbedAt: string | null;
  autoFailoverPercent: number;
  colabTunnelHost: string;
  kaggleTunnelHost: string;
  onUpdateTunnelHosts: (colab: string, kaggle: string) => void;
  onAdjustQuota: (metricId: string, delta: number) => void;
  onResetQuota: (metricId: string) => void;
  onChangeFailoverPercent: (pct: number) => void;
  onRunProbe: () => void;
}

export function UsageMonitor({
  quotas,
  probeResults,
  probing,
  lastProbedAt,
  autoFailoverPercent,
  colabTunnelHost,
  kaggleTunnelHost,
  onUpdateTunnelHosts,
  onAdjustQuota,
  onResetQuota,
  onChangeFailoverPercent,
  onRunProbe,
}: UsageMonitorProps) {
  const [colabInput, setColabInput] = useState(colabTunnelHost);
  const [kaggleInput, setKaggleInput] = useState(kaggleTunnelHost);
  const [activeTimerTarget, setActiveTimerTarget] = useState<'colab' | 'kaggle' | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  useEffect(() => {
    setColabInput(colabTunnelHost);
  }, [colabTunnelHost]);

  useEffect(() => {
    setKaggleInput(kaggleTunnelHost);
  }, [kaggleTunnelHost]);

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

  const probeEntries: Array<{ id: string; title: string }> = [
    { id: 'github', title: 'GitHub API & Models' },
    { id: 'nvidia', title: 'NVIDIA NIM API' },
    { id: 'vercel', title: 'Vercel Hobby API' },
    { id: 'colab', title: 'Google Colab Tunnel' },
    { id: 'kaggle', title: 'Kaggle 2xT4 Tunnel' },
  ];

  return (
    <div className="space-y-8">
      {/* 1. Live Server Probe Results & Tunnel Endpoints */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-5 border-b border-slate-200">
          <div>
            <h1 className="text-xl font-semibold text-slate-900">
              Usage Monitor & Live Endpoint Probes
            </h1>
            <p className="text-sm text-slate-600 mt-0.5">
              Probe live GitHub rate limits, verify server-configured API environments, and track manual Colab/Kaggle GPU hours.
            </p>
          </div>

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

        {/* Non-secret public Cloudflare tunnel URL inputs */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label
              htmlFor="colab-tunnel-url"
              className="block text-xs font-medium text-slate-700"
            >
              Google Colab Tunnel Endpoint (ngrok or Cloudflare HTTPS · /v1 auto-added)
            </label>
            <div className="flex gap-2">
              <input
                id="colab-tunnel-url"
                type="url"
                value={colabInput}
                onChange={(e) => setColabInput(e.target.value)}
                placeholder="https://xxxx.ngrok-free.app or https://xxxx.trycloudflare.com/v1"
                className="flex-1 min-w-0 px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600 focus:bg-white"
              />
              <button
                type="button"
                onClick={() => onUpdateTunnelHosts(colabInput, kaggleInput)}
                className="px-3 py-2 text-xs font-medium border border-slate-300 rounded-lg text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Save URL
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="kaggle-tunnel-url"
              className="block text-xs font-medium text-slate-700"
            >
              Kaggle 2xT4 Public Tunnel Endpoint (non-secret HTTPS URL)
            </label>
            <div className="flex gap-2">
              <input
                id="kaggle-tunnel-url"
                type="url"
                value={kaggleInput}
                onChange={(e) => setKaggleInput(e.target.value)}
                placeholder="https://example-kaggle.trycloudflare.com/v1"
                className="flex-1 min-w-0 px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600 focus:bg-white"
              />
              <button
                type="button"
                onClick={() => onUpdateTunnelHosts(colabInput, kaggleInput)}
                className="px-3 py-2 text-xs font-medium border border-slate-300 rounded-lg text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Save URL
              </button>
            </div>
          </div>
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
