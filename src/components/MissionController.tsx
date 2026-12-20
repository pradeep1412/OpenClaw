import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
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
  User,
} from 'lucide-react';
import type { InferenceProviderId, ModelSpec } from '../data/platforms';
import type { MissionAgent, MissionInputMode, MissionStatus } from '../../api/index';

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
    role: 'Deep Research & Decision Analyst',
    objective:
      'Break down the topic into clear findings, verify trade-offs step-by-step, and ask for operator direction before finalizing recommendations.',
    intervalSec: 30,
    maxSteps: 6,
    inputMode: 'auto',
  },
  {
    id: 'ops',
    label: 'Infra Watchdog',
    name: 'Gateway Ops Watchdog',
    role: 'Background Quota & Endpoint Monitor',
    objective:
      'Continuously review API failover health, latency patterns, and potential bottlenecks, alerting Discord whenever human approval is needed.',
    intervalSec: 60,
    maxSteps: 10,
    inputMode: 'auto',
  },
  {
    id: 'auditor',
    label: 'Code Auditor',
    name: 'PR & Architecture Auditor',
    role: 'Interactive Code Review Sub-Agent',
    objective:
      'Inspect technical assumptions, propose one concrete improvement per step, and ask the operator to approve or redirect after each step.',
    intervalSec: 30,
    maxSteps: 5,
    inputMode: 'every_step',
  },
  {
    id: 'digest',
    label: 'Discord Digest',
    name: 'Discord Ops Reporter',
    role: 'Autonomous Channel Summarizer',
    objective:
      'Draft structured progress updates and action checklists ready to post directly to the linked Discord channel.',
    intervalSec: 120,
    maxSteps: 5,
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
    label: 'Needs Input',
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
  const [loading, setLoading] = useState(true);
  const [ticking, setTicking] = useState(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<'all' | 'running' | 'waiting_input' | 'paused'>('all');

  // Create Sub-Agent drawer
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [nameInput, setNameInput] = useState('Research Brief Agent');
  const [roleInput, setRoleInput] = useState('Background Decision & Research Sub-Agent');
  const [objectiveInput, setObjectiveInput] = useState('');
  const [modelSelection, setModelSelection] = useState(`${primaryProvider}::${primaryModel}`);
  const [intervalSec, setIntervalSec] = useState(30);
  const [maxSteps, setMaxSteps] = useState(8);
  const [inputMode, setInputMode] = useState<MissionInputMode>('auto');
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
  const [editWebhookUrl, setEditWebhookUrl] = useState('');
  const [editChannelLabel, setEditChannelLabel] = useState('#mission-ops');
  const [editMentionUserId, setEditMentionUserId] = useState('');

  // Collapsible Discord Two-Way Bot Bridge snippet
  const [showDiscordRelay, setShowDiscordRelay] = useState(false);
  const [relayLang, setRelayLang] = useState<'python' | 'node'>('python');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const threadEndRef = useRef<HTMLDivElement | null>(null);

  // Keep default model dropdown synchronized if user has not manually picked another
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
      };
      const list = Array.isArray(data.agents) ? data.agents : [];
      setAgents(list);
      if (data.summary) setSummary(data.summary);
      if (typeof data.serverRunnerActive === 'boolean') {
        setServerRunnerActive(data.serverRunnerActive);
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
  }, []);

  // Poll live status every 5s
  useEffect(() => {
    const id = window.setInterval(() => {
      void fetchMissions(true);
    }, 5000);
    return () => window.clearInterval(id);
  }, []);

  // Drive background ticks from browser too (ensures Vercel serverless deployments also advance smoothly)
  const hasRunningAgents = agents.some((a) => a.status === 'running');
  useEffect(() => {
    if (!hasRunningAgents) return;
    const id = window.setInterval(() => {
      void fetch('/api/missions/tick', { method: 'POST' }).then(() => {
        void fetchMissions(true);
      });
    }, 10000);
    return () => window.clearInterval(id);
  }, [hasRunningAgents]);

  const filteredAgents = useMemo(() => {
    if (statusFilter === 'all') return agents;
    return agents.filter((a) => a.status === statusFilter);
  }, [agents, statusFilter]);

  const selectedAgent = useMemo(
    () => agents.find((a) => a.id === selectedId) || null,
    [agents, selectedId]
  );

  // Sync Discord edit inputs when switching selected agent
  useEffect(() => {
    if (!selectedAgent) {
      setEditingDiscord(false);
      return;
    }
    setEditWebhookUrl(selectedAgent.discordWebhookUrl || '');
    setEditChannelLabel(selectedAgent.discordChannelLabel || '#mission-ops');
    setEditMentionUserId(selectedAgent.discordMentionUserId || '');
  }, [selectedAgent?.id]);

  // Auto-scroll communication thread on new messages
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
          discordChannelLabel: discordChannelLabel.trim() || '#mission-ops',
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
        text: `Sub-agent "${data.agent.name}" created${autoStart ? ' and started in background' : ''}.`,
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
          text: data.error || 'Discord webhook not configured or failed.',
        });
      } else {
        setActionNotice({ ok: true, text: 'Sent status update to Discord webhook.' });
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
            ? 'Input delivered, synced to Discord, and next step executed.'
            : 'Input delivered to sub-agent.',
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
            ? `Executed background step for ${data.steppedIds.length} due sub-agent(s).`
            : 'Checked background queue — no sub-agents due right now.',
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

  const originUrl = typeof window !== 'undefined' ? window.location.origin : 'https://your-app.vercel.app';

  const pythonRelaySnippet = `import os, discord, requests

GATEWAY_URL = "${originUrl}/api/discord/chat"
intents = discord.Intents.default()
intents.message_content = True
client = discord.Client(intents=intents)

@client.event
async def on_message(message):
    if message.author == client.user:
        return
    txt = message.content.strip()
    is_reply = txt.lower().startswith("!reply") or txt.lower().startswith("input:")
    is_ping = client.user in message.mentions
    if is_reply or is_ping:
        clean = txt.replace(f"<@{client.user.id}>", "").strip()
        async with message.channel.typing():
            res = requests.post(
                GATEWAY_URL,
                json={"message": clean, "user": str(message.author), "webhookUrl": os.getenv("DISCORD_WEBHOOK_URL", "")},
                timeout=35,
            ).json()
        await message.reply((res.get("text") or res.get("error") or "Delivered to sub-agent.")[:1900])

client.run(os.environ["DISCORD_BOT_TOKEN"])`;

  const nodeRelaySnippet = `import { Client, GatewayIntentBits } from 'discord.js';

const GATEWAY_URL = '${originUrl}/api/discord/chat';
const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
});

client.on('messageCreate', async (msg) => {
  if (msg.author.bot) return;
  const txt = msg.content.trim();
  const isReply = /^!reply\\b|^input:/i.test(txt);
  const isPing = msg.mentions.has(client.user);
  if (!isReply && !isPing) return;

  const clean = txt.replace(new RegExp(\`<@!?\${client.user.id}>\`, 'g'), '').trim();
  const r = await fetch(GATEWAY_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: clean,
      user: msg.author.username,
      webhookUrl: process.env.DISCORD_WEBHOOK_URL || '',
    }),
  });
  const data = await r.json();
  await msg.reply(String(data.text || data.error || 'Delivered to sub-agent.').slice(0, 1900));
});

client.login(process.env.DISCORD_BOT_TOKEN);`;

  return (
    <div className="space-y-6">
      {/* Top Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <h1 className="text-xl font-bold tracking-tight text-slate-900">
              Mission Controller
            </h1>
            <span className="text-xs text-slate-400" aria-hidden="true">
              ·
            </span>
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600">
              <span
                className={`w-2 h-2 rounded-full ${
                  serverRunnerActive ? 'bg-emerald-500' : 'bg-sky-500'
                }`}
              />
              {serverRunnerActive ? 'Background Server Loop Active' : 'Vercel Auto-Tick Bridge'}
            </span>
          </div>
          <p className="text-sm text-slate-600">
            Spawn autonomous sub-agents that run in the background, stream updates to Discord, and pause directly for your input.
          </p>
          <p className="text-xs text-slate-500 font-mono tabular-nums pt-0.5">
            {summary.total} sub-agents · {summary.running} running · {summary.waitingInput} waiting for input · {summary.discordLinked} Discord-linked
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => void handleManualTick()}
            disabled={ticking}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-60 transition-colors cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${ticking ? 'animate-spin' : ''}`} />
            {ticking ? 'Ticking...' : 'Run Tick'}
          </button>
          <button
            type="button"
            onClick={() => setShowDiscordRelay((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Radio className="w-3.5 h-3.5 text-indigo-600" />
            Discord Reply Bridge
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

      {/* Collapsible Two-Way Discord Bot Bridge */}
      {showDiscordRelay && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Two-Way Discord Reply Relay
              </h2>
              <p className="text-xs text-slate-600 mt-0.5">
                Sub-agents push outputs and questions via Discord Webhooks immediately. To reply back directly from a Discord channel using{' '}
                <code className="font-mono text-slate-800">!reply &lt;agentId&gt; &lt;message&gt;</code> or{' '}
                <code className="font-mono text-slate-800">input: &lt;message&gt;</code>, run this lightweight listener pointing to{' '}
                <code className="font-mono text-slate-800">/api/discord/chat</code>.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setRelayLang('python')}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg border cursor-pointer ${
                  relayLang === 'python'
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'
                }`}
              >
                Python
              </button>
              <button
                type="button"
                onClick={() => setRelayLang('node')}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg border cursor-pointer ${
                  relayLang === 'node'
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'
                }`}
              >
                Node.js
              </button>
              <button
                type="button"
                onClick={() =>
                  handleCopy(
                    relayLang === 'python' ? pythonRelaySnippet : nodeRelaySnippet,
                    'relay'
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                {copiedId === 'relay' ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    Copy
                  </>
                )}
              </button>
            </div>
          </div>
          <pre className="p-4 rounded-lg bg-slate-950 text-slate-100 text-xs font-mono overflow-x-auto leading-relaxed">
            {relayLang === 'python' ? pythonRelaySnippet : nodeRelaySnippet}
          </pre>
        </div>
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
                Launch Background Sub-Agent
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Configure role, autonomous run interval, human-input checkpoints, and Discord channel alerts.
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
                placeholder="e.g. Gateway Ops Analyst"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
              />
            </label>
          </div>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">
              Mission Objective <span className="text-red-600">*</span>
            </span>
            <textarea
              rows={3}
              value={objectiveInput}
              onChange={(e) => setObjectiveInput(e.target.value)}
              placeholder="Describe what this sub-agent should investigate, monitor, or build in the background and when it should ask you for input..."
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
              <span className="text-xs font-medium text-slate-700">Human Input Cadence</span>
              <select
                value={inputMode}
                onChange={(e) => setInputMode(e.target.value as MissionInputMode)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
              >
                <option value="auto">Ask when input needed</option>
                <option value="every_step">Ask after every step</option>
                <option value="autonomous">Autonomous until done</option>
              </select>
            </label>
          </div>

          <div className="pt-2 border-t border-slate-100 grid grid-cols-1 md:grid-cols-3 gap-4">
            <label className="block space-y-1.5 md:col-span-1">
              <span className="text-xs font-medium text-slate-700">Discord Channel Label</span>
              <input
                type="text"
                value={discordChannelLabel}
                onChange={(e) => setDiscordChannelLabel(e.target.value)}
                placeholder="#mission-ops"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
              />
            </label>

            <label className="block space-y-1.5 md:col-span-1">
              <span className="text-xs font-medium text-slate-700">
                Discord Webhook URL (optional)
              </span>
              <input
                type="url"
                value={discordWebhookUrl}
                onChange={(e) => setDiscordWebhookUrl(e.target.value)}
                placeholder="https://discord.com/api/webhooks/..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-slate-900/15"
              />
            </label>

            <label className="block space-y-1.5 md:col-span-1">
              <span className="text-xs font-medium text-slate-700">
                Discord User ID to @mention (optional)
              </span>
              <input
                type="text"
                value={discordMentionUserId}
                onChange={(e) => setDiscordMentionUserId(e.target.value)}
                placeholder="e.g. 123456789012345678"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-slate-900/15"
              />
            </label>
          </div>

          {formError && (
            <p className="text-xs text-red-700 font-medium">{formError}</p>
          )}

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2">
            <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={autoStart}
                onChange={(e) => setAutoStart(e.target.checked)}
                className="rounded border-slate-300 text-slate-900 focus:ring-slate-900"
              />
              Start running step 1 in background immediately after creation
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
                {creating ? 'Launching...' : 'Launch Sub-Agent'}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Main Split Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Rail: Sub-Agent Roster */}
        <section className="lg:col-span-4 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-200 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">Sub-Agents</h2>
              <span className="text-xs font-mono tabular-nums text-slate-500">
                {filteredAgents.length} shown
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'running', label: 'Running' },
                  { id: 'waiting_input', label: 'Needs Input' },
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
                <p className="text-sm font-medium text-slate-800">No sub-agents yet</p>
                <p className="text-xs text-slate-500">
                  Launch a background sub-agent to execute multi-step tasks and ping Discord whenever it needs your input.
                </p>
              </div>
              {!showCreateForm && (
                <button
                  type="button"
                  onClick={() => setShowCreateForm(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Create First Sub-Agent
                </button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-slate-100 max-h-[680px] overflow-y-auto">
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
                      <span className={`inline-flex items-center gap-1.5 text-xs font-medium shrink-0 ${meta.textClass}`}>
                        <span className={`w-2 h-2 rounded-full ${meta.dotClass}`} />
                        {meta.label}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 truncate">{agent.role}</p>
                    <p className="text-xs text-slate-500 font-mono tabular-nums truncate">
                      Step {agent.stepCount}/{agent.maxSteps} · {agent.discordWebhookUrl ? agent.discordChannelLabel : 'No Discord'} · {agent.modelId.split('/').pop()}
                    </p>
                    {agent.status === 'waiting_input' && agent.pendingQuestion && (
                      <p className="text-xs text-amber-800 bg-amber-50/80 px-2.5 py-1.5 rounded-md line-clamp-2">
                        Awaiting reply: {agent.pendingQuestion.question}
                      </p>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* Right Detail Console */}
        <section className="lg:col-span-8 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
          {!selectedAgent ? (
            <div className="p-10 text-center space-y-3">
              <MessageSquare className="w-8 h-8 text-slate-300 mx-auto" />
              <p className="text-sm font-medium text-slate-800">
                Select or launch a background sub-agent
              </p>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Each sub-agent runs autonomously on its configured cadence, posts progress and questions to your Discord webhook, and accepts replies directly from here or Discord.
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
                      <span className="text-xs text-slate-400">·</span>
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
                      {selectedAgent.role} · ID{' '}
                      <button
                        type="button"
                        onClick={() => handleCopy(selectedAgent.id, 'agentId')}
                        className="font-mono text-slate-800 hover:underline cursor-pointer"
                        title="Copy Sub-Agent ID for Discord !reply command"
                      >
                        {selectedAgent.id}
                        {copiedId === 'agentId' ? ' (copied)' : ''}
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
                    Model: {selectedAgent.providerId}/{selectedAgent.modelId}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    Steps: {selectedAgent.stepCount}/{selectedAgent.maxSteps}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>Every {selectedAgent.intervalSec}s</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    Discord:{' '}
                    {selectedAgent.discordWebhookUrl
                      ? `${selectedAgent.discordChannelLabel} (Linked)`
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
                    {busyAction === 'step' ? 'Running Step...' : 'Run Step Now'}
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
                    Ping Discord
                  </button>

                  <button
                    type="button"
                    onClick={() => setEditingDiscord((v) => !v)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    <Link2 className="w-3.5 h-3.5" />
                    Discord Link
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
                      <span className="text-xs font-medium text-slate-700">Discord Webhook URL</span>
                      <input
                        type="url"
                        value={editWebhookUrl}
                        onChange={(e) => setEditWebhookUrl(e.target.value)}
                        placeholder="https://discord.com/api/webhooks/..."
                        className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-lg bg-white text-slate-900"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700">Channel Label</span>
                      <input
                        type="text"
                        value={editChannelLabel}
                        onChange={(e) => setEditChannelLabel(e.target.value)}
                        placeholder="#mission-ops"
                        className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white text-slate-900"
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
                            discordWebhookUrl: editWebhookUrl,
                            discordChannelLabel: editChannelLabel,
                            discordMentionUserId: editMentionUserId,
                          })
                        }
                        className="px-3.5 py-1.5 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 cursor-pointer shrink-0"
                      >
                        Save Link
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Active Pending Question Banner (Sub-Agent Asking Operator for Input) */}
              {selectedAgent.status === 'waiting_input' && selectedAgent.pendingQuestion && (
                <div className="px-5 sm:px-6 py-4 bg-amber-50/80 border-b border-amber-200 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-amber-900 uppercase tracking-wide">
                      Sub-Agent Needs Your Input
                    </span>
                    <span className="text-xs font-mono text-amber-700">
                      Asked at {formatTime(selectedAgent.pendingQuestion.askedAt)}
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

              {/* Direct Communication & Execution Thread */}
              <div className="flex-1 max-h-[420px] min-h-[260px] overflow-y-auto divide-y divide-slate-100">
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
                              ? 'You (Operator)'
                              : isDiscord
                              ? 'Discord Bridge'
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
                    placeholder={
                      selectedAgent.status === 'waiting_input'
                        ? 'Answer the sub-agent question or send new instructions...'
                        : 'Send direct guidance or input to this background sub-agent...'
                    }
                    className="flex-1 px-3.5 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
                  />
                  <button
                    type="submit"
                    disabled={sendingReply || !replyText.trim()}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer shrink-0"
                  >
                    <Send className="w-3.5 h-3.5" />
                    {sendingReply ? 'Sending...' : 'Send Input'}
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
                    Run next background step immediately on send (and mirror to Discord)
                  </label>
                  <span className="font-mono text-slate-600 truncate">
                    Discord reply: !reply {selectedAgent.id} &lt;message&gt;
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
