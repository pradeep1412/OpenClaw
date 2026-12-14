import { useState } from 'react';
import { ArrowRight, CheckCircle2, AlertTriangle, Server } from 'lucide-react';
import {
  PLATFORMS,
  TOPOLOGY_BLUEPRINTS,
  type PlatformId,
} from '../data/platforms';

interface TopologyViewProps {
  onOpenConfigs: () => void;
}

export function TopologyView({ onOpenConfigs }: TopologyViewProps) {
  const [selectedBlueprintId, setSelectedBlueprintId] = useState<
    'cascade' | 'hybrid-tunnel' | 'async-actions'
  >('cascade');
  const [selectedPlatformId, setSelectedPlatformId] = useState<PlatformId>('vercel');

  const blueprint =
    TOPOLOGY_BLUEPRINTS.find((b) => b.id === selectedBlueprintId) ||
    TOPOLOGY_BLUEPRINTS[0];

  const selectedPlatform =
    PLATFORMS.find((p) => p.id === selectedPlatformId) || PLATFORMS[0];

  return (
    <div className="space-y-8">
      {/* Header & Layout Mode Switch */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 pb-5 border-b border-slate-200">
          <div className="space-y-1 max-w-2xl">
            <h1 className="text-xl font-semibold text-slate-900">
              Multi-Platform Connection Topologies
            </h1>
            <p className="text-sm text-slate-600">
              Three verified architectures to host OpenClaw on Vercel Free Tier and connect NVIDIA NIM, GitHub, Google Colab, and Kaggle without hitting serverless timeouts.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg shrink-0">
            {TOPOLOGY_BLUEPRINTS.map((bp, idx) => (
              <button
                key={bp.id}
                type="button"
                onClick={() => setSelectedBlueprintId(bp.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  selectedBlueprintId === bp.id
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Layout {idx === 0 ? 'A · Cascade' : idx === 1 ? 'B · Hybrid Tunnel' : 'C · Async Actions'}
              </button>
            ))}
          </div>
        </div>

        {/* Selected Blueprint Summary */}
        <div className="pt-5 space-y-6">
          <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-4">
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-slate-900">
                {blueprint.title}
              </h2>
              <p className="text-sm text-slate-600">{blueprint.subtitle}</p>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 pt-1">
                <span>Best for: {blueprint.bestFor}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono">Timeout risk: {blueprint.vercelTimeoutRisk}</span>
              </div>
            </div>
            <button
              type="button"
              onClick={onOpenConfigs}
              className="px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Generate Config Files
            </button>
          </div>

          {/* Interactive Flow Diagram */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500 mb-4">
              Click any platform node below to inspect its endpoint, env vars, and Vercel wiring rule
            </p>
            <div className="flex flex-col lg:flex-row items-stretch gap-3">
              {blueprint.flowSteps.map((step, index) => {
                const isSelected = selectedPlatformId === step.platformId;
                return (
                  <div key={`${step.platformId}-${index}`} className="flex-1 flex flex-col lg:flex-row items-stretch gap-3">
                    <button
                      type="button"
                      onClick={() => setSelectedPlatformId(step.platformId)}
                      className={`flex-1 text-left p-4 rounded-lg border transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-white border-teal-600 ring-1 ring-teal-600'
                          : 'bg-white border-slate-200 hover:border-slate-300'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs font-mono text-slate-500 mb-1.5">
                        <span>0{index + 1} · {step.protocol}</span>
                        <Server className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      </div>
                      <p className="text-sm font-semibold text-slate-900">
                        {step.label}
                      </p>
                      <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                        {step.detail}
                      </p>
                    </button>

                    {index < blueprint.flowSteps.length - 1 && (
                      <div className="flex items-center justify-center py-1 lg:py-0 text-slate-400 shrink-0">
                        <ArrowRight className="w-4 h-4 rotate-90 lg:rotate-0" />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Pros & Caveats Split */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-2">
            <div className="border border-slate-200 rounded-lg p-5">
              <h3 className="text-sm font-semibold text-slate-900 mb-3">
                Strengths of This Layout
              </h3>
              <ul className="space-y-2.5">
                {blueprint.pros.map((item) => (
                  <li key={item} className="flex items-start gap-2.5 text-sm text-slate-700">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 mt-0.5 shrink-0" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="border border-slate-200 rounded-lg p-5">
              <h3 className="text-sm font-semibold text-slate-900 mb-3">
                Free-Tier Caveats to Watch
              </h3>
              <ul className="space-y-2.5">
                {blueprint.caveats.map((item) => (
                  <li key={item} className="flex items-start gap-2.5 text-sm text-slate-700">
                    <AlertTriangle className="w-4 h-4 text-amber-600 mt-0.5 shrink-0" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </section>

      {/* Selected Platform Deep-Dive Inspector */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4 border-b border-slate-200">
          <div>
            <p className="text-xs font-medium text-slate-500">
              Platform Wiring Inspector · {selectedPlatform.tierName}
            </p>
            <h2 className="text-lg font-semibold text-slate-900 mt-0.5">
              {selectedPlatform.name} — {selectedPlatform.role}
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {PLATFORMS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setSelectedPlatformId(p.id)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  selectedPlatformId === p.id
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {p.name.split(' ')[0]}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 pt-5">
          <div>
            <p className="text-xs font-medium text-slate-500">Base Endpoint</p>
            <p className="mt-1.5 text-xs font-mono text-slate-900 bg-slate-50 border border-slate-200 rounded-md px-3 py-2 break-all">
              {selectedPlatform.endpointBase}
            </p>
            <p className="mt-3 text-xs font-medium text-slate-500">Reset Cadence</p>
            <p className="mt-1 text-sm text-slate-800">{selectedPlatform.resetSchedule}</p>
          </div>

          <div>
            <p className="text-xs font-medium text-slate-500">Vercel Integration Strategy</p>
            <p className="mt-1.5 text-sm text-slate-700 leading-relaxed">
              {selectedPlatform.vercelIntegrationNote}
            </p>
          </div>

          <div>
            <p className="text-xs font-medium text-slate-500">
              Required Vercel Environment Variables
            </p>
            <div className="mt-1.5 space-y-1.5">
              {selectedPlatform.envVars.map((envName) => (
                <div
                  key={envName}
                  className="text-xs font-mono text-slate-800 bg-slate-50 border border-slate-200 rounded-md px-3 py-1.5"
                >
                  {envName}
                </div>
              ))}
            </div>
            <p className="mt-2 text-xs text-slate-500">
              Configure secrets in Vercel Project Settings, never in frontend code.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
