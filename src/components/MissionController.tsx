import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  Check,
  Clock,
  Copy,
  Cpu,
  ExternalLink,
  Link2,
  MessageSquare,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Trash2,
  Unplug,
} from 'lucide-react';
import type { InferenceProviderId, ModelSpec } from '../data/platforms';
import type {
  DiscordChannelOption,
  DiscordFeedEntry,
  MissionAgent,
  MissionStatus,
  ScheduledTask,
} from '../../api/index';

interface MissionControllerProps {
  models: ModelSpec[];
  primaryProvider: InferenceProviderId;
  primaryModel: string;
  onNavigateTab?: (tab: 'discord-cron' | 'tailmate' | 'freellm') => void;
}

interface MissionSummary {
  total: number;
  running: number;
  waitingInput: number;
  paused: number;
  completed: number;
  discordLinked: number;
  totalInteractions?: number;
  discordInteractions?: number;
  agentToAgentCount?: number;
}

interface InteractionRow {
  id: string;
  agentId: string;
  agentName: string;
  channelLabel: string;
  timestamp: string;
  sender: 'agent' | 'user' | 'discord' | 'system';
  fromLabel: string;
  toLabel: string;
  kind: string;
  text: string;
  modelUsed: string;
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

interface AiUsageByAgent {
  agentId: string;
  agentName: string;
  status: MissionStatus;
  model: string;
  requests: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  avgLatencyMs: number;
  failoverCount: number;
  cronsCreated: number;
}

interface AiUsageByModel {
  model: string;
  requests: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  avgLatencyMs: number;
}

interface AiUsagePayload {
  totalRequests: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  avgLatencyMs: number;
  failoverCount: number;
  gatewayTotalRouted: number;
  gatewayFailovers: number;
  byModel: AiUsageByModel[];
  byAgent: AiUsageByAgent[];
}

interface CronsPayload {
  total: number;
  agentCreatedCount: number;
  systemCount: number;
  tasks: ScheduledTask[];
}

interface DiscordBridgePublic {
  hasBotToken: boolean;
  envBotTokenSet: boolean;
  envChannelIdSet: boolean;
  interactionsEndpointReady?: boolean;
  tokenMasked: string;
  connected: boolean;
  botUserId: string;
  botUsername: string;
  botInviteUrl?: string;
  defaultChannelId: string;
  defaultChannelName: string;
  defaultWebhookUrl: string;
  gatewayStatus: 'disconnected' | 'connecting' | 'connected' | 'error';
  gatewayError: string | null;
  messageContentWarning: boolean;
  lastInboundAt: string | null;
  availableChannels: DiscordChannelOption[];
  recentChannelFeed: DiscordFeedEntry[];
}

type ObserverTab = 'interactions' | 'usage' | 'crons' | 'agents';
type InteractionFilter = 'all' | 'discord' | 'agent' | 'system';

const STATUS_META: Record<MissionStatus, { label: string; textClass: string }> = {
  running: { label: 'Running', textClass: 'text-emerald-700' },
  waiting_input: { label: 'Waiting in Discord', textClass: 'text-amber-700' },
  paused: { label: 'Paused', textClass: 'text-slate-600' },
  completed: { label: 'Completed', textClass: 'text-teal-700' },
  idle: { label: 'Idle', textClass: 'text-slate-500' },
  error: { label: 'Attention', textClass: 'text-red-700' },
};

function formatTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function formatNum(value: number | undefined): string {
  return (value ?? 0).toLocaleString();
}

export function MissionController({ onNavigateTab }: MissionControllerProps) {
  const [agents, setAgents] = useState<MissionAgent[]>([]);
  const [summary, setSummary] = useState<MissionSummary>({
    total: 0,
    running: 0,
    waitingInput: 0,
    paused: 0,
    completed: 0,
    discordLinked: 0,
    totalInteractions: 0,
    discordInteractions: 0,
    agentToAgentCount: 0,
  });
  const [aiUsage, setAiUsage] = useState<AiUsagePayload>({
    totalRequests: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    avgLatencyMs: 0,
    failoverCount: 0,
    gatewayTotalRouted: 0,
    gatewayFailovers: 0,
    byModel: [],
    byAgent: [],
  });
  const [interactions, setInteractions] = useState<InteractionRow[]>([]);
  const [crons, setCrons] = useState<CronsPayload>({
    total: 0,
    agentCreatedCount: 0,
    systemCount: 0,
    tasks: [],
  });
  const [serverRunnerActive, setServerRunnerActive] = useState(true);
  const [discordBridge, setDiscordBridge] = useState<DiscordBridgePublic>({
    hasBotToken: false,
    envBotTokenSet: false,
    envChannelIdSet: false,
    interactionsEndpointReady: false,
    tokenMasked: '',
    connected: false,
    botUserId: '',
    botUsername: '',
    botInviteUrl: '',
    defaultChannelId: '',
    defaultChannelName: '',
    defaultWebhookUrl: '',
    gatewayStatus: 'disconnected',
    gatewayError: null,
    messageContentWarning: false,
    lastInboundAt: null,
    availableChannels: [],
    recentChannelFeed: [],
  });

  const [loading, setLoading] = useState(true);
  const [syncingDiscord, setSyncingDiscord] = useState(false);
  const [activeTab, setActiveTab] = useState<ObserverTab>('interactions');
  const [interactionFilter, setInteractionFilter] = useState<InteractionFilter>('all');
  const [agentFilterId, setAgentFilterId] = useState<string>('all');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Discord Connection panel (only opened on demand)
  const [showDiscordSetup, setShowDiscordSetup] = useState(false);
  const [overrideEnvToken, setOverrideEnvToken] = useState(false);
  const [botTokenInput, setBotTokenInput] = useState('');
  const [selectedBridgeChannelId, setSelectedBridgeChannelId] = useState('');
  const [bridgeWebhookInput, setBridgeWebhookInput] = useState(() => {
    try {
      return localStorage.getItem('openclaw_discord_webhook') || '';
    } catch {
      return '';
    }
  });
  const [connectingBridge, setConnectingBridge] = useState(false);
  const initializedRef = useRef(false);

  async function fetchMissions(silent = false) {
    if (!silent) setLoading(true);
    try {
      const res = await fetch('/api/missions', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as {
        agents: MissionAgent[];
        summary: MissionSummary;
        aiUsage?: AiUsagePayload;
        interactions?: InteractionRow[];
        crons?: CronsPayload;
        serverRunnerActive: boolean;
        discordBridge?: DiscordBridgePublic;
      };
      setAgents(Array.isArray(data.agents) ? data.agents : []);
      if (data.summary) setSummary(data.summary);
      if (data.aiUsage) setAiUsage(data.aiUsage);
      if (Array.isArray(data.interactions)) setInteractions(data.interactions);
      if (data.crons) setCrons(data.crons);
      if (typeof data.serverRunnerActive === 'boolean') {
        setServerRunnerActive(data.serverRunnerActive);
      }
      if (data.discordBridge) {
        setDiscordBridge(data.discordBridge);
        if (data.discordBridge.defaultChannelId && !selectedBridgeChannelId) {
          setSelectedBridgeChannelId(data.discordBridge.defaultChannelId);
        }
        if (!initializedRef.current) {
          initializedRef.current = true;
          if (!data.discordBridge.hasBotToken && !data.discordBridge.envBotTokenSet) {
            setShowDiscordSetup(true);
          }
        }
      }
    } catch {
      // ignore transient network poll errors
    } finally {
      if (!silent) setLoading(false);
    }
  }

  useEffect(() => {
    void fetchMissions(false);
    const id = window.setInterval(() => {
      void fetchMissions(true);
    }, 5000);
    return () => window.clearInterval(id);
  }, []);

  async function handleSyncDiscordNow() {
    setSyncingDiscord(true);
    setActionNotice(null);
    try {
      const res = await fetch('/api/missions/discord/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: true }),
      });
      const data = (await res.json()) as { ok?: boolean; processed?: number; error?: string };
      await fetchMissions(true);
      setActionNotice(
        data.ok
          ? {
              ok: true,
              text:
                data.processed && data.processed > 0
                  ? `Synced ${data.processed} new Discord message(s).`
                  : 'Discord channel synced — up to date.',
            }
          : { ok: false, text: data.error || 'Could not sync Discord channel.' }
      );
    } finally {
      setSyncingDiscord(false);
    }
  }

  async function handleConnectDiscordBot(e: React.FormEvent) {
    e.preventDefault();
    setConnectingBridge(true);
    setActionNotice(null);
    try {
      if (bridgeWebhookInput.trim()) {
        try {
          localStorage.setItem('openclaw_discord_webhook', bridgeWebhookInput.trim());
        } catch {
          // ignore
        }
      }
      const res = await fetch('/api/missions/discord/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          botToken: overrideEnvToken ? botTokenInput.trim() : undefined,
          channelId: selectedBridgeChannelId.trim(),
          webhookUrl: bridgeWebhookInput.trim(),
        }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setActionNotice({ ok: false, text: data.error || 'Discord connection failed.' });
      } else {
        setBotTokenInput('');
        setOverrideEnvToken(false);
        setActionNotice({ ok: true, text: 'Discord connection updated.' });
      }
      await fetchMissions(true);
    } finally {
      setConnectingBridge(false);
    }
  }

  async function handleDisconnectDiscordBot() {
    setConnectingBridge(true);
    try {
      await fetch('/api/missions/discord/disconnect', { method: 'POST' });
      await fetchMissions(true);
      setActionNotice({ ok: true, text: 'Disconnected Discord bot token override.' });
    } finally {
      setConnectingBridge(false);
    }
  }

  async function handleAgentAction(id: string, action: 'pause' | 'resume') {
    setBusyAction(`${id}:${action}`);
    try {
      await fetch('/api/missions/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, action }),
      });
      await fetchMissions(true);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDeleteAgent(id: string) {
    setBusyAction(`${id}:delete`);
    try {
      await fetch(`/api/missions?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      await fetchMissions(true);
    } finally {
      setBusyAction(null);
    }
  }

  function handleCopy(text: string, key: string) {
    navigator.clipboard.writeText(text);
    setCopiedId(key);
    window.setTimeout(() => setCopiedId(null), 1800);
  }

  const filteredInteractions = useMemo(() => {
    return interactions.filter((row) => {
      if (agentFilterId !== 'all' && row.agentId !== agentFilterId) return false;
      if (interactionFilter === 'discord') return row.sender === 'discord' || row.kind === 'discord_sync';
      if (interactionFilter === 'agent') return row.sender === 'agent' || row.kind === 'agent_handoff';
      if (interactionFilter === 'system') return row.sender === 'system' || row.kind === 'cron';
      return true;
    });
  }, [interactions, agentFilterId, interactionFilter]);

  const interactionsUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/discord/interactions`
      : '/api/discord/interactions';

  const discordStatusLabel =
    discordBridge.gatewayStatus === 'connected'
      ? `Discord Live · @${discordBridge.botUsername || 'bot'}`
      : discordBridge.connected
      ? `Discord Connected · @${discordBridge.botUsername || 'bot'}`
      : 'Discord Not Connected';

  return (
    <div className="space-y-6">
      {/* Header Bar */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-slate-200 pb-5">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span className="font-medium text-slate-700">{discordStatusLabel}</span>
            {discordBridge.defaultChannelName && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono text-slate-700">{discordBridge.defaultChannelName}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span>
              {serverRunnerActive ? 'Live server stream' : 'Auto-refreshing every 5s'}
            </span>
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Mission Control
          </h1>
          <p className="text-sm text-slate-600 max-w-2xl">
            Read-only observer for your agents — all interaction happens directly in Discord. Monitor agent conversations, AI usage, and any cron jobs created by agents here.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => void handleSyncDiscordNow()}
            disabled={syncingDiscord || !discordBridge.hasBotToken}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncingDiscord ? 'animate-spin' : ''}`} />
            {syncingDiscord ? 'Syncing...' : 'Sync Discord'}
          </button>
          <button
            type="button"
            onClick={() => setShowDiscordSetup((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Radio className="w-3.5 h-3.5" />
            Discord Bridge
          </button>
        </div>
      </div>

      {/* Actionable alert for slash command timeout / missing DISCORD_PUBLIC_KEY or missing bot invite */}
      {(discordBridge.gatewayError ||
        (discordBridge.hasBotToken && discordBridge.availableChannels.length === 0) ||
        (discordBridge.hasBotToken && !discordBridge.interactionsEndpointReady)) && (
        <div className="bg-amber-50/80 border border-amber-200 rounded-xl px-4 py-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs text-amber-950">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-700 mt-0.5 shrink-0" />
            <div className="space-y-1">
              <p className="font-semibold">
                {discordBridge.availableChannels.length === 0
                  ? `Invite @${discordBridge.botUsername || discordBridge.botUserId} to your Discord server`
                  : !discordBridge.interactionsEndpointReady
                  ? 'Fix "/agents — The application did not respond" in Discord'
                  : discordBridge.gatewayError}
              </p>
              <p className="text-amber-900">
                {discordBridge.availableChannels.length === 0
                  ? 'Click "Invite Bot to Server", approve permissions, and toggle ON Message Content Intent in Discord Developer Portal.'
                  : !discordBridge.interactionsEndpointReady
                  ? 'Add DISCORD_PUBLIC_KEY from Discord Developer Portal → General Information to Vercel env vars, redeploy, and set Interactions Endpoint URL to the URL below.'
                  : 'Verify bot permissions and Message Content Intent in Discord Developer Portal → App → Bot.'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0 pl-6 lg:pl-0">
            {discordBridge.availableChannels.length === 0 && discordBridge.botInviteUrl && (
              <a
                href={discordBridge.botInviteUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 whitespace-nowrap"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Invite Bot to Server
              </a>
            )}
            {!discordBridge.interactionsEndpointReady && (
              <button
                type="button"
                onClick={() => handleCopy(interactionsUrl, 'banner-interactions-url')}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-amber-300 bg-white text-amber-950 hover:bg-amber-100/60 cursor-pointer whitespace-nowrap"
              >
                {copiedId === 'banner-interactions-url' ? (
                  <Check className="w-3.5 h-3.5 text-emerald-700" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                {copiedId === 'banner-interactions-url' ? 'Copied URL' : 'Copy Endpoint URL'}
              </button>
            )}
          </div>
        </div>
      )}

      {actionNotice && (
        <div
          className={`rounded-xl px-4 py-3 border text-xs flex items-center justify-between gap-3 ${
            actionNotice.ok
              ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          <span>{actionNotice.text}</span>
          <button
            type="button"
            onClick={() => setActionNotice(null)}
            className="font-medium underline cursor-pointer shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Collapsible Discord Bridge Config */}
      {showDiscordSetup && (
        <form
          onSubmit={(e) => void handleConnectDiscordBot(e)}
          className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-4"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Discord Bot Connection
              </h2>
              <p className="text-xs text-slate-600 mt-0.5">
                All slash commands and messages run inside Discord. This panel links your bot token and shows the Interactions Endpoint URL for zero-timeout slash commands.
              </p>
            </div>
            {discordBridge.hasBotToken && (
              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                <span className="text-xs font-mono text-slate-600">
                  {discordBridge.tokenMasked}
                </span>
                {discordBridge.botInviteUrl && (
                  <a
                    href={discordBridge.botInviteUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Invite Bot
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => void handleDisconnectDiscordBot()}
                  disabled={connectingBridge}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg border border-red-200 text-red-700 hover:bg-red-50 cursor-pointer whitespace-nowrap"
                >
                  <Unplug className="w-3.5 h-3.5" />
                  Disconnect
                </button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-700">Discord Bot Token</span>
                {discordBridge.envBotTokenSet && !overrideEnvToken && (
                  <button
                    type="button"
                    onClick={() => setOverrideEnvToken(true)}
                    className="text-xs font-medium text-slate-600 underline hover:text-slate-900 cursor-pointer"
                  >
                    Override
                  </button>
                )}
              </div>
              {discordBridge.envBotTokenSet && !overrideEnvToken ? (
                <div className="px-3 py-2 text-xs rounded-lg border border-emerald-200 bg-emerald-50/70 text-emerald-900 font-mono">
                  ENV · {discordBridge.tokenMasked}
                </div>
              ) : (
                <input
                  type="password"
                  value={botTokenInput}
                  onChange={(e) => setBotTokenInput(e.target.value)}
                  placeholder="Paste Discord Bot Token..."
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
                />
              )}
            </div>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">Observed Channel</span>
              {discordBridge.availableChannels.length > 0 ? (
                <select
                  value={selectedBridgeChannelId}
                  onChange={(e) => setSelectedBridgeChannelId(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
                >
                  {discordBridge.availableChannels.map((ch) => (
                    <option key={ch.id} value={ch.id}>
                      {ch.guildName} · #{ch.name}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  value={selectedBridgeChannelId}
                  onChange={(e) => setSelectedBridgeChannelId(e.target.value)}
                  placeholder="Channel ID"
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
                />
              )}
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">Webhook Fallback (optional)</span>
              <input
                type="url"
                value={bridgeWebhookInput}
                onChange={(e) => setBridgeWebhookInput(e.target.value)}
                placeholder="https://discord.com/api/webhooks/..."
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
              />
            </label>
          </div>

          <div className="pt-3 border-t border-slate-100 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="text-xs text-slate-600 flex flex-wrap items-center gap-2">
              <span>Interactions Endpoint URL:</span>
              <code className="font-mono text-slate-900 bg-slate-100 px-2 py-0.5 rounded">
                {interactionsUrl}
              </code>
              <button
                type="button"
                onClick={() => handleCopy(interactionsUrl, 'setup-interactions-url')}
                className="inline-flex items-center gap-1 font-medium text-slate-700 underline hover:text-slate-900 cursor-pointer"
              >
                {copiedId === 'setup-interactions-url' ? <Check className="w-3 h-3 text-emerald-700" /> : <Copy className="w-3 h-3" />}
                {copiedId === 'setup-interactions-url' ? 'Copied' : 'Copy'}
              </button>
              <span aria-hidden="true">·</span>
              <span className={discordBridge.interactionsEndpointReady ? 'text-emerald-700 font-medium' : 'text-amber-700 font-medium'}>
                {discordBridge.interactionsEndpointReady ? 'DISCORD_PUBLIC_KEY ready' : 'DISCORD_PUBLIC_KEY missing'}
              </span>
            </div>
            <button
              type="submit"
              disabled={connectingBridge}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-60 cursor-pointer shrink-0 whitespace-nowrap"
            >
              <Link2 className="w-3.5 h-3.5" />
              {connectingBridge ? 'Saving...' : 'Save & Sync'}
            </button>
          </div>
        </form>
      )}

      {/* 4-Column KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-1">
          <div className="text-xs text-slate-500">Sub-Agents</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-900">
            {summary.total}
          </div>
          <div className="text-xs text-slate-500 tabular-nums">
            {summary.running} running · {summary.waitingInput} waiting · {summary.completed} done
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-1">
          <div className="text-xs text-slate-500">Interactions</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-900">
            {formatNum(summary.totalInteractions ?? interactions.length)}
          </div>
          <div className="text-xs text-slate-500 tabular-nums">
            {formatNum(summary.discordInteractions)} Discord · {formatNum(summary.agentToAgentCount)} agent-to-agent
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-1">
          <div className="text-xs text-slate-500">AI Usage</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-900">
            {formatNum(aiUsage.totalTokens)}
          </div>
          <div className="text-xs text-slate-500 tabular-nums">
            tokens · {formatNum(aiUsage.totalRequests)} calls · {aiUsage.avgLatencyMs ? `${aiUsage.avgLatencyMs}ms avg` : '—'}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-1">
          <div className="text-xs text-slate-500">Agent Crons Created</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-900">
            {crons.agentCreatedCount}
          </div>
          <div className="text-xs text-slate-500 tabular-nums">
            {crons.agentCreatedCount === 0
              ? `None yet · ${crons.systemCount} system`
              : `${crons.total} total (${crons.systemCount} system)`}
          </div>
        </div>
      </div>

      {/* View Switcher Tabs */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
          {(
            [
              { id: 'interactions', label: 'Interactions', icon: MessageSquare },
              { id: 'usage', label: 'AI Usage', icon: Cpu },
              { id: 'crons', label: `Crons (${crons.agentCreatedCount})`, icon: Clock },
              { id: 'agents', label: `Agents (${agents.length})`, icon: Bot },
            ] as Array<{ id: ObserverTab; label: string; icon: typeof Bot }>
          ).map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                activeTab === id
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {label}
            </button>
          ))}
        </div>

        {activeTab === 'interactions' && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {(['all', 'discord', 'agent', 'system'] as InteractionFilter[]).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setInteractionFilter(f)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md capitalize cursor-pointer transition-colors ${
                    interactionFilter === f
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {f}
                </button>
              ))}
            </div>
            {agents.length > 1 && (
              <select
                value={agentFilterId}
                onChange={(e) => setAgentFilterId(e.target.value)}
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white text-slate-700"
              >
                <option value="all">All agents</option>
                {agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}
      </div>

      {/* Main Content View */}
      {loading ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
          Loading Mission Control telemetry...
        </div>
      ) : activeTab === 'interactions' ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-slate-900">
              Live Interaction Stream
            </h2>
            <span className="text-xs text-slate-500 tabular-nums">
              {filteredInteractions.length} event(s) · read-only
            </span>
          </div>

          {filteredInteractions.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <p className="text-sm font-medium text-slate-800">
                No agent interactions recorded yet
              </p>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Start talking to your bot in Discord using <code className="font-mono text-slate-700">/spawn</code>, <code className="font-mono text-slate-700">/ask</code>, or plain channel messages. Every exchange between Discord and your sub-agents appears here automatically.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {filteredInteractions.map((row) => (
                <div key={row.id} className="px-5 py-4 hover:bg-slate-50/70 transition-colors">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 mb-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-slate-900">{row.fromLabel}</span>
                      <ArrowRight className="w-3 h-3 text-slate-400" />
                      <span className="font-medium text-slate-700">{row.toLabel}</span>
                      <span aria-hidden="true">·</span>
                      <span className="capitalize">{row.kind.replace('_', ' ')}</span>
                      {row.modelUsed && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono text-slate-600">{row.modelUsed}</span>
                        </>
                      )}
                    </div>
                    <div className="flex items-center gap-2 font-mono tabular-nums text-slate-500">
                      {row.totalTokens > 0 && <span>{formatNum(row.totalTokens)} tok</span>}
                      {row.latencyMs > 0 && <span>{row.latencyMs}ms</span>}
                      <span>{formatTime(row.timestamp)}</span>
                    </div>
                  </div>
                  <p className="text-sm text-slate-800 whitespace-pre-wrap leading-relaxed">
                    {row.text}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : activeTab === 'usage' ? (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">AI Usage by Sub-Agent</h2>
              <span className="text-xs text-slate-500 font-mono tabular-nums">
                {formatNum(aiUsage.promptTokens)} in · {formatNum(aiUsage.completionTokens)} out · {formatNum(aiUsage.failoverCount)} failovers
              </span>
            </div>
            {aiUsage.byAgent.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No sub-agent AI calls recorded yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs text-slate-500 text-left">
                      <th className="px-5 py-2.5 font-medium">Agent</th>
                      <th className="px-4 py-2.5 font-medium">Model</th>
                      <th className="px-4 py-2.5 font-medium text-right">Requests</th>
                      <th className="px-4 py-2.5 font-medium text-right">Prompt</th>
                      <th className="px-4 py-2.5 font-medium text-right">Completion</th>
                      <th className="px-4 py-2.5 font-medium text-right">Total Tokens</th>
                      <th className="px-4 py-2.5 font-medium text-right">Avg Latency</th>
                      <th className="px-5 py-2.5 font-medium text-right">Crons</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {aiUsage.byAgent.map((row) => (
                      <tr key={row.agentId} className="hover:bg-slate-50/70">
                        <td className="px-5 py-3">
                          <div className="font-medium text-slate-900">{row.agentName}</div>
                          <div className={`text-xs ${STATUS_META[row.status]?.textClass || 'text-slate-500'}`}>
                            {STATUS_META[row.status]?.label || row.status}
                          </div>
                        </td>
                        <td className="px-4 py-3 font-mono text-xs text-slate-600">{row.model}</td>
                        <td className="px-4 py-3 font-mono tabular-nums text-right text-slate-800">{formatNum(row.requests)}</td>
                        <td className="px-4 py-3 font-mono tabular-nums text-right text-slate-600">{formatNum(row.promptTokens)}</td>
                        <td className="px-4 py-3 font-mono tabular-nums text-right text-slate-600">{formatNum(row.completionTokens)}</td>
                        <td className="px-4 py-3 font-mono tabular-nums text-right font-semibold text-slate-900">{formatNum(row.totalTokens)}</td>
                        <td className="px-4 py-3 font-mono tabular-nums text-right text-slate-600">
                          {row.avgLatencyMs ? `${row.avgLatencyMs}ms` : '—'}
                        </td>
                        <td className="px-5 py-3 font-mono tabular-nums text-right text-slate-800">{row.cronsCreated}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">AI Usage by Model</h2>
              <span className="text-xs text-slate-500 font-mono tabular-nums">
                Gateway routed: {formatNum(aiUsage.gatewayTotalRouted)} · failovers: {formatNum(aiUsage.gatewayFailovers)}
              </span>
            </div>
            {aiUsage.byModel.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No model usage yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs text-slate-500 text-left">
                      <th className="px-5 py-2.5 font-medium">Model</th>
                      <th className="px-4 py-2.5 font-medium text-right">Requests</th>
                      <th className="px-4 py-2.5 font-medium text-right">Total Tokens</th>
                      <th className="px-5 py-2.5 font-medium text-right">Avg Latency</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {aiUsage.byModel.map((m) => (
                      <tr key={m.model} className="hover:bg-slate-50/70">
                        <td className="px-5 py-3 font-mono text-xs text-slate-800">{m.model}</td>
                        <td className="px-4 py-3 font-mono tabular-nums text-right text-slate-800">{formatNum(m.requests)}</td>
                        <td className="px-4 py-3 font-mono tabular-nums text-right font-semibold text-slate-900">{formatNum(m.totalTokens)}</td>
                        <td className="px-5 py-3 font-mono tabular-nums text-right text-slate-600">
                          {m.avgLatencyMs ? `${m.avgLatencyMs}ms` : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : activeTab === 'crons' ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Cron Jobs Created by Agents
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {crons.agentCreatedCount === 0
                  ? 'No cron jobs have been created by any agent yet.'
                  : `${crons.agentCreatedCount} cron job(s) created by agents.`}
              </p>
            </div>
            {onNavigateTab && (
              <button
                type="button"
                onClick={() => onNavigateTab('discord-cron')}
                className="text-xs font-medium text-slate-700 underline hover:text-slate-900 cursor-pointer"
              >
                Open Scheduler
              </button>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs text-slate-500 text-left">
                  <th className="px-5 py-2.5 font-medium">Cron Task</th>
                  <th className="px-4 py-2.5 font-medium">Created By</th>
                  <th className="px-4 py-2.5 font-medium">Schedule</th>
                  <th className="px-4 py-2.5 font-medium">State</th>
                  <th className="px-5 py-2.5 font-medium">Last Run / Result</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {crons.tasks.map((task) => {
                  const isAgentCreated =
                    task.source === 'agent' ||
                    Boolean(task.createdByAgentId) ||
                    Boolean(task.createdBy && task.createdBy !== 'System');
                  return (
                    <tr key={task.id} className="hover:bg-slate-50/70">
                      <td className="px-5 py-3">
                        <div className="font-medium text-slate-900">{task.name}</div>
                        <div className="text-xs font-mono text-slate-500">{task.id}</div>
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <span className={isAgentCreated ? 'font-semibold text-indigo-700' : 'text-slate-600'}>
                          {isAgentCreated ? `Agent · ${task.createdBy || task.createdByAgentId}` : 'System'}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-700">
                        {task.scheduleValue}
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <span className={task.enabled ? 'text-emerald-700 font-medium' : 'text-slate-500'}>
                          {task.enabled ? 'Enabled' : 'Paused'}
                        </span>
                      </td>
                      <td className="px-5 py-3 text-xs text-slate-600">
                        <div>{task.lastResult || '—'}</div>
                        <div className="font-mono text-slate-400">{formatTime(task.lastRunAt)}</div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">Sub-Agents Registry</h2>
            <span className="text-xs text-slate-500 tabular-nums">{agents.length} total</span>
          </div>
          {agents.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <p className="text-sm font-medium text-slate-800">No sub-agents yet</p>
              <p className="text-xs text-slate-500">
                Create agents directly from Discord with <code className="font-mono text-slate-700">/spawn</code> or <code className="font-mono text-slate-700">create sub &lt;task&gt;</code>.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {agents.map((a) => {
                const status = STATUS_META[a.status] || STATUS_META.idle;
                return (
                  <div
                    key={a.id}
                    className="px-5 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-slate-50/70"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <span className="text-sm font-semibold text-slate-900">{a.name}</span>
                        <span aria-hidden="true">·</span>
                        <span className={`font-medium ${status.textClass}`}>{status.label}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono">{a.stepCount}/{a.maxSteps} steps</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono">{formatNum(a.usage?.totalTokens)} tok</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono">{(a.createdCronIds || []).length} cron(s)</span>
                      </div>
                      <p className="text-xs text-slate-600 truncate max-w-3xl">{a.objective}</p>
                      <div className="text-xs font-mono text-slate-400">
                        {a.id} · {a.discordChannelLabel || '#general'} · {a.usage?.lastModelUsed || `${a.providerId}/${a.modelId}`}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {a.status === 'paused' ? (
                        <button
                          type="button"
                          onClick={() => void handleAgentAction(a.id, 'resume')}
                          disabled={busyAction === `${a.id}:resume`}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                        >
                          <Play className="w-3.5 h-3.5" />
                          Resume
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleAgentAction(a.id, 'pause')}
                          disabled={busyAction === `${a.id}:pause`}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                        >
                          <Pause className="w-3.5 h-3.5" />
                          Pause
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleDeleteAgent(a.id)}
                        disabled={busyAction === `${a.id}:delete`}
                        aria-label={`Delete ${a.name}`}
                        className="inline-flex items-center justify-center p-1.5 rounded-lg border border-slate-200 text-slate-500 hover:text-red-700 hover:border-red-200 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
