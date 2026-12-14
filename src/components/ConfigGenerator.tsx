import { useState } from 'react';
import { Check, Copy, Download, FileCode2 } from 'lucide-react';
import {
  generateEnvFile,
  generateGitHubWatchdogYaml,
  generateOpenClawJson,
  generateTunnelScript,
  generateVercelJson,
  type GeneratorConfigInput,
} from '../utils/configGenerators';

import type { ModelSpec } from '../data/platforms';

type ConfigTabId = 'openclaw' | 'vercel' | 'tunnel' | 'github' | 'env';

interface ConfigGeneratorProps {
  config: GeneratorConfigInput;
  models: ModelSpec[];
}

export function ConfigGenerator({ config, models }: ConfigGeneratorProps) {
  const [activeFile, setActiveFile] = useState<ConfigTabId>('openclaw');
  const [copied, setCopied] = useState(false);

  const files: Record<
    ConfigTabId,
    { filename: string; subtitle: string; content: string }
  > = {
    openclaw: {
      filename: 'openclaw.json',
      subtitle: 'Multi-provider OpenClaw model registry (synced with live catalogs)',
      content: generateOpenClawJson(config, models),
    },
    vercel: {
      filename: 'vercel.json',
      subtitle: 'Vercel Free Tier (Hobby) Fluid Compute & SSE streaming settings',
      content: generateVercelJson(config),
    },
    tunnel: {
      filename: 'colab_kaggle_tunnel.py',
      subtitle: 'Run in Google Colab T4 or Kaggle 2xT4 to expose Ollama via Cloudflare',
      content: generateTunnelScript(),
    },
    github: {
      filename: '.github/workflows/openclaw-watchdog.yml',
      subtitle: 'GitHub Actions cron job (every 30m) for tunnel health & auto-failover',
      content: generateGitHubWatchdogYaml(),
    },
    env: {
      filename: '.env.example',
      subtitle: 'Add these secrets in Vercel Dashboard -> Project -> Environment Variables',
      content: generateEnvFile(),
    },
  };

  const current = files[activeFile];

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(current.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API unavailable in restricted context
    }
  }

  function handleDownload(filename: string, content: string) {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename.split('/').pop() || filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function handleDownloadBundle() {
    const bundle = {
      generatedAt: new Date().toISOString(),
      activePrimary: `${config.primaryProvider}/${config.primaryModel}`,
      files: Object.values(files).map((f) => ({
        path: f.filename,
        content: f.content,
      })),
    };
    handleDownload(
      'openclaw-vercel-bundle.json',
      JSON.stringify(bundle, null, 2)
    );
  }

  return (
    <div className="space-y-8">
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-6 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold text-slate-900">
              Configuration & Deployment Bundle
            </h1>
            <p className="text-sm text-slate-600 mt-0.5">
              Generated dynamically from your active primary model ({config.primaryProvider}/{config.primaryModel}) and Vercel Fluid Compute setting.
            </p>
          </div>

          <button
            type="button"
            onClick={handleDownloadBundle}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export Full Bundle (.json)
          </button>
        </div>

        {/* File Tabs */}
        <div className="px-6 pt-4 pb-3 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center gap-1.5">
          {(Object.keys(files) as ConfigTabId[]).map((tabId) => (
            <button
              key={tabId}
              type="button"
              onClick={() => setActiveFile(tabId)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeFile === tabId
                  ? 'bg-slate-900 text-white'
                  : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
              }`}
            >
              <FileCode2 className="w-3.5 h-3.5 shrink-0" />
              {files[tabId].filename}
            </button>
          ))}
        </div>

        {/* File Viewer */}
        <div className="p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <p className="text-sm font-semibold font-mono text-slate-900">
                {current.filename}
              </p>
              <p className="text-xs text-slate-500">{current.subtitle}</p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {copied ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    Copy File
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => handleDownload(current.filename, current.content)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Download
              </button>
            </div>
          </div>

          <pre className="bg-slate-900 text-slate-100 rounded-xl p-5 overflow-x-auto text-xs font-mono leading-relaxed">
            <code>{current.content}</code>
          </pre>
        </div>
      </section>

      {/* Step-by-Step Deployment Guide */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <h2 className="text-base font-semibold text-slate-900 mb-4">
          Vercel Free Tier Installation Sequence for OpenClaw
        </h2>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5">
          <div className="border border-slate-200 rounded-lg p-4 space-y-2">
            <p className="text-xs font-mono text-teal-700 font-semibold">01. Prepare Repo</p>
            <p className="text-sm font-medium text-slate-900">
              Add openclaw.json & vercel.json
            </p>
            <p className="text-xs text-slate-600 leading-relaxed">
              Place both generated files at the root of your OpenClaw GitHub repository so Vercel applies the {config.fluidCompute ? '60s' : '10s'} function cap and SSE no-buffering headers.
            </p>
          </div>

          <div className="border border-slate-200 rounded-lg p-4 space-y-2">
            <p className="text-xs font-mono text-teal-700 font-semibold">02. Configure Secrets</p>
            <p className="text-sm font-medium text-slate-900">
              Set Vercel Environment Vars
            </p>
            <p className="text-xs text-slate-600 leading-relaxed">
              In Vercel Project Settings, paste NVIDIA_API_KEY, GITHUB_TOKEN, and OPENCLAW_GATEWAY_SECRET. Enable Fluid Compute under Settings → Functions.
            </p>
          </div>

          <div className="border border-slate-200 rounded-lg p-4 space-y-2">
            <p className="text-xs font-mono text-teal-700 font-semibold">03. Attach GPU Nodes</p>
            <p className="text-sm font-medium text-slate-900">
              Launch Colab or Kaggle Tunnel
            </p>
            <p className="text-xs text-slate-600 leading-relaxed">
              Run colab_kaggle_tunnel.py inside a T4 or 2xT4 notebook when you need uncapped 14B/32B inference, then save the trycloudflare.com/v1 URL.
            </p>
          </div>

          <div className="border border-slate-200 rounded-lg p-4 space-y-2">
            <p className="text-xs font-mono text-teal-700 font-semibold">04. Enable Watchdog</p>
            <p className="text-sm font-medium text-slate-900">
              Commit GitHub Actions Cron
            </p>
            <p className="text-xs text-slate-600 leading-relaxed">
              Add openclaw-watchdog.yml to .github/workflows/ so GitHub checks NIM and tunnel health every 30 minutes within the 2,000 free monthly minutes.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
