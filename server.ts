import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { handleApiRequest, startDiscordGatewayLoop, tickDueMissionAgents } from './api/index.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

async function startServer() {
  const app = express();

  // Delegate all /api/* routes to the shared zero-dependency handler in api/index.ts
  app.use('/api', (req: Request, res: Response) => {
    const pathname = req.originalUrl.split('?')[0];
    void handleApiRequest(req, res, pathname);
  });

  // Mirror vercel.json rewrite: expose OpenAI & Anthropic compatible /v1/* endpoints directly
  app.use('/v1', (req: Request, res: Response) => {
    const subPath = req.originalUrl.split('?')[0].replace(/^\/v1/, '');
    void handleApiRequest(req, res, `/api/openclaw/v1${subPath}`);
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // Start Discord Gateway WebSocket listener if a Bot Token is configured
  startDiscordGatewayLoop();

  // Autonomous background worker for Mission Controller sub-agents
  setInterval(() => {
    void tickDueMissionAgents().catch(() => {
      // Non-fatal background tick
    });
  }, 8000);

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ClawMesh control plane listening on http://localhost:${PORT}`);
  });
}

startServer();
