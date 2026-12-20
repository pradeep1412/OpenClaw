import { useState, useEffect } from 'react';
import {
  Bell,
  Clock,
  Play,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Copy,
  Check,
  ExternalLink,
  ShieldCheck,
  Send,
  RefreshCw,
  Terminal,
  FileCode2,
  Image as ImageIcon,
  Video,
  Calendar,
  Sparkles,
  Plus,
  Trash2,
  Download,
  MessageSquare,
  Bot,
  User,
  Radio,
} from 'lucide-react';
import type { InferenceProviderId, TunnelNode } from '../data/platforms';
import type { ScheduledTask } from '../../api/index';

interface DiscordCronManagerProps {
  primaryProvider: InferenceProviderId;
  primaryModel: string;
  colabTunnels: TunnelNode[];
  kaggleTunnels: TunnelNode[];
  onNavigateTab: (tab: 'overview' | 'sandbox' | 'configs' | 'tailmate') => void;
}

interface ChatMessage {
  id: string;
  sender: 'user' | 'bot';
  timestamp: string;
  text: string;
  type?: 'chat' | 'media' | 'task_scheduled';
  mediaType?: 'image' | 'video';
  mediaUrl?: string;
  task?: ScheduledTask;
  providerId?: string;
  modelId?: string;
  latencyMs?: number;
  discordDispatched?: boolean;
}

export function DiscordCronManager({
  primaryProvider,
  primaryModel,
  colabTunnels,
  kaggleTunnels,
  onNavigateTab,
}: DiscordCronManagerProps) {
  // Navigation inside Discord & Cron manager
  const [activeSection, setActiveSection] = useState<'simulator' | 'tasks' | 'webhook' | 'botcode'>('simulator');

  // Discord state
  const [webhookUrl, setWebhookUrl] = useState(() => {
    return localStorage.getItem('openclaw_discord_webhook') || '';
  });
  const [testingWebhook, setTestingWebhook] = useState(false);
  const [webhookTestStatus, setWebhookTestStatus] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  // Notification preferences
  const [notifyOnFailover, setNotifyOnFailover] = useState(true);
  const [notifyOnTunnelDrop, setNotifyOnTunnelDrop] = useState(true);
  const [notifyOnQuota, setNotifyOnQuota] = useState(true);

  // Discord Chat Simulator state
  const [inputMsg, setInputMsg] = useState('');
  const [sendingMsg, setSendingMsg] = useState(false);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([
    {
      id: 'msg-welcome',
      sender: 'bot',
      timestamp: new Date(Date.now() - 1000 * 60 * 5).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      text: 'Connected to OpenClaw Gateway. Ping me with prompts, request images (e.g. "generate image of..."), videos ("create video of..."), or schedule cron tasks ("schedule watchdog every 10m")!',
      type: 'chat',
      providerId: primaryProvider,
      modelId: primaryModel,
    },
  ]);

  // Scheduled Tasks state
  const [tasks, setTasks] = useState<ScheduledTask[]>([]);
  const [loadingTasks, setLoadingTasks] = useState(false);
  const [newTaskName, setNewTaskName] = useState('');
  const [newTaskSchedule, setNewTaskSchedule] = useState('10m');
  const [newTaskAction, setNewTaskAction] = useState<ScheduledTask['action']>('watchdog_ping');
  const [creatingTask, setCreatingTask] = useState(false);

  // Bot language tab
  const [botLanguage, setBotLanguage] = useState<'python' | 'node'>('python');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Cron state
  const [runningCron, setRunningCron] = useState(false);
  const [cronResult, setCronResult] = useState<{
    ok: boolean;
    executedAt: string;
    summary: string;
    colab?: { online: number; total: number };
    kaggle?: { online: number; total: number };
    autoHealed?: boolean;
    discordNotified?: boolean;
  } | null>(null);

  // In-browser runner
  const [browserCronActive, setBrowserCronActive] = useState(false);
  const [cronIntervalMins, setCronIntervalMins] = useState(5);
  const [lastBrowserRun, setLastBrowserRun] = useState<string | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem('openclaw_discord_webhook', webhookUrl);
    } catch {
      // Ignore
    }
  }, [webhookUrl]);

  // Fetch tasks on mount
  async function fetchTasks() {
    setLoadingTasks(true);
    try {
      const res = await fetch('/api/cron/tasks');
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.tasks)) setTasks(data.tasks);
      }
    } catch {
      // Ignore
    } finally {
      setLoadingTasks(false);
    }
  }

  useEffect(() => {
    void fetchTasks();
  }, []);

  // In-browser background interval
  useEffect(() => {
    if (!browserCronActive) return;
    const intervalMs = cronIntervalMins * 60 * 1000;
    const timer = setInterval(() => {
      void runWatchdogCron(false);
    }, intervalMs);
    return () => clearInterval(timer);
  }, [browserCronActive, cronIntervalMins, webhookUrl]);

  function copyText(text: string, key: string) {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  }

  async function handleSendMessage(preset?: string) {
    const textToSend = (preset || inputMsg).trim();
    if (!textToSend || sendingMsg) return;

    const userMsg: ChatMessage = {
      id: `usr-${Date.now()}`,
      sender: 'user',
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      text: textToSend,
    };
    setChatMessages((prev) => [...prev, userMsg]);
    setInputMsg('');
    setSendingMsg(true);

    try {
      const res = await fetch('/api/discord/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: textToSend,
          user: 'You (Discord)',
          webhookUrl: webhookUrl.trim() || undefined,
        }),
      });

      if (res.ok) {
        const data = await res.json();
        const botMsg: ChatMessage = {
          id: `bot-${Date.now()}`,
          sender: 'bot',
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          text: data.text || 'Request processed.',
          type: data.type,
          mediaType: data.mediaType,
          mediaUrl: data.mediaUrl,
          task: data.task,
          providerId: data.providerId,
          modelId: data.modelId,
          latencyMs: data.latencyMs,
          discordDispatched: data.discordDispatched,
        };
        setChatMessages((prev) => [...prev, botMsg]);
        if (data.type === 'task_scheduled') {
          void fetchTasks();
        }
      }
    } catch (err) {
      setChatMessages((prev) => [
        ...prev,
        {
          id: `bot-err-${Date.now()}`,
          sender: 'bot',
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          text: `⚠️ Gateway error: ${err instanceof Error ? err.message : 'Failed to reach OpenClaw'}`,
        },
      ]);
    } finally {
      setSendingMsg(false);
    }
  }

  async function testDiscordWebhook() {
    if (!webhookUrl.trim() || !webhookUrl.startsWith('https://discord.com/api/webhooks/')) {
      setWebhookTestStatus({
        ok: false,
        message: 'Enter a valid Discord Webhook URL starting with https://discord.com/api/webhooks/...',
      });
      return;
    }

    setTestingWebhook(true);
    setWebhookTestStatus(null);
    try {
      const res = await fetch('/api/discord/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ webhookUrl: webhookUrl.trim() }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        setWebhookTestStatus({
          ok: true,
          message: 'Success! A rich test embed was delivered to your Discord channel and recorded in TailMate.',
        });
      } else {
        setWebhookTestStatus({
          ok: false,
          message: data.error || `Discord API returned HTTP ${res.status}. Check webhook permissions.`,
        });
      }
    } catch (err) {
      setWebhookTestStatus({
        ok: false,
        message: err instanceof Error ? err.message : 'Network error testing webhook',
      });
    } finally {
      setTestingWebhook(false);
    }
  }

  async function runWatchdogCron(isManual = true) {
    if (isManual) setRunningCron(true);
    try {
      const res = await fetch('/api/cron/watchdog', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          webhookUrl: webhookUrl.trim() || undefined,
          notifyOnAlert: true,
        }),
      });
      const data = await res.json();
      setCronResult(data);
      setLastBrowserRun(new Date().toLocaleTimeString());
      void fetchTasks();
    } catch {
      // Handled gracefully
    } finally {
      if (isManual) setRunningCron(false);
    }
  }

  async function handleCreateTask(e: React.FormEvent) {
    e.preventDefault();
    if (!newTaskName.trim()) return;
    setCreatingTask(true);
    try {
      const res = await fetch('/api/cron/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newTaskName.trim(),
          scheduleValue: newTaskSchedule.trim() || '10m',
          action: newTaskAction,
          enabled: true,
        }),
      });
      if (res.ok) {
        setNewTaskName('');
        void fetchTasks();
      }
    } catch {
      // Ignore
    } finally {
      setCreatingTask(false);
    }
  }

  async function handleDeleteTask(id: string) {
    try {
      const res = await fetch(`/api/cron/tasks?id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        setTasks((prev) => prev.filter((t) => t.id !== id));
      }
    } catch {
      // Ignore
    }
  }

  async function handleRunTaskNow(id: string) {
    try {
      const res = await fetch('/api/cron/tasks/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      if (res.ok) {
        void fetchTasks();
      }
    } catch {
      // Ignore
    }
  }

  const vercelCronSnippet = JSON.stringify(
    {
      crons: [
        {
          path: '/api/cron/watchdog',
          schedule: '*/10 * * * *',
        },
      ],
    },
    null,
    2
  );

  const pythonBotCode = `# OpenClaw Discord Bot with Media & Cron (Python discord.py)
import discord
from discord.ext import commands
import aiohttp
import os

intents = discord.Intents.default()
intents.message_content = True
bot = commands.Bot(command_prefix="!", intents=intents)

# Your deployed OpenClaw gateway URL
GATEWAY_URL = "https://your-openclaw.vercel.app/api/discord/chat"
WEBHOOK_URL = os.getenv("DISCORD_WEBHOOK_URL", "")

@bot.event
async def on_ready():
    print(f"Logged in as {bot.user.name} — OpenClaw Gateway Connected!")

# 1. Mention listener: @OpenClaw <prompt>
@bot.event
async def on_message(message):
    if message.author.bot:
        return

    # Trigger on mention or prefix
    if bot.user.mentioned_in(message) or message.content.startswith("!openclaw "):
        clean_prompt = message.content.replace(f"<@{bot.user.id}>", "").replace("!openclaw ", "").strip()
        async with message.channel.typing():
            async with aiohttp.ClientSession() as session:
                payload = {
                    "message": clean_prompt,
                    "user": message.author.display_name,
                    "webhookUrl": WEBHOOK_URL
                }
                async with session.post(GATEWAY_URL, json=payload, timeout=50) as resp:
                    if resp.status == 200:
                        data = await resp.json()
                        # If image/video generation requested
                        if data.get("type") == "media":
                            embed = discord.Embed(
                                title=data.get("title", "Media Generated"),
                                description=f"Prompt: *{data.get('prompt')}*",
                                color=0x9333ea if data.get("mediaType") == "video" else 0x06b6d4
                            )
                            embed.set_image(url=data.get("mediaUrl"))
                            embed.set_footer(text="OpenClaw · Free Media Engine")
                            await message.reply(embed=embed)
                        # If cron task scheduled
                        elif data.get("type") == "task_scheduled":
                            task = data.get("task", {})
                            embed = discord.Embed(
                                title=f"📅 Task Scheduled: {task.get('name')}",
                                description=f"Condition: \`{task.get('scheduleValue')}\` | Action: \`{task.get('action')}\`",
                                color=0x10b981
                            )
                            await message.reply(embed=embed)
                        else:
                            # Standard LLM reply
                            text = data.get("text", "")
                            for chunk in [text[i:i+1900] for i in range(0, len(text), 1900)]:
                                await message.reply(chunk)
                    else:
                        await message.reply(f"⚠️ Gateway returned HTTP {resp.status}")

    await bot.process_commands(message)

bot.run(os.getenv("DISCORD_BOT_TOKEN"))`;

  const nodeBotCode = `// OpenClaw Discord Bot with Media & Cron (Node.js discord.js)
import { Client, GatewayIntentBits, EmbedBuilder } from 'discord.js';

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent]
});

const GATEWAY_URL = 'https://your-openclaw.vercel.app/api/discord/chat';

client.on('ready', () => {
  console.log(\`OpenClaw Discord Bot ready as \${client.user.tag}\`);
});

client.on('messageCreate', async (msg) => {
  if (msg.author.bot) return;

  const isMentioned = msg.mentions.has(client.user.id);
  const isPrefix = msg.content.startsWith('!openclaw ');

  if (isMentioned || isPrefix) {
    const prompt = msg.content.replace(new RegExp(\`<@!?\${client.user.id}>\`, 'g'), '').replace('!openclaw ', '').trim();
    await msg.channel.sendTyping();

    try {
      const res = await fetch(GATEWAY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: prompt, user: msg.author.username })
      });
      const data = await res.json();

      if (data.type === 'media') {
        const embed = new EmbedBuilder()
          .setTitle(data.title || 'Media Generated')
          .setDescription(\`Prompt: *\${data.prompt}*\`)
          .setImage(data.mediaUrl)
          .setColor(data.mediaType === 'video' ? 0x9333ea : 0x06b6d4);
        msg.reply({ embeds: [embed] });
      } else if (data.type === 'task_scheduled') {
        const embed = new EmbedBuilder()
          .setTitle(\`📅 Task Scheduled: \${data.task?.name}\`)
          .setDescription(\`Schedule Condition: \`\${data.task?.scheduleValue}\`\`)
          .setColor(0x10b981);
        msg.reply({ embeds: [embed] });
      } else {
        msg.reply((data.text || '').slice(0, 1950));
      }
    } catch (err) {
      msg.reply(\`⚠️ Error contacting OpenClaw: \${err.message}\`);
    }
  }
});

client.login(process.env.DISCORD_BOT_TOKEN);`;

  return (
    <div className="space-y-6">
      {/* Top Banner */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 shadow-sm">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <span className="p-1.5 bg-indigo-600 text-white rounded-lg">
                <Bell className="w-4 h-4" />
              </span>
              <h1 className="text-xl font-bold tracking-tight text-slate-900">
                Discord Channel Bot, Image/Video Media & Cron Scheduler
              </h1>
            </div>
            <p className="text-xs sm:text-sm text-slate-500">
              Ping the bot in Discord chat, ask for images and videos, schedule natural language cron jobs, and receive automated failover alerts.
            </p>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => onNavigateTab('tailmate')}
              className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 transition-colors flex items-center gap-1.5 cursor-pointer"
            >
              <Terminal className="w-3.5 h-3.5" />
              Inspect in TailMate
            </button>
            <button
              type="button"
              onClick={() => void runWatchdogCron(true)}
              disabled={runningCron}
              className="px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 hover:bg-slate-800 text-white transition-colors flex items-center gap-1.5 cursor-pointer shadow-sm"
            >
              <Play className={`w-3.5 h-3.5 ${runningCron ? 'animate-spin' : ''}`} />
              {runningCron ? 'Running Watchdog...' : 'Run Watchdog Now'}
            </button>
          </div>
        </div>

        {/* Sub-tab navigation */}
        <div className="flex flex-wrap items-center gap-2 pt-5 border-t border-slate-100 mt-5">
          <button
            type="button"
            onClick={() => setActiveSection('simulator')}
            className={`px-3.5 py-2 text-xs font-medium rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer ${
              activeSection === 'simulator'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-600 hover:text-slate-900'
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" />
            Discord Chat & Media Simulator
          </button>
          <button
            type="button"
            onClick={() => setActiveSection('tasks')}
            className={`px-3.5 py-2 text-xs font-medium rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer ${
              activeSection === 'tasks'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-600 hover:text-slate-900'
            }`}
          >
            <Calendar className="w-3.5 h-3.5" />
            Scheduled Cron Tasks ({tasks.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveSection('webhook')}
            className={`px-3.5 py-2 text-xs font-medium rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer ${
              activeSection === 'webhook'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-600 hover:text-slate-900'
            }`}
          >
            <Bell className="w-3.5 h-3.5" />
            Webhook Alerts Config
          </button>
          <button
            type="button"
            onClick={() => setActiveSection('botcode')}
            className={`px-3.5 py-2 text-xs font-medium rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer ${
              activeSection === 'botcode'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileCode2 className="w-3.5 h-3.5" />
            Discord Bot Scripts (Python / Node)
          </button>
        </div>
      </section>

      {/* SECTION 1: Discord Chat & Media Simulator */}
      {activeSection === 'simulator' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-8 bg-[#313338] text-slate-100 rounded-xl overflow-hidden shadow-xl border border-slate-800 flex flex-col h-[650px]">
            {/* Simulated Discord Channel Header */}
            <div className="px-5 py-3.5 bg-[#2b2d31] border-b border-[#1f2023] flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <span className="text-slate-400 font-bold text-lg">#</span>
                <div>
                  <h3 className="font-bold text-sm text-white">openclaw-chat-room</h3>
                  <p className="text-[11px] text-slate-400">Ping @OpenClaw or ask for images, videos, & scheduled tasks</p>
                </div>
              </div>

              <div className="flex items-center gap-2 text-xs text-slate-400 font-mono">
                <span className="w-2 h-2 rounded-full bg-emerald-400" />
                <span>Gateway Connected</span>
              </div>
            </div>

            {/* Chat Messages Body */}
            <div className="flex-1 p-5 overflow-y-auto space-y-4">
              {chatMessages.map((msg) => (
                <div key={msg.id} className="flex items-start gap-3 group">
                  <div
                    className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${
                      msg.sender === 'bot' ? 'bg-indigo-600 text-white' : 'bg-slate-600 text-slate-200'
                    }`}
                  >
                    {msg.sender === 'bot' ? <Bot className="w-5 h-5" /> : <User className="w-5 h-5" />}
                  </div>

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-1">
                      <span className="font-bold text-sm text-white">
                        {msg.sender === 'bot' ? 'OpenClaw Bot' : 'You (Discord User)'}
                      </span>
                      {msg.sender === 'bot' && (
                        <span className="text-[10px] px-1.5 py-0.2 rounded bg-[#5865F2] text-white font-bold">
                          BOT
                        </span>
                      )}
                      <span className="text-[11px] text-slate-400 font-mono">{msg.timestamp}</span>
                    </div>

                    <p className="text-sm text-slate-200 leading-relaxed whitespace-pre-wrap">{msg.text}</p>

                    {/* Media Render (Image or Video) */}
                    {msg.mediaUrl && (
                      <div className="mt-3 p-3 bg-[#2b2d31] rounded-xl border border-slate-700 max-w-lg space-y-2">
                        <div className="flex items-center justify-between text-xs text-slate-400">
                          <span className="flex items-center gap-1.5 text-indigo-400 font-medium">
                            {msg.mediaType === 'video' ? <Video className="w-4 h-4" /> : <ImageIcon className="w-4 h-4" />}
                            {msg.mediaType === 'video' ? 'Video Motion Generated' : 'Image Generated'}
                          </span>
                          <a
                            href={msg.mediaUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-xs text-indigo-400 hover:underline flex items-center gap-1"
                          >
                            Open Full Res <ExternalLink className="w-3 h-3" />
                          </a>
                        </div>
                        <img
                          src={msg.mediaUrl}
                          alt="Generated output"
                          className="w-full rounded-lg object-cover max-h-72 border border-slate-800"
                        />
                      </div>
                    )}

                    {/* Scheduled Task Card */}
                    {msg.task && (
                      <div className="mt-3 p-3 bg-[#2b2d31] rounded-xl border border-emerald-500/40 max-w-md space-y-1.5">
                        <div className="flex items-center gap-2 text-emerald-400 text-xs font-bold">
                          <Calendar className="w-4 h-4" />
                          <span>Task Registered: {msg.task.name}</span>
                        </div>
                        <p className="text-xs text-slate-300">
                          Schedule Condition: <code className="px-1.5 py-0.5 rounded bg-slate-900 font-mono text-emerald-300">{msg.task.scheduleValue}</code>
                        </p>
                        <p className="text-[11px] text-slate-400">Action: {msg.task.action}</p>
                      </div>
                    )}

                    {/* Metadata strip */}
                    {(msg.modelId || msg.latencyMs) && (
                      <div className="flex items-center gap-2 mt-1.5 text-[10px] text-slate-400 font-mono">
                        {msg.modelId && <span>Model: {msg.modelId}</span>}
                        {msg.latencyMs && <span>· {msg.latencyMs} ms</span>}
                        {msg.discordDispatched && <span className="text-indigo-400">· Sent to Discord Channel</span>}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {/* Input Bar */}
            <div className="p-4 bg-[#383a40] border-t border-[#1f2023] space-y-2">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSendMessage();
                }}
                className="flex items-center gap-2"
              >
                <input
                  type="text"
                  value={inputMsg}
                  onChange={(e) => setInputMsg(e.target.value)}
                  placeholder="Message #openclaw-chat-room (e.g. 'generate image of cybernetic lion', 'schedule watchdog every 10m')..."
                  className="flex-1 px-4 py-2.5 bg-[#313338] text-sm text-slate-100 rounded-lg placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
                <button
                  type="submit"
                  disabled={sendingMsg || !inputMsg.trim()}
                  className="px-4 py-2.5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
                >
                  <Send className={`w-3.5 h-3.5 ${sendingMsg ? 'animate-spin' : ''}`} />
                  {sendingMsg ? 'Generating...' : 'Send'}
                </button>
              </form>
            </div>
          </div>

          {/* Quick Prompts Panel */}
          <div className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-6 shadow-sm space-y-4">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-indigo-600" />
              Quick Discord Test Prompts
            </h3>
            <p className="text-xs text-slate-500">
              Click any prompt below to dispatch it into the simulator and see how OpenClaw parses intents:
            </p>

            <div className="space-y-2.5">
              <button
                type="button"
                onClick={() => handleSendMessage('generate an image of a neon cybernetic robot in 4k HDR')}
                className="w-full text-left p-3 rounded-lg border border-slate-200 hover:border-indigo-500 hover:bg-indigo-50/50 transition-all text-xs text-slate-700 cursor-pointer flex flex-col gap-1"
              >
                <span className="font-semibold text-indigo-700 flex items-center gap-1.5">
                  <ImageIcon className="w-3.5 h-3.5" />
                  Image Generation Request
                </span>
                <span className="text-slate-500">"generate an image of a neon cybernetic robot in 4k HDR"</span>
              </button>

              <button
                type="button"
                onClick={() => handleSendMessage('create a video animation of quantum data flow in server room')}
                className="w-full text-left p-3 rounded-lg border border-slate-200 hover:border-indigo-500 hover:bg-indigo-50/50 transition-all text-xs text-slate-700 cursor-pointer flex flex-col gap-1"
              >
                <span className="font-semibold text-purple-700 flex items-center gap-1.5">
                  <Video className="w-3.5 h-3.5" />
                  Video Generation Request
                </span>
                <span className="text-slate-500">"create a video animation of quantum data flow in server room"</span>
              </button>

              <button
                type="button"
                onClick={() => handleSendMessage('schedule watchdog to ping Colab tunnels every 15 minutes')}
                className="w-full text-left p-3 rounded-lg border border-slate-200 hover:border-indigo-500 hover:bg-indigo-50/50 transition-all text-xs text-slate-700 cursor-pointer flex flex-col gap-1"
              >
                <span className="font-semibold text-emerald-700 flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5" />
                  Cron Scheduling Request
                </span>
                <span className="text-slate-500">"schedule watchdog to ping Colab tunnels every 15 minutes"</span>
              </button>

              <button
                type="button"
                onClick={() => handleSendMessage('Explain the current primary model and failover cascade.')}
                className="w-full text-left p-3 rounded-lg border border-slate-200 hover:border-indigo-500 hover:bg-indigo-50/50 transition-all text-xs text-slate-700 cursor-pointer flex flex-col gap-1"
              >
                <span className="font-semibold text-slate-800 flex items-center gap-1.5">
                  <MessageSquare className="w-3.5 h-3.5" />
                  General LLM Chat
                </span>
                <span className="text-slate-500">"Explain the current primary model and failover cascade."</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* SECTION 2: Scheduled Cron Tasks Manager */}
      {activeSection === 'tasks' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-8 bg-white border border-slate-200 rounded-xl p-6 shadow-sm space-y-5">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <Calendar className="w-4 h-4 text-emerald-600" />
                <h3 className="font-bold text-slate-900 text-base">Active Scheduled Cron Tasks</h3>
              </div>
              <button
                type="button"
                onClick={fetchTasks}
                disabled={loadingTasks}
                className="text-xs text-slate-500 hover:text-slate-800 flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingTasks ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>

            <div className="divide-y divide-slate-100">
              {tasks.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-400">
                  No scheduled tasks currently. Ask in Discord chat (e.g. "schedule watchdog every 10m") or create one on the right.
                </div>
              ) : (
                tasks.map((task) => (
                  <div key={task.id} className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-xs text-slate-900">{task.name}</span>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-emerald-50 text-emerald-700 font-medium">
                          {task.scheduleValue}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500">
                        Action: <code className="font-mono text-slate-700">{task.action}</code> · Created by: {task.createdBy || 'User'}
                      </p>
                      {task.lastResult && (
                        <p className="text-[11px] text-teal-700 font-mono">Last Run: {task.lastResult}</p>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleRunTaskNow(task.id)}
                        className="px-2.5 py-1.5 text-xs font-medium rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 transition-colors cursor-pointer flex items-center gap-1"
                      >
                        <Play className="w-3 h-3" />
                        Run Now
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteTask(task.id)}
                        className="p-1.5 text-slate-400 hover:text-red-600 transition-colors cursor-pointer"
                        title="Delete task"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Add New Task Form */}
          <div className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-6 shadow-sm space-y-4">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Plus className="w-4 h-4 text-emerald-600" />
              Schedule New Task
            </h3>
            <form onSubmit={handleCreateTask} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Task Name</label>
                <input
                  type="text"
                  required
                  value={newTaskName}
                  onChange={(e) => setNewTaskName(e.target.value)}
                  placeholder="e.g. Ping Colab & Kaggle Tunnels"
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Schedule Interval / Condition</label>
                <input
                  type="text"
                  required
                  value={newTaskSchedule}
                  onChange={(e) => setNewTaskSchedule(e.target.value)}
                  placeholder="e.g. 10m, 1h, 00:00 UTC"
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-300 rounded-lg font-mono focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Action Type</label>
                <select
                  value={newTaskAction}
                  onChange={(e) => setNewTaskAction(e.target.value as ScheduledTask['action'])}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                >
                  <option value="watchdog_ping">Watchdog Ping (Colab/Kaggle Tunnels)</option>
                  <option value="sync_models">Auto-Discover Model Catalogs</option>
                  <option value="discord_reminder">Discord Channel Reminder Alert</option>
                </select>
              </div>

              <button
                type="submit"
                disabled={creatingTask}
                className="w-full py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-semibold transition-colors cursor-pointer shadow-sm"
              >
                {creatingTask ? 'Scheduling...' : 'Save Scheduled Task'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* SECTION 3: Webhook Alerts Config */}
      {activeSection === 'webhook' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
          <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-sm space-y-5">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-indigo-500" />
                <h2 className="text-base font-bold text-slate-900">Discord Alert Webhook</h2>
              </div>
              <a
                href="https://support.discord.com/hc/en-us/articles/228383668-Intro-to-Webhooks"
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs text-indigo-600 hover:text-indigo-800 flex items-center gap-1 font-medium"
              >
                How to create webhook <ExternalLink className="w-3 h-3" />
              </a>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Discord Channel Webhook URL
                </label>
                <div className="flex gap-2">
                  <input
                    type="url"
                    value={webhookUrl}
                    onChange={(e) => setWebhookUrl(e.target.value)}
                    placeholder="https://discord.com/api/webhooks/1234567890/abc..."
                    className="flex-1 px-3 py-2 text-xs bg-slate-50 border border-slate-300 rounded-lg font-mono focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white"
                  />
                  <button
                    type="button"
                    onClick={testDiscordWebhook}
                    disabled={testingWebhook || !webhookUrl.trim()}
                    className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-50 transition-colors flex items-center gap-1.5 cursor-pointer shrink-0 shadow-sm"
                  >
                    <Send className={`w-3.5 h-3.5 ${testingWebhook ? 'animate-spin' : ''}`} />
                    {testingWebhook ? 'Sending...' : 'Test Alert'}
                  </button>
                </div>
              </div>

              {webhookTestStatus && (
                <div
                  className={`p-3 rounded-lg text-xs flex items-start gap-2 ${
                    webhookTestStatus.ok
                      ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                      : 'bg-red-50 text-red-800 border border-red-200'
                  }`}
                >
                  {webhookTestStatus.ok ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  )}
                  <span>{webhookTestStatus.message}</span>
                </div>
              )}
            </div>

            <div className="space-y-2 pt-2 border-t border-slate-100">
              <span className="block text-xs font-semibold text-slate-700 mb-2">Automated Alert Triggers:</span>
              <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={notifyOnFailover}
                  onChange={(e) => setNotifyOnFailover(e.target.checked)}
                  className="rounded text-indigo-600 focus:ring-indigo-500"
                />
                <span>Notify when primary model encounters 429/timeout and executes automatic failover</span>
              </label>
              <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={notifyOnTunnelDrop}
                  onChange={(e) => setNotifyOnTunnelDrop(e.target.checked)}
                  className="rounded text-indigo-600 focus:ring-indigo-500"
                />
                <span>Notify when a connected Google Colab or Kaggle tunnel goes offline</span>
              </label>
              <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={notifyOnQuota}
                  onChange={(e) => setNotifyOnQuota(e.target.checked)}
                  className="rounded text-indigo-600 focus:ring-indigo-500"
                />
                <span>Notify when monthly/daily platform quotas exceed 85% capacity</span>
              </label>
            </div>
          </div>

          {/* Vercel Cron Config Card */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-sm space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Vercel Cron Configuration</h3>
                <p className="text-xs text-slate-500">Add to <code>vercel.json</code> to trigger automated watchdog runs.</p>
              </div>

              <button
                type="button"
                onClick={() => copyText(vercelCronSnippet, 'cron')}
                className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-white text-xs font-medium rounded-md flex items-center gap-1 transition-colors cursor-pointer"
              >
                {copiedKey === 'cron' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedKey === 'cron' ? 'Copied' : 'Copy'}</span>
              </button>
            </div>

            <pre className="p-3.5 bg-slate-950 border border-slate-800 rounded-xl text-xs font-mono text-emerald-400 overflow-x-auto">
              {vercelCronSnippet}
            </pre>
          </div>
        </div>
      )}

      {/* SECTION 4: Discord Bot Scripts */}
      {activeSection === 'botcode' && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-sm space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-base font-bold text-slate-900">OpenClaw Discord Bot Code (Complete)</h3>
              <p className="text-xs text-slate-500">
                Supports mentions (@bot ...), image generation, video clip creation, and natural language cron task scheduling.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-lg">
                <button
                  type="button"
                  onClick={() => setBotLanguage('python')}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                    botLanguage === 'python' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                  }`}
                >
                  Python (discord.py)
                </button>
                <button
                  type="button"
                  onClick={() => setBotLanguage('node')}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                    botLanguage === 'node' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                  }`}
                >
                  Node.js (discord.js)
                </button>
              </div>

              <button
                type="button"
                onClick={() => copyText(botLanguage === 'python' ? pythonBotCode : nodeBotCode, 'bot')}
                className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium rounded-lg flex items-center gap-1.5 transition-colors cursor-pointer shadow-sm"
              >
                {copiedKey === 'bot' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedKey === 'bot' ? 'Copied Code' : 'Copy Script'}</span>
              </button>
            </div>
          </div>

          <pre className="p-4 bg-slate-950 border border-slate-800 rounded-xl text-xs font-mono text-purple-200 overflow-x-auto max-h-[500px]">
            {botLanguage === 'python' ? pythonBotCode : nodeBotCode}
          </pre>
        </div>
      )}
    </div>
  );
}
