import { chmodSync, existsSync, mkdirSync, unlinkSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { UfwBridgeResponse } from '@server-manager/shared';
import { BridgeValidationError, parseBridgeRequest } from './parser.js';
import { UfwCommandError, UfwRunner } from './ufw-runner.js';

const SOCKET_PATH = process.env.SERVER_MANAGER_UFW_SOCKET?.trim() || '/run/server-manager-ufw/ufw.sock';
const MAX_LINE_BYTES = 32 * 1024;

function writeResponse(socket: net.Socket, payload: UfwBridgeResponse): void {
  if (!socket.destroyed) {
    socket.write(`${JSON.stringify(payload)}\n`);
  }
}

function main(): void {
  if (process.platform !== 'linux') {
    console.warn(`[ufw-bridge] warning: running on ${process.platform}; ufw is Linux-only`);
  }

  const socketDir = path.dirname(SOCKET_PATH);
  mkdirSync(socketDir, { recursive: true, mode: 0o750 });
  if (existsSync(SOCKET_PATH)) {
    unlinkSync(SOCKET_PATH);
  }

  const runner = new UfwRunner();

  const server = net.createServer((socket) => {
    let buffer = '';
    socket.setEncoding('utf8');

    socket.on('data', (chunk: string) => {
      buffer += chunk;
      if (Buffer.byteLength(buffer, 'utf8') > MAX_LINE_BYTES) {
        writeResponse(socket, {
          id: 'unknown',
          ok: false,
          error: { code: 'payload_too_large', message: 'Request exceeds maximum size', statusCode: 413 },
        });
        socket.destroy();
        return;
      }

      let newlineIndex: number;
      while ((newlineIndex = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newlineIndex).trim();
        buffer = buffer.slice(newlineIndex + 1);
        if (!line) continue;

        let requestId = 'unknown';
        try {
          const req = parseBridgeRequest(line);
          requestId = req.id;
          runner
            .execute(req)
            .then((data) => {
              writeResponse(socket, { id: req.id, ok: true, data });
            })
            .catch((err: unknown) => {
              if (err instanceof UfwCommandError || err instanceof BridgeValidationError) {
                writeResponse(socket, {
                  id: req.id,
                  ok: false,
                  error: { code: err.code, message: err.message, statusCode: err.statusCode },
                });
              } else {
                const message = err instanceof Error ? err.message : String(err);
                writeResponse(socket, {
                  id: req.id,
                  ok: false,
                  error: { code: 'internal_error', message, statusCode: 500 },
                });
              }
            });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const code = err instanceof BridgeValidationError ? err.code : 'invalid_request';
          const statusCode = err instanceof BridgeValidationError ? err.statusCode : 400;
          writeResponse(socket, {
            id: requestId,
            ok: false,
            error: { code, message, statusCode },
          });
        }
      }
    });
  });

  server.listen(SOCKET_PATH, () => {
    chmodSync(SOCKET_PATH, 0o660);
    console.info(`[ufw-bridge] listening on ${SOCKET_PATH}`);
  });

  const shutdown = (signal: string) => {
    console.info(`[ufw-bridge] received ${signal}, shutting down`);
    server.close(() => {
      if (existsSync(SOCKET_PATH)) {
        try {
          unlinkSync(SOCKET_PATH);
        } catch {
          // ignore
        }
      }
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main();
