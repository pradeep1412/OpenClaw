import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Link2,
  MessageSquare,
  Pause,
  Play,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Send,
  StepForward,
  Trash2,
  Unplug,
  User,
} from 'lucide-react';
import type { InferenceProviderId, ModelSpec } from '../data/platforms';
import type {
  DiscordChannelOption,
  DiscordFeedEntry,
  MissionAgent,
  MissionInputMode,
  MissionStatus,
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

interface PresetTemplate {
  id: string;
  label: string;
  name: string;
  role: string;
  objective: string;
  intervalSec: number;
  maxSteps: number;
  inputMode: MissionInputMode;
}

const ROLE_PRESETS: PresetTemplate[] = [
  {
    id: 'research',
    label: 'Research Analyst',
    name: 'Research Brief Agent',
    role: 'Background Research & Analysis',
    objective:
      'Investigate the topic step by step in the background, share concise updates in Discord and Mission Control, and only pause if you need a key decision from me.',
    intervalSec: 30,
    maxSteps: 6,
    inputMode: 'auto',
  },
  {
    id: 'ops',
    label: 'Infra Watchdog',
    name: 'Gateway Ops Watchdog',
    role: 'Background Health Monitor',
    objective:
      'Monitor gateway routing and error risks continuously, posting key alerts to Discord and accepting follow-up commands from chat.',
    intervalSec: 60,
    maxSteps: 10,
    inputMode: 'auto',
  },
  {
    id: 'auditor',
    label: 'Interactive Reviewer',
    name: 'Interactive Plan Reviewer',
    role: 'Collaborative Sub-Agent',
    objective:
      'Work collaboratively one stage at a time, asking me in both Discord and Mission Control before moving to the next stage.',
    intervalSec: 30,
    maxSteps: 5,
    inputMode: 'every_step',
  },
  {
    id: 'digest',
    label: 'Autonomous Worker',
    name: 'Autonomous Task Runner',
    role: 'Background Executor',
    objective:
      'Complete the task autonomously from start to finish and post the final deliverable in Discord unless interrupted by a chat message.',
    intervalSec: 25,
    maxSteps: 6,
    inputMode: 'autonomous',
  },
];

const STATUS_META: Record<MissionStatus, { label: string; dotClass: string; textClass: string }> = {
  running: {
    label: 'Running',
    dotClass: 'bg-emerald-500 animate-pulse',
    textClass: 'text-emerald-700',
  },
  waiting_input: {
    label: 'Waiting Input',
    dotClass: 'bg-amber-500 animate-pulse',
    textClass: 'text-amber-700',
  },
  paused: {
    label: 'Paused',
    dotClass: 'bg-slate-400',
    textClass: 'text-slate-600',
  },
  completed: {
    label: 'Completed',
    dotClass: 'bg-teal-600',
    textClass: 'text-teal-700',
  },
  idle: {
    label: 'Idle',
    dotClass: 'bg-slate-300',
    textClass: 'text-slate-600',
  },
  error: {
    label: 'Attention',
    dotClass: 'bg-red-500',
    textClass: 'text-red-700',
  },
};

function formatTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function MissionController({
  models,
  primaryProvider,
  primaryModel,
  onNavigateTab,
}: MissionControllerProps) {
  const [agents, setAgents] = useState<MissionAgent[]>([]);
  const [summary, setSummary] = useState<MissionSummary>({
    total: 0,
    running: 0,
    waitingInput: 0,
    paused: 0,
    completed: 0,
    discordLinked: 0,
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
  const [ticking, setTicking] = useState(false);
  const [syncingDiscord, setSyncingDiscord] = useState(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<'all' | 'running' | 'waiting_input' | 'paused'>('all');

  // Discord Connection panel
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

  // Create Sub-Agent drawer
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [nameInput, setNameInput] = useState('Research Brief Agent');
  const [roleInput, setRoleInput] = useState('Background Sub-Agent');
  const [objectiveInput, setObjectiveInput] = useState('');
  const [modelSelection, setModelSelection] = useState(`${primaryProvider}::${primaryModel}`);
  const [intervalSec, setIntervalSec] = useState(30);
  const [maxSteps, setMaxSteps] = useState(8);
  const [inputMode, setInputMode] = useState<MissionInputMode>('auto');
  const [agentChannelId, setAgentChannelId] = useState('');
  const [discordWebhookUrl, setDiscordWebhookUrl] = useState(() => {
    try {
      return localStorage.getItem('openclaw_discord_webhook') || '';
    } catch {
      return '';
    }
  });
  const [discordChannelLabel, setDiscordChannelLabel] = useState('#mission-ops');
  const [discordMentionUserId, setDiscordMentionUserId] = useState('');
  const [autoStart, setAutoStart] = useState(true);

  // Selected sub-agent interaction state
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [replyText, setReplyText] = useState('');
  const [sendingReply, setSendingReply] = useState(false);
  const [triggerNextStepOnReply, setTriggerNextStepOnReply] = useState(true);
  const [actionNotice, setActionNotice] = useState<{ ok: boolean; text: string } | null>(null);

  // Inline Discord link editor for selected sub-agent
  const [editingDiscord, setEditingDiscord] = useState(false);
  const [editChannelId, setEditChannelId] = useState('');
  const [editWebhookUrl, setEditWebhookUrl] = useState('');
  const [editChannelLabel, setEditChannelLabel] = useState('#mission-ops');
  const [editMentionUserId, setEditMentionUserId] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const threadEndRef = useRef<HTMLDivElement | null>(null);
  const initializedPanelRef = useRef(false);

  useEffect(() => {
    if (models.length === 0) return;
    const exists = models.some((m) => `${m.providerId}::${m.id}` === modelSelection);
    if (!exists) {
      setModelSelection(`${primaryProvider}::${primaryModel}`);
    }
  }, [models, primaryProvider, primaryModel, modelSelection]);

  async function fetchMissions(silent = false) {
    if (!silent) setLoading(true);
    try {
      const res = await fetch('/api/missions', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as {
        agents: MissionAgent[];
        summary: MissionSummary;
        serverRunnerActive: boolean;
        discordBridge?: DiscordBridgePublic;
      };
      const list = Array.isArray(data.agents) ? data.agents : [];
      setAgents(list);
      if (data.summary) setSummary(data.summary);
      if (typeof data.serverRunnerActive === 'boolean') {
        setServerRunnerActive(data.serverRunnerActive);
      }
      if (data.discordBridge) {
        setDiscordBridge(data.discordBridge);
        if (data.discordBridge.defaultChannelId && !selectedBridgeChannelId) {
          setSelectedBridgeChannelId(data.discordBridge.defaultChannelId);
        }
        if (data.discordBridge.defaultChannelId && !agentChannelId) {
          setAgentChannelId(data.discordBridge.defaultChannelId);
        }
        if (!initializedPanelRef.current) {
          initializedPanelRef.current = true;
          if (
            !data.discordBridge.hasBotToken &&
            !data.discordBridge.envBotTokenSet &&
            !data.discordBridge.connected &&
            !data.discordBridge.defaultWebhookUrl
          ) {
            setShowDiscordSetup(true);
          }
        }
      }
      setSelectedId((prev) => {
        if (prev && list.some((a) => a.id === prev)) return prev;
        return list[0]?.id ?? null;
      });
    } catch {
      // ignore transient poll failures
    } finally {
      if (!silent) setLoading(false);
    }
  }

  useEffect(() => {
    void fetchMissions(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Poll live status + Discord inbound REST bridge every 4s
  useEffect(() => {
    const id = window.setInterval(() => {
      void fetchMissions(true);
    }, 4000);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const hasRunningAgents = agents.some((a) => a.status === 'running');
  useEffect(() => {
    if (!hasRunningAgents) return;
    const id = window.setInterval(() => {
      void fetch('/api/missions/tick', { method: 'POST' }).then(() => {
        void fetchMissions(true);
      });
    }, 10000);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasRunningAgents]);

  const filteredAgents = useMemo(() => {
    if (statusFilter === 'all') return agents;
    return agents.filter((a) => a.status === statusFilter);
  }, [agents, statusFilter]);

  const selectedAgent = useMemo(
    () => agents.find((a) => a.id === selectedId) || null,
    [agents, selectedId]
  );

  useEffect(() => {
    if (!selectedAgent) {
      setEditingDiscord(false);
      return;
    }
    setEditChannelId(selectedAgent.discordChannelId || discordBridge.defaultChannelId || '');
    setEditWebhookUrl(selectedAgent.discordWebhookUrl || '');
    setEditChannelLabel(selectedAgent.discordChannelLabel || '#mission-ops');
    setEditMentionUserId(selectedAgent.discordMentionUserId || '');
  }, [selectedAgent?.id, discordBridge.defaultChannelId]);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [selectedAgent?.messages.length, selectedAgent?.id]);

  function applyPreset(preset: PresetTemplate) {
    setNameInput(preset.name);
    setRoleInput(preset.role);
    setObjectiveInput(preset.objective);
    setIntervalSec(preset.intervalSec);
    setMaxSteps(preset.maxSteps);
    setInputMode(preset.inputMode);
  }

  async function handleConnectDiscordBot(e: React.FormEvent) {
    e.preventDefault();
    setConnectingBridge(true);
    setActionNotice(null);
    try {
      if (bridgeWebhookInput.trim().startsWith('https://discord.com/api/webhooks/')) {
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
          botToken: botTokenInput.trim() || undefined,
          defaultChannelId: selectedBridgeChannelId.trim() || undefined,
          defaultWebhookUrl: bridgeWebhookInput.trim() || undefined,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        discordBridge?: DiscordBridgePublic;
      };
      if (!res.ok || !data.ok) {
        setActionNotice({
          ok: false,
          text: data.error || 'Could not connect Discord Bot.',
        });
      } else {
        setBotTokenInput('');
        if (data.discordBridge) {
          setDiscordBridge(data.discordBridge);
          setSelectedBridgeChannelId(data.discordBridge.defaultChannelId);
          setAgentChannelId(data.discordBridge.defaultChannelId);
        }
        setActionNotice({
          ok: true,
          text: `Connected Discord bot @${data.discordBridge?.botUsername || 'bot'} (${data.discordBridge?.defaultChannelName || 'channel ready'}). Messages typed in Discord now flow directly into Mission Control.`,
        });
      }
    } catch (err) {
      setActionNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to connect Discord.',
      });
    } finally {
      setConnectingBridge(false);
    }
  }

  async function handleDisconnectDiscordBot() {
    setConnectingBridge(true);
    try {
      const res = await fetch('/api/missions/discord/disconnect', { method: 'POST' });
      const data = (await res.json()) as { discordBridge?: DiscordBridgePublic };
      if (data.discordBridge) setDiscordBridge(data.discordBridge);
      setActionNotice({ ok: true, text: 'Disconnected Discord bot token.' });
    } finally {
      setConnectingBridge(false);
    }
  }

  async function handleSyncDiscordNow() {
    setSyncingDiscord(true);
    setActionNotice(null);
    try {
      const res = await fetch('/api/missions/discord/sync', { method: 'POST' });
      const data = (await res.json()) as {
        ok?: boolean;
        ingestedCount?: number;
        error?: string;
        discordBridge?: DiscordBridgePublic;
        agents?: MissionAgent[];
      };
      if (data.discordBridge) setDiscordBridge(data.discordBridge);
      if (Array.isArray(data.agents)) setAgents(data.agents);
      if (!res.ok || !data.ok) {
        setActionNotice({
          ok: false,
          text: data.error || 'Unable to sync Discord channel.',
        });
      } else {
        setActionNotice({
          ok: true,
          text:
            data.ingestedCount && data.ingestedCount > 0
              ? `Synced ${data.ingestedCount} new message(s) from Discord.`
              : 'Discord channel synced — up to date.',
        });
      }
    } finally {
      setSyncingDiscord(false);
    }
  }

  async function handleCreateAgent(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (!objectiveInput.trim()) {
      setFormError('Enter an objective for the sub-agent.');
      return;
    }

    const [provRaw, ...rest] = modelSelection.split('::');
    const chosenProvider = (provRaw || primaryProvider) as InferenceProviderId;
    const chosenModel = rest.join('::') || primaryModel;

    setCreating(true);
    try {
      if (discordWebhookUrl.trim().startsWith('https://discord.com/api/webhooks/')) {
        try {
          localStorage.setItem('openclaw_discord_webhook', discordWebhookUrl.trim());
        } catch {
          // ignore
        }
      }
      const chosenChannel = discordBridge.availableChannels.find(
        (c) => c.id === (agentChannelId || discordBridge.defaultChannelId)
      );
      const res = await fetch('/api/missions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: nameInput.trim() || undefined,
          role: roleInput.trim() || undefined,
          objective: objectiveInput.trim(),
          providerId: chosenProvider,
          modelId: chosenModel,
          intervalSec,
          maxSteps,
          inputMode,
          discordWebhookUrl: discordWebhookUrl.trim(),
          discordChannelId: (agentChannelId || discordBridge.defaultChannelId || '').trim(),
          discordChannelLabel:
            chosenChannel ? `#${chosenChannel.name}` : discordChannelLabel.trim() || '#mission-ops',
          discordMentionUserId: discordMentionUserId.trim(),
          autoStart,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; agent?: MissionAgent; error?: string };
      if (!res.ok || !data.agent) {
        setFormError(data.error || 'Unable to launch sub-agent.');
        return;
      }
      setShowCreateForm(false);
      setObjectiveInput('');
      setSelectedId(data.agent.id);
      setActionNotice({
        ok: true,
        text: `Sub-agent "${data.agent.name}" launched${autoStart ? ' in background' : ''}.`,
      });
      await fetchMissions(true);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to create sub-agent.');
    } finally {
      setCreating(false);
    }
  }

  async function runAgentAction(
    agentId: string,
    action: 'start' | 'pause' | 'resume' | 'step' | 'complete' | 'reset' | 'update_discord',
    extraBody?: {
      discordWebhookUrl?: string;
      discordChannelId?: string;
      discordChannelLabel?: string;
      discordMentionUserId?: string;
    }
  ) {
    setBusyAction(action);
    setActionNotice(null);
    try {
      const res = await fetch('/api/missions/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: agentId, action, ...extraBody }),
      });
      const data = (await res.json()) as { ok?: boolean; agent?: MissionAgent; error?: string };
      if (!res.ok) {
        setActionNotice({ ok: false, text: data.error || `Action "${action}" failed.` });
      } else {
        if (action === 'update_discord') {
          setEditingDiscord(false);
          setActionNotice({ ok: true, text: 'Discord channel link updated.' });
        }
        await fetchMissions(true);
      }
    } catch (err) {
      setActionNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Action request failed.',
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handlePingDiscord(agentId: string) {
    setBusyAction('ping');
    setActionNotice(null);
    try {
      const res = await fetch('/api/missions/discord-ping', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: agentId }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setActionNotice({
          ok: false,
          text: data.error || 'Connect Discord Bot + Channel or set a Webhook URL first.',
        });
      } else {
        setActionNotice({ ok: true, text: 'Posted live sub-agent update to Discord.' });
        await fetchMissions(true);
      }
    } catch (err) {
      setActionNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to ping Discord.',
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDeleteAgent(agentId: string) {
    setBusyAction('delete');
    try {
      const res = await fetch(`/api/missions?id=${encodeURIComponent(agentId)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        setActionNotice({ ok: true, text: 'Sub-agent removed.' });
        setSelectedId(null);
        await fetchMissions(true);
      }
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSendReply(messageToSend: string) {
    if (!selectedAgent || !messageToSend.trim()) return;
    setSendingReply(true);
    setActionNotice(null);
    try {
      const res = await fetch('/api/missions/reply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: selectedAgent.id,
          message: messageToSend.trim(),
          source: 'dashboard',
          senderName: 'Operator',
          triggerNextStep: triggerNextStepOnReply,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        discordSynced?: boolean;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setActionNotice({ ok: false, text: data.error || 'Failed to deliver input.' });
      } else {
        setReplyText('');
        setActionNotice({
          ok: true,
          text: data.discordSynced
            ? 'Sent to sub-agent and mirrored to Discord.'
            : 'Delivered to sub-agent.',
        });
        await fetchMissions(true);
      }
    } catch (err) {
      setActionNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to send input.',
      });
    } finally {
      setSendingReply(false);
    }
  }

  async function handleManualTick() {
    setTicking(true);
    try {
      const res = await fetch('/api/missions/tick', { method: 'POST' });
      const data = (await res.json()) as { steppedIds?: string[] };
      await fetchMissions(true);
      setActionNotice({
        ok: true,
        text:
          data.steppedIds && data.steppedIds.length > 0
            ? `Executed background step for ${data.steppedIds.length} sub-agent(s).`
            : 'Background queue checked.',
      });
    } finally {
      setTicking(false);
    }
  }

  function handleCopy(text: string, key: string) {
    navigator.clipboard.writeText(text);
    setCopiedId(key);
    window.setTimeout(() => setCopiedId(null), 1800);
  }

  const discordGatewayLabel =
    discordBridge.gatewayStatus === 'connected'
      ? `Live Gateway · @${discordBridge.botUsername || 'bot'}`
      : discordBridge.connected
      ? `Bot REST Sync · @${discordBridge.botUsername || 'bot'}`
      : 'Discord Bot Not Connected';

  return (
    <div className="space-y-6">
      {/* Top Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-bold tracking-tight text-slate-900">
              Mission Control
            </h1>
            <span className="text-xs text-slate-300" aria-hidden="true">
              ·
            </span>
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700">
              <span
                className={`w-2 h-2 rounded-full ${
                  discordBridge.gatewayStatus === 'connected'
                    ? 'bg-emerald-500 animate-pulse'
                    : discordBridge.connected
                    ? 'bg-sky-500'
                    : 'bg-amber-500'
                }`}
              />
              {discordGatewayLabel}
            </span>
            {discordBridge.defaultChannelName && (
              <>
                <span className="text-xs text-slate-300" aria-hidden="true">
                  ·
                </span>
                <span className="text-xs font-mono text-slate-600">
                  {discordBridge.defaultChannelName}
                </span>
              </>
            )}
          </div>
          <p className="text-sm text-slate-600">
            Spawn background sub-agents connected directly to your Discord channel — type in either Discord or Mission Control as one live conversation.
          </p>
          <p className="text-xs text-slate-500 font-mono tabular-nums pt-0.5">
            {summary.total} sub-agents · {summary.running} running · {summary.waitingInput} waiting input · {serverRunnerActive ? 'background server loop active' : 'vercel live sync (polls every 4s while open)'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {discordBridge.hasBotToken && (
            <button
              type="button"
              onClick={() => void handleSyncDiscordNow()}
              disabled={syncingDiscord}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-60 transition-colors cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncingDiscord ? 'animate-spin' : ''}`} />
              {syncingDiscord ? 'Syncing Discord...' : 'Sync Discord'}
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleManualTick()}
            disabled={ticking}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-60 transition-colors cursor-pointer whitespace-nowrap"
          >
            <StepForward className="w-3.5 h-3.5" />
            {ticking ? 'Ticking...' : 'Run Tick'}
          </button>
          <button
            type="button"
            onClick={() => setShowDiscordSetup((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Radio className="w-3.5 h-3.5 text-indigo-600" />
            Discord Bridge
          </button>
          <button
            type="button"
            onClick={() => setShowCreateForm((v) => !v)}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            {showCreateForm ? 'Close Form' : 'New Sub-Agent'}
          </button>
        </div>
      </div>

      {/* Warning if Bot is not invited to server, or Discord rejected Message Content Intent / Gateway */}
      {(discordBridge.gatewayError ||
        discordBridge.messageContentWarning ||
        (discordBridge.hasBotToken && discordBridge.availableChannels.length === 0)) && (
        <div className="bg-amber-50/80 border border-amber-200 rounded-xl px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-amber-950">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-700 mt-0.5 shrink-0" />
            <div className="space-y-1">
              <p className="font-semibold">
                {discordBridge.availableChannels.length === 0 && discordBridge.botInviteUrl
                  ? `Bot @${discordBridge.botUsername || discordBridge.botUserId} is authenticated, but has not been invited to your Discord server yet.`
                  : discordBridge.gatewayError ||
                    'Discord returned an empty message body.'}
              </p>
              <p className="text-amber-900">
                {discordBridge.availableChannels.length === 0 && discordBridge.botInviteUrl
                  ? 'Invite the bot into your Discord server so it can read #general and auto-create sub-agents from your Discord messages, and enable Message Content Intent in Discord Developer Portal → App → Bot.'
                  : 'In Discord Developer Portal → your App → Bot → Privileged Gateway Intents, toggle ON Message Content Intent so text typed in Discord is readable by the bot.'}
              </p>
            </div>
          </div>

          {discordBridge.botInviteUrl && (
            <div className="flex items-center gap-2 shrink-0 pl-6 sm:pl-0">
              <a
                href={discordBridge.botInviteUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 transition-colors whitespace-nowrap"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Invite Bot to Server
              </a>
              <button
                type="button"
                onClick={() => void handleSyncDiscordNow()}
                disabled={syncingDiscord}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-amber-300 bg-white text-amber-950 hover:bg-amber-100/60 disabled:opacity-60 transition-colors cursor-pointer whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncingDiscord ? 'animate-spin' : ''}`} />
                Re-check
              </button>
            </div>
          )}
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

      {/* Built-In Discord Bot Two-Way Bridge Configuration */}
      {showDiscordSetup && (
        <form
          onSubmit={(e) => void handleConnectDiscordBot(e)}
          className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-4"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Built-In Discord Two-Way Connection
              </h2>
              <p className="text-xs text-slate-600 mt-0.5">
                Connect your Discord Bot Token so this server reads messages directly from your Discord channel (no separate bot script required). Tip: enable <strong>Message Content Intent</strong> on your bot in Discord Developer Portal.
              </p>
            </div>
            {discordBridge.hasBotToken && (
              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                <span className="text-xs font-mono text-slate-600">
                  Token: {discordBridge.tokenMasked}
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
                <span className="text-xs font-medium text-slate-700">
                  Discord Bot Token
                </span>
                {discordBridge.envBotTokenSet && !overrideEnvToken && (
                  <button
                    type="button"
                    onClick={() => setOverrideEnvToken(true)}
                    className="text-[11px] font-medium text-slate-600 underline hover:text-slate-900 cursor-pointer"
                  >
                    Override env
                  </button>
                )}
              </div>
              {discordBridge.envBotTokenSet && !overrideEnvToken ? (
                <div className="px-3 py-2 text-xs rounded-lg border border-emerald-200 bg-emerald-50/70 text-emerald-900 font-mono">
                  Using DISCORD_BOT_TOKEN env ({discordBridge.tokenMasked})
                </div>
              ) : (
                <input
                  type="password"
                  value={botTokenInput}
                  onChange={(e) => setBotTokenInput(e.target.value)}
                  placeholder={discordBridge.hasBotToken ? discordBridge.tokenMasked : 'Paste Discord Bot Token...'}
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
                />
              )}
            </div>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">
                Target Discord Channel
              </span>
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
                  placeholder="Auto-picks #general once connected"
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
                />
              )}
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">
                Fallback Webhook URL (optional)
              </span>
              <input
                type="url"
                value={bridgeWebhookInput}
                onChange={(e) => setBridgeWebhookInput(e.target.value)}
                placeholder="https://discord.com/api/webhooks/..."
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
              />
            </label>
          </div>

          <div className="pt-2 border-t border-slate-100 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="space-y-1 text-xs text-slate-600">
              <p>
                In Discord, create a sub-agent naturally with{' '}
                <code className="font-mono text-slate-800">create sub &lt;task&gt; every 30s 5 steps</code> or{' '}
                <code className="font-mono text-slate-800">!spawn &lt;task&gt;</code>, list with{' '}
                <code className="font-mono text-slate-800">!agents</code>, or reply directly in chat.
              </p>
              <div className="flex flex-wrap items-center gap-2 text-slate-500">
                <span>
                  Slash commands ({discordBridge.interactionsEndpointReady ? 'DISCORD_PUBLIC_KEY set' : 'set DISCORD_PUBLIC_KEY in Vercel for zero-polling /spawn'}):
                </span>
                <code className="font-mono text-slate-800 bg-slate-100 px-2 py-0.5 rounded">
                  {typeof window !== 'undefined' ? `${window.location.origin}/api/discord/interactions` : '/api/discord/interactions'}
                </code>
                <button
                  type="button"
                  onClick={() =>
                    handleCopy(
                      typeof window !== 'undefined'
                        ? `${window.location.origin}/api/discord/interactions`
                        : '/api/discord/interactions',
                      'interactions-url'
                    )
                  }
                  className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-900 underline cursor-pointer"
                >
                  {copiedId === 'interactions-url' ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                  {copiedId === 'interactions-url' ? 'Copied' : 'Copy URL'}
                </button>
              </div>
            </div>
            <button
              type="submit"
              disabled={connectingBridge}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-60 cursor-pointer shrink-0 whitespace-nowrap"
            >
              <Link2 className="w-3.5 h-3.5" />
              {connectingBridge
                ? 'Connecting...'
                : discordBridge.connected
                ? 'Save Channel & Re-Sync'
                : 'Connect & Fetch Channels'}
            </button>
          </div>
        </form>
      )}

      {/* Create Sub-Agent Form */}
      {showCreateForm && (
        <form
          onSubmit={(e) => void handleCreateAgent(e)}
          className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Spawn Background Sub-Agent
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Runs in the background and shares a live two-way conversation across Mission Control and Discord.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {ROLE_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => applyPreset(preset)}
                  className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">Sub-Agent Name</span>
              <input
                type="text"
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                placeholder="e.g. Research Brief Agent"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
              />
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">Role / Specialty</span>
              <input
                type="text"
                value={roleInput}
                onChange={(e) => setRoleInput(e.target.value)}
                placeholder="e.g. Background Sub-Agent"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
              />
            </label>
          </div>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">
              Objective <span className="text-red-600">*</span>
            </span>
            <textarea
              rows={3}
              value={objectiveInput}
              onChange={(e) => setObjectiveInput(e.target.value)}
              placeholder="What should this sub-agent work on in the background?"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
            />
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">Model</span>
              <select
                value={modelSelection}
                onChange={(e) => setModelSelection(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
              >
                {models.map((m) => (
                  <option key={`${m.providerId}::${m.id}`} value={`${m.providerId}::${m.id}`}>
                    {m.providerId} · {m.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">Background Cadence</span>
              <select
                value={intervalSec}
                onChange={(e) => setIntervalSec(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
              >
                <option value={15}>Every 15s (Fast)</option>
                <option value={30}>Every 30s (Standard)</option>
                <option value={60}>Every 1m</option>
                <option value={180}>Every 3m</option>
                <option value={300}>Every 5m</option>
              </select>
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">Max Steps</span>
              <select
                value={maxSteps}
                onChange={(e) => setMaxSteps(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
              >
                <option value={3}>3 steps</option>
                <option value={5}>5 steps</option>
                <option value={8}>8 steps</option>
                <option value={12}>12 steps</option>
                <option value={20}>20 steps</option>
              </select>
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">Interaction Style</span>
              <select
                value={inputMode}
                onChange={(e) => setInputMode(e.target.value as MissionInputMode)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
              >
                <option value="auto">Work & ask only if needed</option>
                <option value="every_step">Check in after every step</option>
                <option value="autonomous">Fully autonomous until done</option>
              </select>
            </label>
          </div>

          <div className="pt-2 border-t border-slate-100 grid grid-cols-1 md:grid-cols-3 gap-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">Discord Channel</span>
              {discordBridge.availableChannels.length > 0 ? (
                <select
                  value={agentChannelId || discordBridge.defaultChannelId}
                  onChange={(e) => setAgentChannelId(e.target.value)}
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
                  value={discordChannelLabel}
                  onChange={(e) => setDiscordChannelLabel(e.target.value)}
                  placeholder="#mission-ops"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
                />
              )}
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">
                Webhook Fallback (if no Bot Token)
              </span>
              <input
                type="url"
                value={discordWebhookUrl}
                onChange={(e) => setDiscordWebhookUrl(e.target.value)}
                placeholder="https://discord.com/api/webhooks/..."
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
              />
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">
                Discord User ID to @mention (optional)
              </span>
              <input
                type="text"
                value={discordMentionUserId}
                onChange={(e) => setDiscordMentionUserId(e.target.value)}
                placeholder="e.g. 123456789012345678"
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
              />
            </label>
          </div>

          {formError && <p className="text-xs text-red-700 font-medium">{formError}</p>}

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2">
            <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={autoStart}
                onChange={(e) => setAutoStart(e.target.checked)}
                className="rounded border-slate-300 text-slate-900 focus:ring-slate-900"
              />
              Start running immediately in background
            </label>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => setShowCreateForm(false)}
                className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creating}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-60 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                {creating ? 'Spawning...' : 'Launch Sub-Agent'}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Main Split Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Rail: Sub-Agent Roster + Live Discord Channel Feed */}
        <div className="lg:col-span-4 space-y-6">
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="p-4 border-b border-slate-200 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900">Sub-Agents</h2>
                <span className="text-xs font-mono tabular-nums text-slate-500">
                  {filteredAgents.length} active
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { id: 'all', label: 'All' },
                    { id: 'running', label: 'Running' },
                    { id: 'waiting_input', label: 'Waiting Input' },
                    { id: 'paused', label: 'Paused' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setStatusFilter(tab.id)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer transition-colors ${
                      statusFilter === tab.id
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            {loading ? (
              <div className="p-8 text-center text-xs text-slate-500">
                Loading sub-agents...
              </div>
            ) : filteredAgents.length === 0 ? (
              <div className="p-8 text-center space-y-3">
                <Bot className="w-8 h-8 text-slate-300 mx-auto" />
                <div className="space-y-1">
                  <p className="text-sm font-medium text-slate-800">No sub-agents running</p>
                  <p className="text-xs text-slate-500">
                    Create one here or type <code className="font-mono">!spawn &lt;task&gt;</code> in your connected Discord channel.
                  </p>
                </div>
                {!showCreateForm && (
                  <button
                    type="button"
                    onClick={() => setShowCreateForm(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Spawn Sub-Agent
                  </button>
                )}
              </div>
            ) : (
              <div className="divide-y divide-slate-100 max-h-[460px] overflow-y-auto">
                {filteredAgents.map((agent) => {
                  const isSelected = agent.id === selectedAgent?.id;
                  const meta = STATUS_META[agent.status] || STATUS_META.idle;
                  return (
                    <button
                      key={agent.id}
                      type="button"
                      onClick={() => setSelectedId(agent.id)}
                      className={`w-full text-left p-4 transition-colors cursor-pointer space-y-1.5 ${
                        isSelected ? 'bg-slate-100/90' : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-slate-900 truncate">
                          {agent.name}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1.5 text-xs font-medium shrink-0 ${meta.textClass}`}
                        >
                          <span className={`w-2 h-2 rounded-full ${meta.dotClass}`} />
                          {meta.label}
                        </span>
                      </div>
                      <p className="text-xs text-slate-600 truncate">{agent.role}</p>
                      <p className="text-xs text-slate-500 font-mono tabular-nums truncate">
                        Step {agent.stepCount}/{agent.maxSteps} · {agent.discordChannelLabel || '#unlinked'} · {agent.modelId.split('/').pop()}
                      </p>
                      {agent.status === 'waiting_input' && agent.pendingQuestion && (
                        <p className="text-xs text-amber-800 bg-amber-50/80 px-2.5 py-1.5 rounded-md line-clamp-2">
                          Asking: {agent.pendingQuestion.question}
                        </p>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* Live Discord Channel Activity Stream */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="p-4 border-b border-slate-200 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Radio className="w-4 h-4 text-indigo-600" />
                <h2 className="text-sm font-semibold text-slate-900">Discord Channel Stream</h2>
              </div>
              <span className="text-xs font-mono text-slate-500">
                {discordBridge.lastInboundAt ? formatTime(discordBridge.lastInboundAt) : 'Idle'}
              </span>
            </div>
            {discordBridge.recentChannelFeed.length === 0 ? (
              <div className="p-5 text-xs text-slate-500 leading-relaxed">
                {discordBridge.connected
                  ? `Listening on ${discordBridge.defaultChannelName || 'your Discord channel'}. Any message typed there appears here immediately and routes to the active sub-agent.`
                  : 'Connect your Discord Bot Token above to stream messages typed in Discord directly into Mission Control.'}
              </div>
            ) : (
              <div className="divide-y divide-slate-100 max-h-[260px] overflow-y-auto">
                {[...discordBridge.recentChannelFeed].reverse().map((item) => (
                  <div key={item.id} className="px-4 py-3 space-y-1">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-slate-800 truncate">
                        {item.author}
                      </span>
                      <span className="font-mono text-slate-400 tabular-nums shrink-0">
                        {formatTime(item.timestamp)}
                      </span>
                    </div>
                    <p className="text-xs text-slate-700 break-words">{item.content}</p>
                    {item.routedAgentName && (
                      <p className="text-[11px] text-indigo-700 font-medium">
                        Routed to {item.routedAgentName}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Right Detail Console */}
        <section className="lg:col-span-8 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
          {!selectedAgent ? (
            <div className="p-10 text-center space-y-3">
              <MessageSquare className="w-8 h-8 text-slate-300 mx-auto" />
              <p className="text-sm font-medium text-slate-800">
                Select or launch a background sub-agent
              </p>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Your sub-agent works autonomously in the background, posts updates and questions to Discord, and responds seamlessly whether you reply from Mission Control or Discord.
              </p>
              {onNavigateTab && (
                <button
                  type="button"
                  onClick={() => onNavigateTab('discord-cron')}
                  className="text-xs font-medium text-slate-700 underline hover:text-slate-900 cursor-pointer"
                >
                  Open Discord & Cron settings
                </button>
              )}
            </div>
          ) : (
            <>
              {/* Agent Console Header */}
              <div className="p-5 sm:p-6 border-b border-slate-200 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-lg font-bold text-slate-900 truncate">
                        {selectedAgent.name}
                      </h2>
                      <span className="text-xs text-slate-300">·</span>
                      <span
                        className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                          (STATUS_META[selectedAgent.status] || STATUS_META.idle).textClass
                        }`}
                      >
                        <span
                          className={`w-2 h-2 rounded-full ${
                            (STATUS_META[selectedAgent.status] || STATUS_META.idle).dotClass
                          }`}
                        />
                        {(STATUS_META[selectedAgent.status] || STATUS_META.idle).label}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600">
                      {selectedAgent.role} ·{' '}
                      <button
                        type="button"
                        onClick={() => handleCopy(selectedAgent.id, 'agentId')}
                        className="font-mono text-slate-800 hover:underline cursor-pointer inline-flex items-center gap-1"
                        title="Copy Sub-Agent ID"
                      >
                        {selectedAgent.id}
                        {copiedId === 'agentId' ? (
                          <Check className="w-3 h-3 text-emerald-600" />
                        ) : (
                          <Copy className="w-3 h-3 text-slate-400" />
                        )}
                      </button>
                    </p>
                    <p className="text-sm text-slate-700 pt-1 leading-relaxed">
                      {selectedAgent.objective}
                    </p>
                  </div>
                </div>

                {/* Metadata line (unboxed) */}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 font-mono tabular-nums">
                  <span>
                    {selectedAgent.providerId}/{selectedAgent.modelId}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    Step {selectedAgent.stepCount}/{selectedAgent.maxSteps}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>Every {selectedAgent.intervalSec}s</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    Discord:{' '}
                    {selectedAgent.discordChannelId || discordBridge.defaultChannelId
                      ? `${selectedAgent.discordChannelLabel} (Bot Two-Way)`
                      : selectedAgent.discordWebhookUrl
                      ? `${selectedAgent.discordChannelLabel} (Webhook Outbound)`
                      : 'Not linked'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>Last Run: {formatTime(selectedAgent.lastRunAt)}</span>
                </div>

                {/* Action Bar */}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void runAgentAction(selectedAgent.id, 'step')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-60 cursor-pointer"
                  >
                    <StepForward className="w-3.5 h-3.5" />
                    {busyAction === 'step' ? 'Running...' : 'Run Step'}
                  </button>

                  {selectedAgent.status === 'running' ? (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void runAgentAction(selectedAgent.id, 'pause')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
                    >
                      <Pause className="w-3.5 h-3.5" />
                      Pause
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busyAction !== null || selectedAgent.status === 'completed'}
                      onClick={() => void runAgentAction(selectedAgent.id, 'resume')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5" />
                      Resume
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handlePingDiscord(selectedAgent.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5 text-indigo-600" />
                    Post to Discord
                  </button>

                  <button
                    type="button"
                    onClick={() => setEditingDiscord((v) => !v)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    <Link2 className="w-3.5 h-3.5" />
                    Channel Link
                    {editingDiscord ? (
                      <ChevronUp className="w-3 h-3" />
                    ) : (
                      <ChevronDown className="w-3 h-3" />
                    )}
                  </button>

                  {selectedAgent.status !== 'completed' && (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void runAgentAction(selectedAgent.id, 'complete')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                      Complete
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void runAgentAction(selectedAgent.id, 'reset')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Reset
                  </button>

                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleDeleteAgent(selectedAgent.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-red-200 bg-white text-red-700 hover:bg-red-50 disabled:opacity-60 cursor-pointer ml-auto"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Delete
                  </button>
                </div>

                {/* Inline Discord Link Settings */}
                {editingDiscord && (
                  <div className="pt-4 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700">
                        Discord Channel
                      </span>
                      {discordBridge.availableChannels.length > 0 ? (
                        <select
                          value={editChannelId}
                          onChange={(e) => setEditChannelId(e.target.value)}
                          className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white text-slate-900"
                        >
                          <option value="">Use default channel</option>
                          {discordBridge.availableChannels.map((ch) => (
                            <option key={ch.id} value={ch.id}>
                              {ch.guildName} · #{ch.name}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type="text"
                          value={editChannelLabel}
                          onChange={(e) => setEditChannelLabel(e.target.value)}
                          placeholder="#mission-ops"
                          className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white text-slate-900"
                        />
                      )}
                    </label>
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700">
                        Webhook URL (optional fallback)
                      </span>
                      <input
                        type="url"
                        value={editWebhookUrl}
                        onChange={(e) => setEditWebhookUrl(e.target.value)}
                        placeholder="https://discord.com/api/webhooks/..."
                        className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-lg bg-white text-slate-900"
                      />
                    </label>
                    <div className="flex items-end gap-2">
                      <label className="block space-y-1 flex-1">
                        <span className="text-xs font-medium text-slate-700">@Mention User ID</span>
                        <input
                          type="text"
                          value={editMentionUserId}
                          onChange={(e) => setEditMentionUserId(e.target.value)}
                          placeholder="Optional Discord ID"
                          className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-lg bg-white text-slate-900"
                        />
                      </label>
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() =>
                          void runAgentAction(selectedAgent.id, 'update_discord', {
                            discordChannelId: editChannelId,
                            discordWebhookUrl: editWebhookUrl,
                            discordChannelLabel: editChannelLabel,
                            discordMentionUserId: editMentionUserId,
                          })
                        }
                        className="px-3.5 py-1.5 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 cursor-pointer shrink-0"
                      >
                        Save
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Active Question Prompt */}
              {selectedAgent.status === 'waiting_input' && selectedAgent.pendingQuestion && (
                <div className="px-5 sm:px-6 py-4 bg-amber-50/80 border-b border-amber-200 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-amber-900 uppercase tracking-wide">
                      Waiting For Your Reply (Here or in Discord)
                    </span>
                    <span className="text-xs font-mono text-amber-700">
                      {formatTime(selectedAgent.pendingQuestion.askedAt)}
                    </span>
                  </div>
                  <p className="text-sm font-medium text-slate-900 leading-relaxed">
                    {selectedAgent.pendingQuestion.question}
                  </p>
                  {selectedAgent.pendingQuestion.options.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2">
                      {selectedAgent.pendingQuestion.options.map((opt) => (
                        <button
                          key={opt}
                          type="button"
                          disabled={sendingReply}
                          onClick={() => void handleSendReply(opt)}
                          className="px-3 py-1.5 text-xs font-medium rounded-lg border border-amber-300 bg-white text-slate-900 hover:bg-amber-100 disabled:opacity-60 cursor-pointer transition-colors"
                        >
                          {opt}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Unified Conversation Thread */}
              <div className="flex-1 max-h-[460px] min-h-[280px] overflow-y-auto divide-y divide-slate-100">
                {selectedAgent.messages.map((msg) => {
                  const isUser = msg.sender === 'user';
                  const isDiscord = msg.sender === 'discord';
                  const isQuestion = msg.kind === 'question';
                  return (
                    <div
                      key={msg.id}
                      className={`px-5 sm:px-6 py-4 space-y-1.5 ${
                        isUser
                          ? 'bg-slate-50/80'
                          : isDiscord
                          ? 'bg-indigo-50/35'
                          : isQuestion
                          ? 'bg-amber-50/40'
                          : 'bg-white'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2 font-medium text-slate-800">
                          {isUser ? (
                            <User className="w-3.5 h-3.5 text-slate-600" />
                          ) : isDiscord ? (
                            <Radio className="w-3.5 h-3.5 text-indigo-600" />
                          ) : (
                            <Bot className="w-3.5 h-3.5 text-emerald-600" />
                          )}
                          <span>
                            {isUser
                              ? 'You (Mission Control)'
                              : isDiscord
                              ? 'Discord Message'
                              : msg.sender === 'system'
                              ? 'Mission System'
                              : selectedAgent.name}
                          </span>
                          <span className="text-slate-300">·</span>
                          <span className="text-slate-500 font-normal">
                            {msg.kind.replace('_', ' ')}
                          </span>
                          {msg.modelUsed && (
                            <>
                              <span className="text-slate-300">·</span>
                              <span className="font-mono text-slate-500 font-normal">
                                {msg.modelUsed}
                                {typeof msg.latencyMs === 'number' ? ` (${msg.latencyMs}ms)` : ''}
                              </span>
                            </>
                          )}
                        </div>
                        <span className="font-mono text-slate-400 tabular-nums">
                          {formatTime(msg.timestamp)}
                        </span>
                      </div>
                      <p className="text-sm text-slate-800 whitespace-pre-wrap leading-relaxed">
                        {msg.text}
                      </p>
                    </div>
                  );
                })}
                <div ref={threadEndRef} />
              </div>

              {/* Bottom Direct Input Composer */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSendReply(replyText);
                }}
                className="p-4 sm:p-5 bg-slate-50 border-t border-slate-200 space-y-2.5"
              >
                <div className="flex flex-col sm:flex-row gap-2.5">
                  <input
                    type="text"
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    placeholder="Send guidance or reply (mirrors to Discord & runs next step)..."
                    className="flex-1 px-3.5 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
                  />
                  <button
                    type="submit"
                    disabled={sendingReply || !replyText.trim()}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer shrink-0"
                  >
                    <Send className="w-3.5 h-3.5" />
                    {sendingReply ? 'Sending...' : 'Send'}
                  </button>
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-500">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={triggerNextStepOnReply}
                      onChange={(e) => setTriggerNextStepOnReply(e.target.checked)}
                      className="rounded border-slate-300 text-slate-900"
                    />
                    Run next step immediately & mirror reply to Discord
                  </label>
                  <span>
                    Or simply type directly in {selectedAgent.discordChannelLabel || 'Discord'} to reply
                  </span>
                </div>
              </form>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
