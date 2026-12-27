import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { UnauthorizedError } from '../../lib/errors.js';
import { parseInput } from '../../lib/http.js';
import { requireAuth } from './auth.service.js';

const loginSchema = z
  .object({
    username: z.string().min(1).max(120),
    password: z.string().min(1).max(512),
  })
  .strict();

export async function registerAuthRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    '/api/auth/login',
    {
      bodyLimit: 4 * 1024,
      config: {
        rateLimit: {
          max: 6,
          timeWindow: '1 minute',
        },
      },
    },
    async (request, reply) => {
      const input = parseInput(loginSchema, request.body, 'Login request');
      const auth = app.authService;
      let token: string;
      try {
        token = await auth.authenticate(input.username, input.password, request.ip);
      } catch (error) {
        if (error instanceof UnauthorizedError) {
          request.log.warn({ ip: request.ip }, 'failed login attempt');
          reply.code(401);
          return { error: { code: 'invalid_credentials', message: 'Invalid username or password' } };
        }
        throw error;
      }
      auth.setSessionCookie(reply, token);
      request.log.info({ username: input.username, ip: request.ip }, 'login successful');
      return { user: { username: input.username } };
    },
  );

  app.post(
    '/api/auth/logout',
    {
      preHandler: requireAuth,
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      const revokedSessionId = await app.authService.logout(request);
      if (revokedSessionId) {
        app.realtimeHub.disconnectSession(revokedSessionId);
      }
      app.authService.clearSessionCookie(reply);
      return { ok: true };
    },
  );

  app.get('/api/auth/me', { preHandler: requireAuth }, async (request) => {
    return { user: { username: request.user?.username ?? '' } };
  });
}
