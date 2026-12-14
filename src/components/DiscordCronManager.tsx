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
  Sliders,
  Terminal,
  FileCode2,
  CheckCheck,
} from 'lucide-react';
import type { InferenceProviderId, ModelSpec, TunnelNode } from '../data/platforms';

interface DiscordCronManagerProps {
  primaryProvider: InferenceProviderId;
  primaryModel: string;
  colabTunnels: TunnelNode[];
  kaggleTunnels: TunnelNode[];
  onNavigateTab: (tab: 'overview' | 'sandbox' | 'configs' | 'tailmate') => void;
}

export function DiscordCronManager({
  primaryProvider,
  primaryModel,
  colabTunnels,
  kaggleTunnels,
  onNavigateTab,
}: DiscordCronManagerProps) {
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
    } catch {
      // Handled gracefully
    } finally {
      if (isManual) setRunningCron(false);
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

  const pythonBotCode = `# OpenClaw Discord Bot (Python discord.py)
import discord
from discord.ext import commands
import aiohttp
import os

intents = discord.Intents.default()
intents.message_content = True
bot = commands.Bot(command_prefix="!", intents=intents)

OPENCLAW_GATEWAY = "https://your-openclaw.vercel.app/api/openclaw/v1/chat/completions"
# Or use custom secret if configured:
# HEADERS = {"Authorization": f"Bearer {os.getenv('OPENCLAW_GATEWAY_SECRET')}"}

@bot.event
async def on_ready():
    print(f"Logged in as {bot.user.name} with OpenClaw Gateway Connected!")

@bot.command(name="ask")
async def ask_openclaw(ctx, *, prompt: str):
    async with ctx.typing():
        payload = {
            "messages": [
                {"role": "system", "content": "You are OpenClaw running in a Discord server."},
                {"role": "user", "content": prompt}
            ],
            "max_tokens": 800,
            "temperature": 0.3
        }
        async with aiohttp.ClientSession() as session:
            async with session.post(OPENCLAW_GATEWAY, json=payload, timeout=50) as resp:
                if resp.status == 200:
                    data = await resp.json()
                    answer = data["choices"][0]["message"]["content"]
                    # Split if exceeding Discord 2000 char limit
                    for chunk in [answer[i:i+1900] for i in range(0, len(answer), 1900)]:
                        await ctx.reply(chunk)
                else:
                    await ctx.reply(f"⚠️ Gateway returned HTTP {resp.status}")

bot.run(os.getenv("DISCORD_BOT_TOKEN"))`;

  const nodeBotCode = `// OpenClaw Discord Bot (Node.js discord.js)
import { Client, GatewayIntentBits } from 'discord.js';

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent]
});

const GATEWAY_URL = 'https://your-openclaw.vercel.app/api/openclaw/v1/chat/completions';

client.on('ready', () => {
  console.log(\`OpenClaw Discord Bot ready as \${client.user.tag}\`);
});

client.on('messageCreate', async (msg) => {
  if (msg.author.bot || !msg.content.startsWith('!ask ')) return;

  const prompt = msg.content.slice(5).trim();
  await msg.channel.sendTyping();

  try {
    const res = await fetch(GATEWAY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [{ role: 'user', content: prompt }],
        max_tokens: 800
      })
    });
    const data = await res.json();
    const replyText = data.choices[0].message.content;
    msg.reply(replyText.slice(0, 1950));
  } catch (err) {
    msg.reply(\`⚠️ Error contacting OpenClaw: \${err.message}\`);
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
                Discord Hub & Automated Cron Watchdog
              </h1>
            </div>
            <p className="text-xs sm:text-sm text-slate-500">
              Receive instant Discord alerts on model failovers or tunnel drops, run health cron heartbeats, and deploy OpenClaw Discord bots.
            </p>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => onNavigateTab('tailmate')}
              className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 transition-colors flex items-center gap-1.5 cursor-pointer"
            >
              <Terminal className="w-3.5 h-3.5" />
              View in TailMate Logs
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
      </section>

      {/* Main Grid: Discord on Left, Cron on Right */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        {/* Left Column: Discord Webhook & Bot Integration */}
        <div className="space-y-6">
          {/* Discord Webhook Setup Card */}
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

            {/* Notification triggers */}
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

          {/* Discord Bot Code Generator */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-sm space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Connect OpenClaw as a Discord Bot</h3>
                <p className="text-xs text-slate-500">Run a Discord bot powered by your OpenClaw Vercel gateway.</p>
              </div>

              <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-lg">
                <button
                  type="button"
                  onClick={() => setBotLanguage('python')}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                    botLanguage === 'python' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                  }`}
                >
                  Python
                </button>
                <button
                  type="button"
                  onClick={() => setBotLanguage('node')}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                    botLanguage === 'node' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                  }`}
                >
                  Node.js
                </button>
              </div>
            </div>

            <div className="relative">
              <button
                type="button"
                onClick={() => copyText(botLanguage === 'python' ? pythonBotCode : nodeBotCode, 'bot')}
                className="absolute right-3 top-3 px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-white text-xs font-medium rounded-md flex items-center gap-1 transition-colors cursor-pointer z-10"
              >
                {copiedKey === 'bot' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedKey === 'bot' ? 'Copied' : 'Copy Code'}</span>
              </button>
              <pre className="p-4 bg-slate-950 border border-slate-800 rounded-xl text-xs font-mono text-purple-200 overflow-x-auto max-h-72">
                {botLanguage === 'python' ? pythonBotCode : nodeBotCode}
              </pre>
            </div>
          </div>
        </div>

        {/* Right Column: Cron Watchdog Manager */}
        <div className="space-y-6">
          {/* Cron Heartbeat & Runner Card */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-sm space-y-5">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-teal-600" />
                <h2 className="text-base font-bold text-slate-900">Watchdog Cron Schedules</h2>
              </div>
              <span className="text-xs px-2 py-0.5 rounded bg-slate-100 text-slate-600 font-mono">
                /api/cron/watchdog
              </span>
            </div>

            {/* In-Browser Background Ticker */}
            <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <span className="font-semibold text-xs text-slate-900 block">In-Browser Active Heartbeat</span>
                <p className="text-xs text-slate-500">
                  Runs watchdog pings in the background while this tab is open.
                </p>
                {lastBrowserRun && (
                  <span className="text-[11px] text-teal-700 font-mono">Last run: {lastBrowserRun}</span>
                )}
              </div>

              <div className="flex items-center gap-2">
                <select
                  value={cronIntervalMins}
                  onChange={(e) => setCronIntervalMins(Number(e.target.value))}
                  className="px-2 py-1 text-xs bg-white border border-slate-300 rounded-md font-mono"
                >
                  <option value={1}>Every 1 min</option>
                  <option value={5}>Every 5 min</option>
                  <option value={15}>Every 15 min</option>
                </select>

                <button
                  type="button"
                  onClick={() => setBrowserCronActive(!browserCronActive)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                    browserCronActive
                      ? 'bg-teal-600 border-teal-600 text-white'
                      : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {browserCronActive ? 'Active' : 'Disabled'}
                </button>
              </div>
            </div>

            {/* Live Cron Result Display */}
            {cronResult && (
              <div className="p-4 bg-slate-900 border border-slate-800 rounded-xl text-xs font-mono space-y-2 text-slate-200">
                <div className="flex items-center justify-between text-slate-400">
                  <span className="font-bold text-emerald-400">Watchdog Execution Result:</span>
                  <span>{new Date(cronResult.executedAt).toLocaleTimeString()}</span>
                </div>
                <p>{cronResult.summary}</p>
                <div className="flex flex-wrap items-center gap-3 pt-1 text-slate-400">
                  <span>Colab Online: {cronResult.colab?.online ?? 0}/{cronResult.colab?.total ?? 0}</span>
                  <span>·</span>
                  <span>Kaggle Online: {cronResult.kaggle?.online ?? 0}/{cronResult.kaggle?.total ?? 0}</span>
                  <span>·</span>
                  <span>Discord Alert: {cronResult.discordNotified ? 'Dispatched' : 'No alert needed'}</span>
                </div>
              </div>
            )}

            {/* Schedule definitions */}
            <div className="space-y-3">
              <span className="block text-xs font-semibold text-slate-700">Configured Automations:</span>

              <div className="p-3 border border-slate-200 rounded-lg flex items-center justify-between">
                <div>
                  <h4 className="font-semibold text-xs text-slate-900">GPU Tunnel Keep-Alive & Auto-Heal</h4>
                  <p className="text-[11px] text-slate-500">Pings ngrok/Cloudflare endpoints and switches dead models.</p>
                </div>
                <span className="text-xs font-mono px-2 py-0.5 bg-slate-100 rounded text-slate-700">Every 10 min</span>
              </div>

              <div className="p-3 border border-slate-200 rounded-lg flex items-center justify-between">
                <div>
                  <h4 className="font-semibold text-xs text-slate-900">Live Model Catalog Discovery</h4>
                  <p className="text-[11px] text-slate-500">Syncs NVIDIA, GitHub, and OpenRouter for fresh models.</p>
                </div>
                <span className="text-xs font-mono px-2 py-0.5 bg-slate-100 rounded text-slate-700">Every 15 min</span>
              </div>

              <div className="p-3 border border-slate-200 rounded-lg flex items-center justify-between">
                <div>
                  <h4 className="font-semibold text-xs text-slate-900">Discord Daily Quota Watchdog</h4>
                  <p className="text-[11px] text-slate-500">Broadcasts warnings if GitHub (150 RPD) or Colab is low.</p>
                </div>
                <span className="text-xs font-mono px-2 py-0.5 bg-slate-100 rounded text-slate-700">Daily 00:00 UTC</span>
              </div>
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
      </div>
    </div>
  );
}
