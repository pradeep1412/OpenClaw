import { useState, useEffect } from 'react';
import { X, Sparkles, Zap, Check, Copy, ExternalLink, ShieldCheck, Search, CheckCircle2 } from 'lucide-react';
import { type ModelSpec, type InferenceProviderId } from '../data/platforms';

interface OpenRouterModalProps {
  isOpen: boolean;
  onClose: () => void;
  models: ModelSpec[];
  onSelectModel: (providerId: InferenceProviderId, modelId: string) => void;
  currentPrimaryModel?: string;
}

export function OpenRouterModal({
  isOpen,
  onClose,
  models,
  onSelectModel,
  currentPrimaryModel,
}: OpenRouterModalProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    if (isOpen) {
      window.addEventListener('keydown', handleKeyDown);
    }
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const openrouterModels = models.filter(
    (m) =>
      m.providerId === 'openrouter' ||
      m.id.includes(':free') ||
      m.id.toLowerCase().includes('openrouter')
  );

  const catalog: ModelSpec[] =
    openrouterModels.length > 0
      ? openrouterModels
      : [
          {
            id: 'deepseek/deepseek-r1:free',
            label: 'DeepSeek R1 (OpenRouter Free)',
            providerId: 'openrouter',
            contextWindow: '64K',
            speedNote: '~45 tok/s',
            rateCeiling: 'Free tier limits',
            bestFor: 'Free reasoning via OpenRouter',
            streamRequiredOnVercel: true,
            source: 'fallback_seed',
          },
          {
            id: 'meta-llama/llama-3.3-70b-instruct:free',
            label: 'Llama 3.3 70B Instruct (OpenRouter Free)',
            providerId: 'openrouter',
            contextWindow: '128K',
            speedNote: '~55 tok/s',
            rateCeiling: 'Free tier limits',
            bestFor: 'Large open-weights model via OpenRouter',
            streamRequiredOnVercel: true,
            source: 'fallback_seed',
          },
          {
            id: 'google/gemini-2.5-flash:free',
            label: 'Gemini 2.5 Flash (OpenRouter Free)',
            providerId: 'openrouter',
            contextWindow: '128K',
            speedNote: '~95 tok/s',
            rateCeiling: 'Free tier limits',
            bestFor: 'Fast multimodal fallback',
            streamRequiredOnVercel: false,
            source: 'fallback_seed',
          },
        ];

  const query = searchQuery.trim().toLowerCase();
  const filteredModels = catalog.filter((m) => {
    if (!query) return true;
    return (
      m.label.toLowerCase().includes(query) ||
      m.id.toLowerCase().includes(query) ||
      m.bestFor.toLowerCase().includes(query)
    );
  });

  function copySnippet(text: string, key: string) {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-fadeIn"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="openrouter-modal-title"
    >
      <div className="relative w-full max-w-3xl bg-slate-900 border border-purple-500/30 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-5 border-b border-slate-800 bg-gradient-to-r from-purple-950/60 via-slate-900 to-indigo-950/60">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 bg-purple-600/20 border border-purple-500/40 rounded-xl text-purple-400 shrink-0">
              <Sparkles className="w-6 h-6" />
            </div>
            <div>
              <h2 id="openrouter-modal-title" className="text-xl font-bold text-white flex items-center gap-2">
                OpenRouter Free Tier Hub
                <span className="text-xs px-2.5 py-0.5 rounded-full bg-purple-500/20 text-purple-300 font-medium border border-purple-500/30">
                  Zero Cost
                </span>
              </h2>
              <p className="text-xs sm:text-sm text-slate-400">
                Access top-tier open models with no credit card or billing required.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-slate-400 hover:text-white hover:bg-slate-800/80 rounded-xl transition-colors cursor-pointer"
            aria-label="Close OpenRouter Modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content body */}
        <div className="p-6 overflow-y-auto space-y-6">
          {/* Info Banner */}
          <div className="p-4 bg-purple-950/20 border border-purple-500/20 rounded-xl flex items-start space-x-3">
            <ShieldCheck className="w-5 h-5 text-purple-400 shrink-0 mt-0.5" />
            <div className="text-xs sm:text-sm text-purple-200/90 space-y-1">
              <p className="font-semibold text-white">How OpenRouter Free Models Work in ClawMesh:</p>
              <p>
                OpenRouter provides generous zero-cost free-tier endpoints tagged with <code className="px-1.5 py-0.5 bg-purple-900/40 text-purple-200 rounded font-mono text-xs">:free</code> (e.g. DeepSeek R1, Llama 3.3 70B, Gemini 2.5 Flash).
              </p>
              <p className="text-xs text-purple-300/80">
                Add <code className="px-1.5 py-0.5 bg-purple-900/40 text-purple-200 rounded font-mono">OPENROUTER_API_KEY</code> to your Vercel Project Environment Variables to enable live model discovery and seamless automatic failover.
              </p>
            </div>
          </div>

          {/* Search bar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative flex-1 max-w-sm">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search free models by ID or keyword..."
                className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-950/80 border border-slate-800 rounded-lg text-slate-200 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-purple-500"
              />
            </div>
            <div className="text-xs text-slate-400 font-mono">
              Showing {filteredModels.length} free model(s)
            </div>
          </div>

          {/* Model Grid */}
          <div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {filteredModels.map((m) => {
                const isSelected = currentPrimaryModel === m.id;
                return (
                  <div
                    key={m.id}
                    className={`p-4 bg-slate-950/60 border rounded-xl transition-all flex flex-col justify-between group ${
                      isSelected
                        ? 'border-purple-500/80 ring-1 ring-purple-500/50 bg-purple-950/10'
                        : 'border-slate-800 hover:border-purple-500/40'
                    }`}
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2 mb-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <h4 className="font-semibold text-white text-sm group-hover:text-purple-300 transition-colors truncate">
                            {m.label}
                          </h4>
                          {isSelected && (
                            <span className="shrink-0 flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                              <CheckCircle2 className="w-3 h-3" />
                              Active
                            </span>
                          )}
                        </div>
                        <span className="text-[10px] px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono shrink-0">
                          {m.contextWindow}
                        </span>
                      </div>
                      <p className="text-xs text-slate-400 mb-3 line-clamp-2">
                        {m.bestFor}
                      </p>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mb-3">
                        <span className="px-2 py-0.5 bg-slate-800/80 rounded text-slate-300 font-mono text-[11px]">
                          {m.speedNote}
                        </span>
                        <span className="px-2 py-0.5 bg-slate-800/80 rounded text-purple-300 font-mono text-[11px]">
                          {m.rateCeiling}
                        </span>
                      </div>
                    </div>

                    <div className="pt-3 border-t border-slate-800/80 flex items-center justify-between gap-2">
                      <span className="text-[11px] font-mono text-slate-500 truncate max-w-[170px]" title={m.id}>
                        {m.id}
                      </span>
                      {isSelected ? (
                        <span className="px-3 py-1.5 bg-purple-950/80 text-purple-300 border border-purple-500/40 text-xs font-medium rounded-lg inline-flex items-center gap-1.5">
                          <Check className="w-3.5 h-3.5" />
                          Primary Target
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            onSelectModel('openrouter', m.id);
                            onClose();
                          }}
                          className="px-3 py-1.5 bg-purple-600 hover:bg-purple-500 text-white text-xs font-medium rounded-lg transition-colors flex items-center gap-1.5 shadow-lg shadow-purple-600/20 cursor-pointer shrink-0"
                        >
                          <Zap className="w-3.5 h-3.5" />
                          Make Primary
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Integration Snippet */}
          <div className="p-4 bg-slate-950/60 border border-slate-800 rounded-xl space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-2">
                OpenAI SDK / cURL Compatible Snippet
              </span>
              <button
                type="button"
                onClick={() =>
                  copySnippet(
                    'curl https://openrouter.ai/api/v1/chat/completions \\\n  -H "Authorization: Bearer $OPENROUTER_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d \'{"model": "deepseek/deepseek-r1:free", "messages": [{"role": "user", "content": "Hello!"}]}\'',
                    'curl'
                  )
                }
                className="text-xs text-purple-400 hover:text-purple-300 flex items-center gap-1 transition-colors cursor-pointer"
              >
                {copiedKey === 'curl' ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                    <span className="text-emerald-400">Copied!</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy cURL</span>
                  </>
                )}
              </button>
            </div>
            <pre className="p-3 bg-slate-900 border border-slate-800 rounded-lg text-xs font-mono text-purple-200 overflow-x-auto">
{`BASE_URL: https://openrouter.ai/api/v1
MODEL: deepseek/deepseek-r1:free (or meta-llama/llama-3.3-70b-instruct:free)
AUTH: Bearer your_openrouter_api_key`}
            </pre>
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-4 bg-slate-950/80 border-t border-slate-800 flex items-center justify-between">
          <a
            href="https://openrouter.ai/keys"
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs text-purple-400 hover:text-purple-300 flex items-center gap-1.5 transition-colors font-medium cursor-pointer"
          >
            Get Free OpenRouter API Key
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs sm:text-sm font-medium rounded-xl transition-colors cursor-pointer"
          >
            Close Hub
          </button>
        </div>
      </div>
    </div>
  );
}
