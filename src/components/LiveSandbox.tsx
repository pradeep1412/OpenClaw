import { useState } from 'react';
import { Play, CheckCircle2, AlertTriangle, Clock } from 'lucide-react';
import { MODELS, type InferenceProviderId, type ModelSpec } from '../data/platforms';

interface SimulationResult {
  mode: 'live_success' | 'live_error' | 'dry_run';
  recoveredByFallback?: boolean;
  primaryAttemptError?: string;
  httpStatus: number | null;
  latencyMs: number | null;
  timeoutBudgetMs: number;
  withinVercelLimit: boolean;
  providerId: string;
  modelId: string;
  endpoint: string;
  authEnvName: string;
  fallbackChain: string[];
  requestPayload: Record<string, unknown>;
  responsePreview: string;
}

interface LiveSandboxProps {
  models: ModelSpec[];
  primaryProvider: InferenceProviderId;
  primaryModel: string;
  fluidCompute: boolean;
  colabTunnelHost: string;
  kaggleTunnelHost: string;
  onAfterRouteTest?: () => void;
}

const PROMPT_PRESETS = [
  {
    label: 'Agent Triage',
    prompt: 'Summarize the active OpenClaw routing path and confirm tool-calling readiness in two sentences.',
  },
  {
    label: 'Code Patch',
    prompt: 'Write a 5-line TypeScript helper that validates an OpenAI-compatible SSE stream chunk.',
  },
  {
    label: 'Reasoning Test',
    prompt: 'Compare 10s standard Vercel Hobby timeout vs 60s Fluid Compute when streaming 70B LLM tokens.',
  },
];

export function LiveSandbox({
  models,
  primaryProvider,
  primaryModel,
  fluidCompute,
  colabTunnelHost,
  kaggleTunnelHost,
  onAfterRouteTest,
}: LiveSandboxProps) {
  const [selectedProvider, setSelectedProvider] =
    useState<InferenceProviderId>(primaryProvider);
  const [selectedModel, setSelectedModel] = useState<string>(primaryModel);
  const [prompt, setPrompt] = useState(PROMPT_PRESETS[0].prompt);
  const [autoFallback, setAutoFallback] = useState(true);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<SimulationResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const catalog = models.length > 0 ? models : MODELS;
  const providerModels = catalog.filter((m) => m.providerId === selectedProvider);

  function handleProviderChange(newProvider: InferenceProviderId) {
    setSelectedProvider(newProvider);
    if (newProvider === primaryProvider) {
      setSelectedModel(primaryModel);
    } else {
      const first = catalog.find((m) => m.providerId === newProvider);
      if (first) setSelectedModel(first.id);
    }
  }

  async function runTest() {
    setRunning(true);
    setError(null);
    try {
      const tunnelUrl =
        selectedProvider === 'colab'
          ? colabTunnelHost
          : selectedProvider === 'kaggle'
          ? kaggleTunnelHost
          : undefined;

      const res = await fetch('/api/openclaw/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt,
          providerId: selectedProvider,
          modelId: selectedModel,
          fluidCompute,
          tunnelUrl,
          autoFallback,
        }),
      });
      if (!res.ok) {
        throw new Error(`Server returned HTTP ${res.status}`);
      }
      const data = (await res.json()) as SimulationResult;
      setResult(data);
      onAfterRouteTest?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Route test failed.');
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="space-y-8">
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-slate-200">
          <div>
            <h1 className="text-xl font-semibold text-slate-900">
              OpenClaw Route Sandbox
            </h1>
            <p className="text-sm text-slate-600 mt-0.5">
              Validate OpenAI-compatible payloads, measure latency against Vercel Hobby timeout caps, and execute live completions when server env keys are configured.
            </p>
          </div>

          <button
            type="button"
            onClick={() => {
              setSelectedProvider(primaryProvider);
              setSelectedModel(primaryModel);
            }}
            className="px-3.5 py-2 text-xs font-medium border border-slate-300 rounded-lg text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Sync with Active Primary
          </button>
        </div>

        {/* Target Provider & Model Selectors */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label
              htmlFor="sandbox-provider"
              className="block text-xs font-medium text-slate-700"
            >
              Target Platform
            </label>
            <select
              id="sandbox-provider"
              value={selectedProvider}
              onChange={(e) =>
                handleProviderChange(e.target.value as InferenceProviderId)
              }
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600"
            >
              <option value="nvidia">NVIDIA NIM Free Tier</option>
              <option value="github">GitHub Models Free Tier</option>
              <option value="colab">Google Colab T4 Tunnel</option>
              <option value="kaggle">Kaggle 2xT4 Tunnel</option>
            </select>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="sandbox-model"
              className="block text-xs font-medium text-slate-700"
            >
              Target Model
            </label>
            <select
              id="sandbox-model"
              value={selectedModel}
              onChange={(e) => setSelectedModel(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600"
            >
              {providerModels.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label} ({m.id})
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Prompt Presets & Textarea */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor="sandbox-prompt"
              className="text-xs font-medium text-slate-700"
            >
              Test Prompt
            </label>
            <div className="flex flex-wrap items-center gap-1.5">
              {PROMPT_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => setPrompt(preset.prompt)}
                  className="px-2.5 py-1 text-xs font-medium border border-slate-200 rounded-md text-slate-600 hover:text-slate-900 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <textarea
            id="sandbox-prompt"
            rows={3}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            className="w-full px-3.5 py-2.5 text-sm bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600 focus:bg-white"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-4">
            <p className="text-xs text-slate-500 font-mono tabular-nums">
              Vercel Hobby Timeout Budget: {fluidCompute ? '60,000 ms (Fluid Compute)' : '10,000 ms (Standard)'}
            </p>
            <button
              type="button"
              onClick={() => setAutoFallback((v) => !v)}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                autoFallback
                  ? 'bg-teal-50 border-teal-300 text-teal-900 hover:bg-teal-100'
                  : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
              }`}
            >
              Auto-Fallback on Error: {autoFallback ? 'On' : 'Off'}
            </button>
          </div>
          <button
            type="button"
            onClick={runTest}
            disabled={running}
            className="inline-flex items-center gap-2 px-5 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
            {running ? 'Dispatching Route...' : 'Run Route Test'}
          </button>
        </div>
      </section>

      {error && (
        <div className="bg-red-50 border border-red-200 rounded-xl p-4 text-sm text-red-800">
          {error}
        </div>
      )}

      {/* Results Panel */}
      {result && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          {result.recoveredByFallback && result.primaryAttemptError && (
            <div className="bg-amber-50 border border-amber-300 rounded-lg px-4 py-3 text-xs text-amber-900">
              <span className="font-semibold">Automatic Fallback Rescued Request:</span>{' '}
              {result.primaryAttemptError} — switched automatically to{' '}
              <span className="font-mono font-semibold">
                {result.providerId}/{result.modelId}
              </span>
              .
            </div>
          )}

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200">
            <div className="flex items-center gap-2">
              {result.mode === 'live_success' ? (
                <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
              ) : result.mode === 'dry_run' ? (
                <Clock className="w-5 h-5 text-amber-600 shrink-0" />
              ) : (
                <AlertTriangle className="w-5 h-5 text-red-600 shrink-0" />
              )}
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  {result.mode === 'live_success'
                    ? result.recoveredByFallback
                      ? 'Fallback Upstream Response Received'
                      : 'Live Upstream Response Received'
                    : result.mode === 'dry_run'
                    ? 'Routing Dry-Run Validated'
                    : 'Upstream Probe Returned Error'}
                </h2>
                <p className="text-xs text-slate-500 font-mono">
                  Target: {result.endpoint} · Model: {result.modelId}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs font-mono tabular-nums text-slate-700">
              <span>
                {result.mode === 'live_success' ? 'TTFT Latency: ' : 'Elapsed: '}
                {result.latencyMs !== null
                  ? `${result.latencyMs} ms`
                  : result.mode === 'dry_run'
                  ? 'Dry-run'
                  : 'Timed out'}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Budget: {(result.timeoutBudgetMs / 1000).toFixed(0)}s
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Status: {result.httpStatus ?? 'Env Missing'}
              </span>
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-xs font-medium text-slate-500">Response Output</p>
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 text-sm text-slate-800 whitespace-pre-wrap leading-relaxed">
              {result.responsePreview}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="space-y-2">
              <p className="text-xs font-medium text-slate-500">
                Dispatched OpenAI-Compatible Payload
              </p>
              <pre className="bg-slate-900 text-slate-100 rounded-lg p-4 text-xs font-mono overflow-x-auto">
                <code>{JSON.stringify(result.requestPayload, null, 2)}</code>
              </pre>
            </div>

            <div className="border border-slate-200 rounded-lg p-4 space-y-3">
              <p className="text-xs font-medium text-slate-500">
                Server Environment & Fallback Chain
              </p>
              <div className="space-y-2 text-xs">
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">Required Server Env:</span>
                  <span className="font-mono text-slate-900">{result.authEnvName}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">Vercel Limit Check:</span>
                  <span className="font-mono text-slate-900">
                    {result.withinVercelLimit ? 'Pass' : 'Exceeds Timeout'}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">Fallback Cascade:</span>
                  <span className="font-mono text-slate-900">
                    {result.fallbackChain.join(' -> ')}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
