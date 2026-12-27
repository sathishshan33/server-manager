import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import { z } from 'zod';
import { config } from './config.js';
import { logger } from './lib/logger.js';
import { AppError, ValidationError, errorMessage } from './lib/errors.js';
import { closeDatabase, pingDatabase } from './db/client.js';
import { runMigrations } from './db/migrate.js';
import { migrateLegacyProjectRunners } from './db/legacy-runner-migration.js';
import { AuthService } from './modules/auth/auth.service.js';
import { registerAuthRoutes } from './modules/auth/auth.routes.js';
import { LogManager } from './modules/logs/log-manager.js';
import { ProcessManager } from './modules/processes/process-manager.js';
import { GitManager } from './modules/git/git-manager.js';
import { DeploymentManager } from './modules/deployments/deployment-manager.js';
import { ProjectsService } from './modules/projects/projects.service.js';
import { listProjectRows } from './modules/projects/projects.repository.js';
import { SettingsService } from './modules/settings/settings.service.js';
import { ResourceMonitor } from './modules/monitoring/resource-monitor.js';
import { OverviewService } from './modules/monitoring/overview.service.js';
import { RealtimeHub } from './modules/realtime/realtime-hub.js';
import { registerOverviewRoutes } from './modules/monitoring/overview.routes.js';
import { registerSystemRoutes } from './modules/monitoring/system.routes.js';
import { registerProjectRoutes } from './modules/projects/projects.routes.js';
import { registerDeploymentRoutes } from './modules/deployments/deployments.routes.js';
import { registerLogRoutes } from './modules/logs/logs.routes.js';
import { registerSettingsRoutes } from './modules/settings/settings.routes.js';
import { UptimeArchiver } from './modules/uptime/uptime-archive.js';
import { UptimeMonitor } from './modules/uptime/uptime-monitor.js';
import { registerUptimeRoutes } from './modules/uptime/uptime.routes.js';
import { registerFirewallRoutes } from './modules/firewall/firewall.routes.js';
import { registerTunnelRoutes } from './modules/tunnels/tunnels.routes.js';
import { registerGroupRoutes } from './modules/groups/groups.routes.js';

const clientMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('subscribe_logs'), projectId: z.string().uuid() }),
  z.object({ type: z.literal('unsubscribe_logs'), projectId: z.string().uuid() }),
  z.object({ type: z.literal('ping') }),
]);

export interface ServerManagerApplication {
  app: FastifyInstance;
  initialize: () => Promise<void>;
  shutdown: (reason: string) => Promise<void>;
}

export async function createApplication(): Promise<ServerManagerApplication> {
  await mkdir(config.projectsRoot, { recursive: true, mode: 0o750 });
  await mkdir(config.dataDir, { recursive: true, mode: 0o750 });
  await mkdir(config.logDir, { recursive: true, mode: 0o750 });
  await mkdir(config.runDir, { recursive: true, mode: 0o750 });
  await mkdir(config.tmpDir, { recursive: true, mode: 0o750 });

  await pingDatabase();
  if (config.autoMigrate) await runMigrations();
  await migrateLegacyProjectRunners();

  const settingsService = new SettingsService();
  const settings = await settingsService.load();
  const logManager = new LogManager(settings);
  const processManager = new ProcessManager(logManager);
  processManager.setAutoRestartEnabled(settings.autoRestartEnabled);
  const gitManager = new GitManager();
  const deploymentManager = new DeploymentManager(gitManager, processManager, logManager);
  const projectsService = new ProjectsService(processManager, logManager, settingsService);
  const resourceMonitor = new ResourceMonitor(processManager, logManager, settings);
  const realtimeHub = new RealtimeHub();
  const overviewService = new OverviewService(projectsService, resourceMonitor);
  const authService = new AuthService();
  const uptimeMonitor = new UptimeMonitor();
  const uptimeArchiver = new UptimeArchiver();

  const app = Fastify({
    loggerInstance: logger,
    bodyLimit: 1024 * 1024,
    connectionTimeout: 30_000,
    requestTimeout: 120_000,
    trustProxy: config.trustProxy,
    disableRequestLogging: true,
    requestIdHeader: 'x-request-id',
  });

  if (config.isProduction && !config.cookieSecure) {
    logger.warn(
      'SERVER_MANAGER_COOKIE_SECURE is false in production; session cookies can traverse plain HTTP',
    );
  }

  app.decorateRequest('user', null);
  app.decorate('authService', authService);
  app.decorate('settingsService', settingsService);
  app.decorate('projectsService', projectsService);
  app.decorate('deploymentManager', deploymentManager);
  app.decorate('gitManager', gitManager);
  app.decorate('logManager', logManager);
  app.decorate('processManager', processManager);
  app.decorate('resourceMonitor', resourceMonitor);
  app.decorate('realtimeHub', realtimeHub);
  app.decorate('uptimeMonitor', uptimeMonitor);
  app.decorate('uptimeArchiver', uptimeArchiver);
  app.decorate('shutdownDaemon', async () => undefined);

  await app.register(cookie, { secret: config.sessionSecret });
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        fontSrc: ["'self'", 'data:'],
        connectSrc: ["'self'", 'ws:', 'wss:'],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
      },
    },
    hsts: false,
    crossOriginEmbedderPolicy: false,
  });
  await app.register(rateLimit, {
    global: true,
    max: 300,
    timeWindow: '1 minute',
    allowList: (request) => {
      const path = request.url.split('?')[0] ?? request.url;
      return !path.startsWith('/api/');
    },
    errorResponseBuilder: (_request, context) =>
      new AppError(`Too many requests. Retry after ${context.after}.`, {
        statusCode: context.statusCode,
        code: 'rate_limited',
      }),
  });
  await app.register(websocket, {
    options: { maxPayload: 128 * 1024 },
  });

  app.addHook('onRequest', async (request, reply) => {
    request.user = null;
    if (request.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
      const origin = request.headers.origin;
      if (origin) {
        let originHost: string;
        try {
          originHost = new URL(origin).host;
        } catch {
          throw new AppError('Invalid request origin', {
            statusCode: 403,
            code: 'invalid_origin',
          });
        }
        if (originHost !== request.headers.host) {
          throw new AppError('Cross-origin requests are not allowed', {
            statusCode: 403,
            code: 'cross_origin_request',
          });
        }
      }
    }
  });

  app.get('/', async (_request, reply) => {
    if (!existsSync(path.join(config.webDist, 'index.html'))) {
      return reply.type('text/plain').send('Server-manager API is running. Build the web app with `npm run build -w @server-manager/web`.');
    }
    return reply.sendFile('index.html');
  });

  await app.register(async (instance) => {
    await registerAuthRoutes(instance);
    await registerOverviewRoutes(instance, overviewService);
    await registerSystemRoutes(instance);
    await registerProjectRoutes(instance);
    await registerDeploymentRoutes(instance);
    await registerLogRoutes(instance);
    await registerSettingsRoutes(instance);
    await registerUptimeRoutes(instance, uptimeMonitor);
    await registerFirewallRoutes(instance);
    await registerTunnelRoutes(instance);
    await registerGroupRoutes(instance);
  });

  const pingHandler = async (
    _request: unknown,
    reply: import('fastify').FastifyReply,
  ) => {
    return reply
      .header('Cache-Control', 'no-store, no-cache, must-revalidate')
      .type('text/plain; charset=utf-8')
      .send('OK');
  };
  app.get('/api/ping', pingHandler);
  app.get('/ping', pingHandler);

  app.get('/api/ws', { websocket: true }, async (socket, request) => {
    const origin = request.headers.origin;
    if (origin) {
      try {
        if (new URL(origin).host !== request.headers.host) {
          socket.close(1008, 'Cross-origin WebSocket rejected');
          return;
        }
      } catch {
        socket.close(1008, 'Invalid origin');
        return;
      }
    }
    const user = await authService.resolveRequest(request);
    if (!user) {
      socket.close(1008, 'Authentication required');
      return;
    }
    realtimeHub.add(socket);
    realtimeHub.sendHello(socket, overviewService.daemonInfo());
    let messageWindowStartedAt = Date.now();
    let messageCount = 0;
    socket.on('message', (raw: import('ws').RawData) => {
      const now = Date.now();
      if (now - messageWindowStartedAt > 10_000) {
        messageWindowStartedAt = now;
        messageCount = 0;
      }
      messageCount += 1;
      if (messageCount > 120) {
        socket.close(1008, 'WebSocket message rate limit exceeded');
        return;
      }
      try {
        const message = clientMessageSchema.parse(JSON.parse(raw.toString()));
        if (message.type === 'subscribe_logs') realtimeHub.subscribe(socket, message.projectId);
        else if (message.type === 'unsubscribe_logs')
          realtimeHub.unsubscribe(socket, message.projectId);
        else socket.send(JSON.stringify({ type: 'pong' }));
      } catch {
        socket.close(1008, 'Invalid WebSocket message');
      }
    });
  });

  if (existsSync(path.join(config.webDist, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: config.webDist,
      prefix: '/',
      index: false,
      decorateReply: true,
      setHeaders(res, filePath) {
        if (filePath.endsWith('index.html')) res.header('Cache-Control', 'no-store');
        else res.header('Cache-Control', 'public, max-age=31536000, immutable');
      },
    });
  }

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      if (error.statusCode >= 500) {
        request.log.error({ err: error, statusCode: error.statusCode }, error.message);
      }
      return reply.code(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
          ...(error.details !== undefined ? { details: error.details } : {}),
        },
      });
    }
    if (error instanceof ValidationError) {
      return reply.code(400).send({
        error: { code: error.code, message: error.message, details: error.details },
      });
    }
    const fastifyError = error as { statusCode?: number; code?: string; errno?: number };
    const statusCode =
      fastifyError.statusCode && fastifyError.statusCode < 500 ? fastifyError.statusCode : 500;
    const maybeSql = fastifyError;
    if (maybeSql.errno === 1062) {
      return reply.code(409).send({
        error: { code: 'duplicate', message: 'A record with this value already exists' },
      });
    }
    if (statusCode >= 500) {
      request.log.error({ err: error }, 'unhandled request error');
      return reply.code(statusCode).send({
        error: { code: 'internal_error', message: 'An internal error occurred' },
      });
    }
    return reply.code(statusCode).send({
      error: {
        code: maybeSql.code ?? 'request_error',
        message: errorMessage(error),
      },
    });
  });

  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith('/api/')) {
      return reply.code(404).send({
        error: { code: 'not_found', message: 'API route not found' },
      });
    }
    const indexPath = path.join(config.webDist, 'index.html');
    if (!existsSync(indexPath)) {
      return reply.code(404).type('text/plain').send('Server-manager web interface is not built.');
    }
    return readFile(indexPath)
      .then((html) => reply.type('text/html').header('Cache-Control', 'no-store').send(html))
      .catch(() => reply.code(404).send());
  });

  let initialized = false;
  let shuttingDown = false;
  let overviewTimer: NodeJS.Timeout | null = null;

  const broadcastOverview = async () => {
    try {
      const overview = await overviewService.build();
      realtimeHub.broadcastOverview(overview);
    } catch (error) {
      logger.debug({ err: error }, 'overview broadcast failed');
    }
  };

  const initialize = async (): Promise<void> => {
    if (initialized) return;
    const projects = await listProjectRows();
    await processManager.initialize(projects);
    resourceMonitor.start();
    await uptimeMonitor.start();
    uptimeArchiver.start();
    realtimeHub.start();
    authService.startCleanup();
    overviewTimer = setInterval(() => {
      void broadcastOverview();
    }, 2_000);
    overviewTimer.unref();
    await broadcastOverview();
    initialized = true;
  };

  const shutdown = async (reason: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ reason, shutdownMode: config.shutdownMode }, 'shutting down Server-manager');
    if (overviewTimer) clearInterval(overviewTimer);
    uptimeArchiver.stop();
    uptimeMonitor.stop();
    resourceMonitor.stop();
    realtimeHub.stop();
    authService.stopCleanup();
    try {
      await processManager.shutdown(config.shutdownMode);
    } catch (error) {
      logger.error({ err: error }, 'error while shutting down managed processes');
    }
    await logManager.flushPending().catch(() => undefined);
    await app.close().catch((error: unknown) => logger.warn({ err: error }, 'HTTP close failed'));
    await closeDatabase().catch((error: unknown) =>
      logger.warn({ err: error }, 'database close failed'),
    );
    logger.info('shutdown complete');
  };

  return { app: app as unknown as FastifyInstance, initialize, shutdown };
}
