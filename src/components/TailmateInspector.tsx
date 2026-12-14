import { useState, useEffect } from 'react';
import {
  Activity,
  ArrowRight,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  RefreshCw,
  Trash2,
  Download,
  Search,
  Zap,
  Clock,
  Send,
  SlidersHorizontal,
  Copy,
  Check,
  Radio,
  FileCode,
  Terminal,
} from 'lucide-react';
import type { TailmateLogEntry } from '../../api/index';
import type { ModelSpec, InferenceProviderId } from '../data/platforms';

interface TailmateInspectorProps {
  models: ModelSpec[];
  primaryProvider: InferenceProviderId;
  primaryModel: string;
  onNavigateTab: (tab: 'overview' | 'sandbox' | 'configs') => void;
}

export function TailmateInspector({
  models,
  primaryProvider,
  primaryModel,
  onNavigateTab,
}: TailmateInspectorProps) {
  const [logs, setLogs] = useState<TailmateLogEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [selectedLogId, setSelectedLogId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | '2xx' | 'error' | 'fallback'>('all');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Replay modal state
  const [replayModalOpen, setReplayModalOpen] = useState(false);
  const [replayPrompt, setReplayPrompt] = useState('');
  const [replayProvider, setReplayProvider] = useState<InferenceProviderId>(primaryProvider);
  const [replayModel, setReplayModel] = useState<string>(primaryModel);
  const [replaying, setReplaying] = useState(false);
  const [replayResult, setReplayResult] = useState<any | null>(null);

  async function fetchLogs() {
    try {
      setLoading(true);
      const res = await fetch('/api/tailmate/logs');
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.logs)) {
          setLogs(data.logs);
          if (!selectedLogId && data.logs.length > 0) {
            setSelectedLogId(data.logs[0].id);
          }
        }
      }
    } catch {
      // Ignore network errors in polling
    } finally {
      setLoading(false);
    }
  }

  async function handleClearLogs() {
    try {
      const res = await fetch('/api/tailmate/logs', { method: 'DELETE' });
      if (res.ok) {
        setLogs([]);
        setSelectedLogId(null);
      }
    } catch {
      // Ignore
    }
  }

  function handleExportLogs() {
    const blob = new Blob([JSON.stringify(logs, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `openclaw-tailmate-logs-${new Date().toISOString().slice(0, 19)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function copyText(text: string, id: string) {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  }

  function openReplay(log: TailmateLogEntry) {
    let extractedPrompt = '';
    if (typeof log.requestPayload === 'object' && log.requestPayload !== null) {
      const p = log.requestPayload as { messages?: Array<{ content: string }>; prompt?: string };
      if (Array.isArray(p.messages) && p.messages.length > 0) {
        extractedPrompt = p.messages[p.messages.length - 1].content || '';
      } else if (p.prompt) {
        extractedPrompt = p.prompt;
      }
    }
    setReplayPrompt(extractedPrompt || 'Test request via TailMate');
    setReplayProvider((log.providerId as InferenceProviderId) || primaryProvider);
    setReplayModel(log.modelId || primaryModel);
    setReplayResult(null);
    setReplayModalOpen(true);
  }

  async function executeReplay() {
    setReplaying(true);
    setReplayResult(null);
    try {
      const res = await fetch('/api/openclaw/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: replayPrompt,
          providerId: replayProvider,
          modelId: replayModel,
          autoFallback: true,
        }),
      });
      const data = await res.json();
      setReplayResult(data);
      void fetchLogs();
    } catch (err) {
      setReplayResult({
        mode: 'client_error',
        responsePreview: err instanceof Error ? err.message : 'Failed to replay request',
      });
    } finally {
      setReplaying(false);
    }
  }

  useEffect(() => {
    void fetchLogs();
  }, []);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = setInterval(() => {
      void fetchLogs();
    }, 3500);
    return () => clearInterval(timer);
  }, [autoRefresh]);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredLogs = logs.filter((log) => {
    if (statusFilter === '2xx' && (log.status < 200 || log.status >= 300)) return false;
    if (statusFilter === 'error' && log.status >= 200 && log.status < 300) return false;
    if (statusFilter === 'fallback' && !log.recoveredByFallback) return false;

    if (!normalizedQuery) return true;
    const bodyStr = JSON.stringify(log.requestPayload || '').toLowerCase();
    const respStr = (log.responsePreview || '').toLowerCase();
    return (
      log.modelId.toLowerCase().includes(normalizedQuery) ||
      log.providerId.toLowerCase().includes(normalizedQuery) ||
      log.path.toLowerCase().includes(normalizedQuery) ||
      bodyStr.includes(normalizedQuery) ||
      respStr.includes(normalizedQuery) ||
      String(log.status).includes(normalizedQuery)
    );
  });

  const selectedLog = logs.find((l) => l.id === selectedLogId) || filteredLogs[0] || null;

  return (
    <div className="space-y-6">
      {/* Top Banner & Control Strip */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 shadow-sm">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-5 border-b border-slate-200">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <span className="p-1.5 bg-slate-900 text-white rounded-lg">
                <Terminal className="w-4 h-4" />
              </span>
              <h1 className="text-xl font-bold tracking-tight text-slate-900">
                TailMate — Live Traffic Inspector & Log Streamer
              </h1>
              <span className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                <span className={`w-2 h-2 rounded-full ${autoRefresh ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'}`} />
                {autoRefresh ? 'Live Tailing' : 'Paused'}
              </span>
            </div>
            <p className="text-xs sm:text-sm text-slate-500">
              Capture, inspect, and replay requests & upstream responses through the OpenClaw gateway in real-time.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setAutoRefresh(!autoRefresh)}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer flex items-center gap-1.5 ${
                autoRefresh
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-800 hover:bg-emerald-100'
                  : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Radio className="w-3.5 h-3.5" />
              {autoRefresh ? 'Pause Stream' : 'Resume Stream'}
            </button>

            <button
              type="button"
              onClick={() => void fetchLogs()}
              disabled={loading}
              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>

            <button
              type="button"
              onClick={handleExportLogs}
              disabled={logs.length === 0}
              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50 transition-colors cursor-pointer flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              Export JSON
            </button>

            <button
              type="button"
              onClick={handleClearLogs}
              disabled={logs.length === 0}
              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-red-200 bg-red-50 text-red-700 hover:bg-red-100 disabled:opacity-50 transition-colors cursor-pointer flex items-center gap-1.5"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear
            </button>
          </div>
        </div>

        {/* Filters & Search Bar */}
        <div className="pt-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-md">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search captured payloads, models, prompt keywords, errors..."
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600 focus:bg-white"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => setStatusFilter('all')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                statusFilter === 'all' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              All ({logs.length})
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter('2xx')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer flex items-center gap-1 ${
                statusFilter === '2xx' ? 'bg-white text-emerald-800 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <CheckCircle2 className="w-3 h-3 text-emerald-600" />
              2xx Success
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter('error')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer flex items-center gap-1 ${
                statusFilter === 'error' ? 'bg-white text-red-800 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <XCircle className="w-3 h-3 text-red-600" />
              Errors & Timeouts
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter('fallback')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer flex items-center gap-1 ${
                statusFilter === 'fallback' ? 'bg-white text-amber-800 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Zap className="w-3 h-3 text-amber-600" />
              Fallback Rescued ({logs.filter((l) => l.recoveredByFallback).length})
            </button>
          </div>
        </div>
      </section>

      {/* Main Split View: Stream on Left, Detailed Inspector on Right */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Column: Transaction Stream List */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden shadow-sm flex flex-col max-h-[750px]">
          <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs text-slate-500 font-medium">
            <span>Captured Traffic ({filteredLogs.length})</span>
            <span>Click row to inspect</span>
          </div>

          <div className="divide-y divide-slate-100 overflow-y-auto flex-1">
            {filteredLogs.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400 space-y-2">
                <Activity className="w-8 h-8 text-slate-300 mx-auto" />
                <p>No captured requests matching filters.</p>
                <p className="text-[11px] text-slate-500">
                  Send a test in Route Sandbox or query <code>/api/openclaw/v1/chat/completions</code> to stream live calls.
                </p>
              </div>
            ) : (
              filteredLogs.map((log) => {
                const isSelected = selectedLog?.id === log.id;
                const isOk = log.status >= 200 && log.status < 300;
                return (
                  <div
                    key={log.id}
                    onClick={() => setSelectedLogId(log.id)}
                    className={`p-3.5 transition-colors cursor-pointer flex flex-col gap-1.5 ${
                      isSelected
                        ? 'bg-teal-50/70 border-l-4 border-l-teal-600'
                        : 'hover:bg-slate-50/80 border-l-4 border-l-transparent'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`px-1.5 py-0.5 text-[10px] font-mono font-bold rounded ${
                            isOk
                              ? 'bg-emerald-100 text-emerald-800'
                              : log.status >= 500
                              ? 'bg-red-100 text-red-800'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {log.status}
                        </span>
                        <span className="text-xs font-semibold text-slate-800 font-mono">
                          {log.method} {log.path}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 text-[11px] font-mono text-slate-400">
                        <Clock className="w-3 h-3" />
                        <span>{new Date(log.timestamp).toLocaleTimeString()}</span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className="px-2 py-0.5 bg-slate-100 text-slate-700 rounded font-medium">
                        {log.providerId}
                      </span>
                      <span className="font-mono text-slate-600 truncate max-w-[160px]" title={log.modelId}>
                        {log.modelId}
                      </span>
                      <span className="text-slate-400">·</span>
                      <span className="font-mono text-slate-500 font-medium">
                        {log.latencyMs} ms
                      </span>
                      {log.recoveredByFallback && (
                        <span className="ml-auto px-1.5 py-0.2 rounded bg-amber-100 text-amber-800 text-[10px] font-medium flex items-center gap-1">
                          <Zap className="w-2.5 h-2.5" />
                          Fallback
                        </span>
                      )}
                    </div>

                    {log.responsePreview && (
                      <p className="text-xs text-slate-500 truncate mt-0.5 font-sans">
                        {log.responsePreview}
                      </p>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Right Column: Detailed Request & Response Inspector */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden shadow-sm flex flex-col min-h-[500px]">
          {selectedLog ? (
            <div className="flex flex-col flex-1">
              {/* Detail Header */}
              <div className="px-6 py-4 border-b border-slate-200 bg-slate-50 flex items-center justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`px-2 py-0.5 text-xs font-mono font-bold rounded ${
                        selectedLog.status >= 200 && selectedLog.status < 300
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-red-100 text-red-800'
                      }`}
                    >
                      HTTP {selectedLog.status}
                    </span>
                    <span className="text-sm font-semibold text-slate-900 font-mono">
                      {selectedLog.method} {selectedLog.path}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-1">
                    Transaction ID: <code className="font-mono">{selectedLog.id}</code> · {new Date(selectedLog.timestamp).toLocaleString()}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => openReplay(selectedLog)}
                    className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer shadow-sm"
                  >
                    <Send className="w-3.5 h-3.5" />
                    Replay Request
                  </button>
                </div>
              </div>

              {/* Key Metric Tags */}
              <div className="px-6 py-3 bg-white border-b border-slate-100 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div>
                  <span className="text-slate-400 block text-[11px]">Provider Target</span>
                  <span className="font-semibold text-slate-800 capitalize">{selectedLog.providerId}</span>
                </div>
                <div>
                  <span className="text-slate-400 block text-[11px]">Active Model</span>
                  <span className="font-mono font-medium text-slate-800 truncate block" title={selectedLog.modelId}>
                    {selectedLog.modelId}
                  </span>
                </div>
                <div>
                  <span className="text-slate-400 block text-[11px]">Upstream Latency</span>
                  <span className="font-mono font-bold text-slate-800">{selectedLog.latencyMs} ms</span>
                </div>
                <div>
                  <span className="text-slate-400 block text-[11px]">Gateway Node</span>
                  <span className="font-medium text-slate-800">{selectedLog.nodeLabel || 'Primary Edge'}</span>
                </div>
              </div>

              {/* Fallback Notice if triggered */}
              {selectedLog.recoveredByFallback && (
                <div className="mx-6 mt-4 p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-900 flex items-start gap-2">
                  <Zap className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-semibold">Automatic Fallback Rescued Call:</span>{' '}
                    {selectedLog.fallbackReason || 'Primary provider was unavailable or rate-limited; call was successfully rerouted downstream.'}
                  </div>
                </div>
              )}

              {/* Request Payload Section */}
              <div className="p-6 space-y-4 flex-1">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                      <FileCode className="w-3.5 h-3.5" />
                      Inbound Request Payload
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        copyText(
                          typeof selectedLog.requestPayload === 'object'
                            ? JSON.stringify(selectedLog.requestPayload, null, 2)
                            : String(selectedLog.requestPayload || ''),
                          'req'
                        )
                      }
                      className="text-xs text-slate-500 hover:text-slate-800 flex items-center gap-1 cursor-pointer"
                    >
                      {copiedId === 'req' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedId === 'req' ? 'Copied' : 'Copy Payload'}</span>
                    </button>
                  </div>
                  <pre className="p-3.5 bg-slate-900 border border-slate-800 rounded-xl text-xs font-mono text-emerald-400 overflow-x-auto max-h-52">
                    {typeof selectedLog.requestPayload === 'object'
                      ? JSON.stringify(selectedLog.requestPayload, null, 2)
                      : String(selectedLog.requestPayload || 'No request body')}
                  </pre>
                </div>

                {/* Upstream Response Section */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                      <Terminal className="w-3.5 h-3.5" />
                      Upstream Response Output
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        copyText(
                          selectedLog.responsePayload
                            ? JSON.stringify(selectedLog.responsePayload, null, 2)
                            : selectedLog.responsePreview || '',
                          'res'
                        )
                      }
                      className="text-xs text-slate-500 hover:text-slate-800 flex items-center gap-1 cursor-pointer"
                    >
                      {copiedId === 'res' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedId === 'res' ? 'Copied' : 'Copy Output'}</span>
                    </button>
                  </div>

                  <div className="p-4 bg-slate-950 border border-slate-800 rounded-xl text-xs font-mono text-slate-200 overflow-x-auto max-h-60 leading-relaxed whitespace-pre-wrap">
                    {selectedLog.responsePreview ||
                      (selectedLog.responsePayload ? JSON.stringify(selectedLog.responsePayload, null, 2) : 'No response text')}
                  </div>
                </div>

                {/* Target endpoint info */}
                {selectedLog.endpoint && (
                  <div className="pt-2 text-xs text-slate-400 font-mono truncate" title={selectedLog.endpoint}>
                    Target URL: {selectedLog.endpoint}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="p-12 text-center text-xs text-slate-400 space-y-2 my-auto">
              <Activity className="w-10 h-10 text-slate-300 mx-auto" />
              <p className="text-sm font-semibold text-slate-700">No Request Selected</p>
              <p>Select any captured transaction on the left to inspect full payload, latency, headers, and upstream output.</p>
            </div>
          )}
        </div>
      </div>

      {/* Replay Modal */}
      {replayModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-sm animate-fadeIn">
          <div className="bg-white border border-slate-200 rounded-2xl shadow-2xl max-w-xl w-full p-6 space-y-5">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <Send className="w-4 h-4 text-teal-600" />
                <h3 className="font-bold text-slate-900 text-base">Replay Request Through Gateway</h3>
              </div>
              <button
                type="button"
                onClick={() => setReplayModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 text-lg font-bold cursor-pointer"
              >
                ×
              </button>
            </div>

            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Target Provider</label>
                  <select
                    value={replayProvider}
                    onChange={(e) => {
                      const nextP = e.target.value as InferenceProviderId;
                      setReplayProvider(nextP);
                      const def = models.find((m) => m.providerId === nextP);
                      if (def) setReplayModel(def.id);
                    }}
                    className="w-full px-3 py-1.5 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600"
                  >
                    <option value="nvidia">NVIDIA NIM</option>
                    <option value="github">GitHub Models</option>
                    <option value="openrouter">OpenRouter Free</option>
                    <option value="colab">Google Colab</option>
                    <option value="kaggle">Kaggle 2xT4</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Target Model</label>
                  <select
                    value={replayModel}
                    onChange={(e) => setReplayModel(e.target.value)}
                    className="w-full px-3 py-1.5 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600"
                  >
                    {models
                      .filter((m) => m.providerId === replayProvider)
                      .map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Prompt / User Content</label>
                <textarea
                  rows={4}
                  value={replayPrompt}
                  onChange={(e) => setReplayPrompt(e.target.value)}
                  className="w-full p-3 text-xs bg-slate-50 border border-slate-300 rounded-lg font-mono focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
              </div>

              {replayResult && (
                <div className="p-3 bg-slate-900 border border-slate-800 rounded-lg text-xs font-mono space-y-2">
                  <div className="flex items-center justify-between text-slate-400">
                    <span>
                      Status: <strong className="text-white">{replayResult.httpStatus || 200}</strong> · Latency:{' '}
                      <strong className="text-teal-400">{replayResult.latencyMs || 0} ms</strong>
                    </span>
                    {replayResult.recoveredByFallback && (
                      <span className="text-amber-400">Fallback Rescued</span>
                    )}
                  </div>
                  <div className="text-slate-200 whitespace-pre-wrap max-h-40 overflow-y-auto">
                    {replayResult.responsePreview || JSON.stringify(replayResult, null, 2)}
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setReplayModalOpen(false)}
                className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-800 rounded-lg cursor-pointer"
              >
                Close
              </button>
              <button
                type="button"
                onClick={executeReplay}
                disabled={replaying || !replayPrompt.trim()}
                className="px-4 py-2 text-xs font-medium rounded-lg bg-teal-600 hover:bg-teal-500 text-white disabled:opacity-60 transition-colors flex items-center gap-1.5 cursor-pointer shadow-sm"
              >
                <Send className={`w-3.5 h-3.5 ${replaying ? 'animate-spin' : ''}`} />
                {replaying ? 'Replaying...' : 'Dispatch Replay'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
