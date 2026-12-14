import { useState } from 'react';
import {
  Check,
  CheckCircle2,
  Circle,
  Copy,
  ExternalLink,
  AlertTriangle,
  ArrowRight,
} from 'lucide-react';
import {
  generateOpenClawJson,
  generateVercelJson,
  type GeneratorConfigInput,
} from '../utils/configGenerators';
import type { ModelSpec } from '../data/platforms';

interface SetupGuideProps {
  config: GeneratorConfigInput;
  models: ModelSpec[];
  completedSteps: string[];
  onToggleStep: (stepId: string) => void;
  onNavigateTab: (tab: 'overview' | 'usage' | 'configs' | 'sandbox') => void;
}

interface StepDef {
  id: string;
  number: string;
  title: string;
  platform: string;
  duration: string;
  summary: string;
  instructions: string[];
  codeTitle?: string;
  codeSnippet?: string;
  actionLabel?: string;
  actionTab?: 'overview' | 'usage' | 'configs' | 'sandbox';
  externalUrl?: { label: string; href: string };
}

export function SetupGuide({
  config,
  models,
  completedSteps,
  onToggleStep,
  onNavigateTab,
}: SetupGuideProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const steps: StepDef[] = [
    {
      id: 'step-1-nvidia',
      number: '01',
      title: 'Create NVIDIA NIM Free-Tier API Key',
      platform: 'NVIDIA NIM · 40 RPM Free Credits',
      duration: '2 min',
      summary:
        'NVIDIA NIM gives you 1,000–5,000 free API credits with no GPU boot time. Always use current active models like nvidia/nemotron-3.5-super-vl-120b-a12b or mistralai/mistral-large-4-1t-a52b (older Llama-3.3 models were retired).',
      instructions: [
        'Open build.nvidia.com and sign in with a free developer account.',
        'Select any active model (for example, Nemotron 3.5 Super 120B) and click "Get API Key".',
        'Copy the nvapi-... key and save it for Step 3 (Vercel Environment Variables).',
      ],
      externalUrl: {
        label: 'Open NVIDIA NIM Portal',
        href: 'https://build.nvidia.com',
      },
      actionLabel: 'Test NVIDIA in Route Sandbox',
      actionTab: 'sandbox',
    },
    {
      id: 'step-2-github',
      number: '02',
      title: 'Set Up GitHub Models & Watchdog Token',
      platform: 'GitHub Free Plan · 150 RPD Models + 2,000 Actions mins/mo',
      duration: '3 min',
      summary:
        'GitHub Models acts as your automatic fallback when NVIDIA hits rate limits, and GitHub Actions runs a free 30-minute health watchdog.',
      instructions: [
        'Go to GitHub Settings -> Developer settings -> Personal access tokens -> Fine-grained tokens.',
        'Create a token with Account permission: "Models: Read-only" (for GPT-4o-mini / Phi-4 fallback) and Repository permission: "Actions: Read & write" (optional for cron).',
        'Copy the github_pat_... token to add into Vercel Environment Variables.',
        'Commit .github/workflows/openclaw-watchdog.yml from the Config & Deploy tab into your repository.',
      ],
      externalUrl: {
        label: 'Create GitHub Token',
        href: 'https://github.com/settings/tokens?type=beta',
      },
      actionLabel: 'Open Config & Deploy',
      actionTab: 'configs',
    },
    {
      id: 'step-2b-openrouter',
      number: '2B',
      title: 'Get Free OpenRouter API Key for Zero-Cost Models',
      platform: 'OpenRouter · Free Tier Models (:free)',
      duration: '1 min',
      summary:
        'OpenRouter provides free access to top open models including DeepSeek R1, Llama 3.3 70B, and Gemini 2.5 Flash with no billing required.',
      instructions: [
        'Visit openrouter.ai/keys and sign in with Google or GitHub.',
        'Click "Create Key" with no credit card or payment method required.',
        'Copy your sk-or-v1-... key to add to Vercel Environment Variables as OPENROUTER_API_KEY.',
        'Browse and switch to OpenRouter models instantly via the OpenRouter Free Models modal in the top header or Model Switcher tab.',
      ],
      externalUrl: {
        label: 'Get OpenRouter Free Key',
        href: 'https://openrouter.ai/keys',
      },
      actionLabel: 'Test in Route Sandbox',
      actionTab: 'sandbox',
    },
    {
      id: 'step-3-vercel',
      number: '03',
      title: 'Deploy OpenClaw to Vercel Free Tier (Hobby)',
      platform: 'Vercel Hobby · 100 GB Bandwidth · 60s Fluid Compute',
      duration: '4 min',
      summary:
        'Standard Vercel Hobby functions time out after 10 seconds, which kills LLM calls. Enabling Fluid Compute raises the free limit to 60 seconds, and streaming keeps OpenClaw responsive.',
      instructions: [
        'Push your OpenClaw repository to GitHub with the generated vercel.json and openclaw.json at the root.',
        'Import the repo in Vercel Dashboard -> Add New Project (Hobby plan).',
        'Open Project Settings -> Functions -> Toggle "Fluid Compute" ON (raises timeout cap from 10s to 60s).',
        'Open Project Settings -> Environment Variables and add: NVIDIA_API_KEY, GITHUB_TOKEN, OPENROUTER_API_KEY, OPENCLAW_GATEWAY_SECRET, and optional COLAB_TUNNEL_URL / KAGGLE_TUNNEL_URL.',
        'Trigger a fresh Redeploy in Vercel so the new environment variables take effect.',
      ],
      codeTitle: 'vercel.json (paste at repo root)',
      codeSnippet: generateVercelJson(config),
      externalUrl: {
        label: 'Open Vercel Dashboard',
        href: 'https://vercel.com/dashboard',
      },
    },
    {
      id: 'step-4-colab',
      number: '04',
      title: 'Connect Google Colab Free T4 GPU (ngrok or Cloudflare)',
      platform: 'Google Colab · 15 GB T4 VRAM · ~2–4 hrs/day',
      duration: '3 min',
      summary:
        'Already running Ollama + ngrok on port 11434 in Colab? Paste your ngrok-free.app URL directly into Usage & Probes (we automatically append /v1 and send ngrok-skip-browser-warning) or run the snippet below to auto-register on notebook boot.',
      instructions: [
        'In Colab, run ONLY ONE ngrok tunnel for port 11434 with --host-header="localhost:11434" (free ngrok accounts allow 1 active tunnel; running a 2nd UI tunnel on port 8008 disconnects Ollama).',
        'Copy the Ollama Tunnel URL from ngrok.log (https://....ngrok-free.app — do NOT use the 8008 UI tunnel URL or google.colab.kernel.proxyPort URL).',
        'Paste that URL into Usage & Probes -> Google Colab Accounts and click Save & Probe Tunnels, or run the auto-register cell below.',
      ],
      codeTitle: 'Colab Cell: Auto-Register Your ngrok.log URL with Vercel (Multi-Account)',
      codeSnippet: `import json, re, urllib.request

VERCEL_URL = "https://openclaw-kappa-ashen.vercel.app"  # your Vercel URL
ACCOUNT_LABEL = "Colab Account 1"  # change to "Colab Account 2" on 2nd Google account
GATEWAY_SECRET = ""  # optional: match OPENCLAW_GATEWAY_SECRET if set

log_text = open("ngrok.log").read()
match = re.search(r"url=(https://[^\\s]+\\.ngrok[^\\s]*)", log_text)
if match:
    ngrok_url = match.group(1).strip()
    req = urllib.request.Request(
        f"{VERCEL_URL.rstrip('/')}/api/tunnel/register",
        data=json.dumps({
            "provider": "colab",
            "accountLabel": ACCOUNT_LABEL,
            "tunnelUrl": ngrok_url,
            "activate": False,
        }).encode(),
        headers={
            "Content-Type": "application/json",
            **({"Authorization": f"Bearer {GATEWAY_SECRET}"} if GATEWAY_SECRET else {}),
        },
        method="POST",
    )
    print(urllib.request.urlopen(req, timeout=10).read().decode())`,
      actionLabel: 'Save & Probe Tunnel URL',
      actionTab: 'usage',
    },
    {
      id: 'step-5-kaggle',
      number: '05',
      title: 'Connect Kaggle Free 2x T4 GPU Pool (30 hrs/week)',
      platform: 'Kaggle Notebooks · 32 GB Total VRAM · 30 hrs/wk',
      duration: '4 min',
      summary:
        'Kaggle gives 30 hours/week of dual T4 (32 GB VRAM) — enough to host 32B Q4 coding models. Cache weights in a private Kaggle Dataset so restarts take under 45 seconds.',
      instructions: [
        'Verify your Kaggle phone number so Notebook Internet access can be enabled.',
        'Create a New Notebook -> Notebook Settings -> Accelerator: "GPU T4 x2" and Internet: "On".',
        'Set CLAWMESH_PROVIDER="kaggle" and OPENCLAW_LOCAL_MODEL="qwen2.5-coder:32b-instruct-q4_K_M", then run the tunnel script.',
        'ClawMesh automatically discovers every model pulled in your Kaggle session via /v1/models.',
      ],
      actionLabel: 'Track 30h Weekly Quota',
      actionTab: 'usage',
    },
    {
      id: 'step-6-switch',
      number: '06',
      title: 'Enable Auto-Sync & Let OpenClaw Self-Heal',
      platform: 'Zero-Touch Maintenance · Automatic Catalog Updates',
      duration: '2 min',
      summary:
        'Once set up, ClawMesh automatically polls NVIDIA NIM, GitHub Models, Colab, and Kaggle for added or removed models and auto-heals your primary route if a model is retired.',
      instructions: [
        'Keep Auto-Heal: On and Auto-Sync: Every 15m enabled in the Model Switcher tab.',
        'Commit .github/workflows/openclaw-watchdog.yml so GitHub Actions calls POST /api/models/sync?autoHeal=true every 30 minutes even when the dashboard is closed.',
        'Point OpenClaw directly to https://<your-vercel-app>.vercel.app/api/openclaw/v1 for hands-free failover.',
        'Verify live routing anytime in the Route Sandbox tab.',
      ],
      codeTitle: 'openclaw.json (auto-synced active fallback config)',
      codeSnippet: generateOpenClawJson(config, models),
      actionLabel: 'Open Model Switcher',
      actionTab: 'overview',
    },
  ];

  async function handleCopy(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // Clipboard blocked
    }
  }

  const completedCount = completedSteps.length;

  return (
    <div className="space-y-8">
      {/* Progress Header */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1 max-w-2xl">
            <h1 className="text-xl font-semibold text-slate-900">
              Step-by-Step Setup Guide
            </h1>
            <p className="text-sm text-slate-600">
              Follow these six steps in order to deploy OpenClaw on Vercel Free Tier and connect NVIDIA NIM, GitHub Models, Google Colab, and Kaggle.
            </p>
          </div>

          <div className="shrink-0 text-right">
            <p className="text-xs font-medium text-slate-500">Setup Progress</p>
            <p className="text-xl font-semibold font-mono tabular-nums text-slate-900">
              {completedCount} / {steps.length} Steps
            </p>
          </div>
        </div>

        <div className="mt-4 h-2 w-full bg-slate-100 rounded-full overflow-hidden">
          <div
            className="h-full bg-teal-600 transition-all duration-200"
            style={{ width: `${Math.round((completedCount / steps.length) * 100)}%` }}
          />
        </div>
      </section>

      {/* Step Cards */}
      <div className="space-y-5">
        {steps.map((step) => {
          const isDone = completedSteps.includes(step.id);
          return (
            <section
              key={step.id}
              className={`bg-white border rounded-xl p-6 transition-colors ${
                isDone ? 'border-teal-300 bg-teal-50/15' : 'border-slate-200'
              }`}
            >
              <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4 pb-4 border-b border-slate-200">
                <div className="flex items-start gap-3.5">
                  <button
                    type="button"
                    onClick={() => onToggleStep(step.id)}
                    className="mt-0.5 text-slate-500 hover:text-teal-700 cursor-pointer shrink-0"
                    aria-label={isDone ? `Mark ${step.title} incomplete` : `Mark ${step.title} complete`}
                  >
                    {isDone ? (
                      <CheckCircle2 className="w-5 h-5 text-teal-600" />
                    ) : (
                      <Circle className="w-5 h-5" />
                    )}
                  </button>
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 font-mono">
                      <span className="font-semibold text-teal-700">Step {step.number}</span>
                      <span aria-hidden="true">·</span>
                      <span>{step.platform}</span>
                      <span aria-hidden="true">·</span>
                      <span>~{step.duration}</span>
                    </div>
                    <h2 className="text-base font-semibold text-slate-900">
                      {step.title}
                    </h2>
                    <p className="text-sm text-slate-600 leading-relaxed max-w-3xl">
                      {step.summary}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0 pl-8 lg:pl-0">
                  {step.externalUrl && (
                    <a
                      href={step.externalUrl.href}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                    >
                      {step.externalUrl.label}
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                  {step.actionTab && step.actionLabel && (
                    <button
                      type="button"
                      onClick={() => onNavigateTab(step.actionTab!)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {step.actionLabel}
                      <ArrowRight className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>

              <div className="pt-4 pl-0 sm:pl-8 space-y-4">
                <ol className="space-y-2 list-decimal list-inside text-sm text-slate-700">
                  {step.instructions.map((line) => (
                    <li key={line} className="leading-relaxed">
                      {line}
                    </li>
                  ))}
                </ol>

                {step.codeSnippet && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium font-mono text-slate-600">
                        {step.codeTitle}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleCopy(step.id, step.codeSnippet!)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        {copiedId === step.id ? (
                          <>
                            <Check className="w-3 h-3 text-emerald-600" />
                            Copied
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            Copy Snippet
                          </>
                        )}
                      </button>
                    </div>
                    <pre className="bg-slate-900 text-slate-100 rounded-lg p-4 text-xs font-mono overflow-x-auto max-h-72 leading-relaxed">
                      <code>{step.codeSnippet}</code>
                    </pre>
                  </div>
                )}
              </div>
            </section>
          );
        })}
      </div>

      {/* Troubleshooting Table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-5 border-b border-slate-200 flex items-center gap-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Common Setup Errors & Quick Fixes
            </h2>
            <p className="text-xs text-slate-500">
              If a route test or probe fails, check these five platform behaviors first
            </p>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-2.5 px-5">Error / Symptom</th>
                <th className="py-2.5 px-4">Root Cause</th>
                <th className="py-2.5 px-5">How to Fix</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs text-slate-700">
              <tr>
                <td className="py-3 px-5 font-mono font-medium text-red-700 whitespace-nowrap">
                  HTTP 410 Gone (NVIDIA)
                </td>
                <td className="py-3 px-4">
                  Model ID was retired by NVIDIA NIM (e.g. older Llama-3.3 endpoints).
                </td>
                <td className="py-3 px-5">
                  Switch to <span className="font-mono">nvidia/nemotron-3.5-super-vl-120b-a12b</span> or <span className="font-mono">mistralai/mistral-large-4-1t-a52b</span> in Model Switcher.
                </td>
              </tr>
              <tr>
                <td className="py-3 px-5 font-mono font-medium text-red-700 whitespace-nowrap">
                  HTTP 504 Timeout (Vercel)
                </td>
                <td className="py-3 px-4">
                  Default Hobby serverless timeout is 10s and upstream reasoning took longer.
                </td>
                <td className="py-3 px-5">
                  Enable Fluid Compute (60s cap) in Vercel Settings → Functions and keep <span className="font-mono">stream: true</span>.
                </td>
              </tr>
              <tr>
                <td className="py-3 px-5 font-mono font-medium text-amber-700 whitespace-nowrap">
                  401 / 403 (GitHub Models)
                </td>
                <td className="py-3 px-4">
                  PAT is missing <span className="font-mono">models:read</span> or hit 50/150 daily cap.
                </td>
                <td className="py-3 px-5">
                  Regenerate Fine-Grained PAT with Models read access and redeploy Vercel.
                </td>
              </tr>
              <tr>
                <td className="py-3 px-5 font-mono font-medium text-amber-700 whitespace-nowrap">
                  502 / 530 (Colab / Kaggle)
                </td>
                <td className="py-3 px-4">
                  Notebook slept after 90 min idle or Quick Tunnel URL changed on restart.
                </td>
                <td className="py-3 px-5">
                  Re-run the tunnel cell, paste the new <span className="font-mono">trycloudflare.com/v1</span> URL in Usage & Probes, and re-probe.
                </td>
              </tr>
              <tr>
                <td className="py-3 px-5 font-mono font-medium text-slate-700 whitespace-nowrap">
                  Env key still "missing"
                </td>
                <td className="py-3 px-4">
                  Vercel only injects newly added Environment Variables into new deployments.
                </td>
                <td className="py-3 px-5">
                  Click Deployments → Redeploy in Vercel after saving secrets.
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
