import { randomUUID } from 'node:crypto';
import net from 'node:net';
import type {
  FirewallDiscoveryData,
  FirewallDiscoveryResponse,
  FirewallMutationResult,
  FirewallServiceInfo,
  UfwBridgeAction,
  UfwBridgeRequest,
  UfwBridgeResponse,
  UfwBridgeServiceData,
  UfwStatusData,
  UfwStatusResponse,
} from '@server-manager/shared';
import { config } from '../../config.js';
import { AppError } from '../../lib/errors.js';

const BRIDGE_TIMEOUT_MS = 25_000;
const MAX_BRIDGE_RESPONSE_BYTES = 4 * 1024 * 1024;

export class UfwBridgeUnavailableError extends AppError {
  constructor(message: string) {
    super(message, { statusCode: 503, code: 'ufw_bridge_unavailable' });
    this.name = 'UfwBridgeUnavailableError';
  }
}

function sendBridgeRequest<T = UfwStatusData>(action: UfwBridgeAction): Promise<T> {
  const id = randomUUID();
  const payload: UfwBridgeRequest = { id, ...action };

  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ path: config.ufwSocketPath });
    let buffer = '';
    let settled = false;

    const finishError = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      reject(err);
    };

    const finishSuccess = (data: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.end();
      resolve(data);
    };

    const timer = setTimeout(() => {
      finishError(
        new AppError('Firewall bridge request timed out', {
          statusCode: 504,
          code: 'ufw_bridge_timeout',
        }),
      );
    }, BRIDGE_TIMEOUT_MS);
    timer.unref();

    socket.setEncoding('utf8');

    socket.on('connect', () => {
      socket.write(`${JSON.stringify(payload)}\n`);
    });

    socket.on('data', (chunk: string) => {
      buffer += chunk;
      if (buffer.length > MAX_BRIDGE_RESPONSE_BYTES) {
        finishError(
          new AppError('Firewall bridge response exceeded size limit', {
            statusCode: 502,
            code: 'ufw_bridge_protocol',
          }),
        );
        return;
      }
      const idx = buffer.indexOf('\n');
      if (idx === -1) return;
      const line = buffer.slice(0, idx).trim();
      try {
        const res = JSON.parse(line) as UfwBridgeResponse;
        if (res.id !== id) {
          finishError(
            new AppError('Mismatched response ID from firewall bridge', {
              statusCode: 502,
              code: 'ufw_bridge_protocol',
            }),
          );
          return;
        }
        if (res.ok) {
          finishSuccess(res.data as T);
        } else {
          finishError(
            new AppError(res.error.message, {
              statusCode: res.error.statusCode ?? 400,
              code: res.error.code,
            }),
          );
        }
      } catch {
        finishError(
          new AppError('Invalid response from firewall bridge', {
            statusCode: 502,
            code: 'ufw_bridge_protocol',
          }),
        );
      }
    });

    socket.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT' || err.code === 'ECONNREFUSED') {
        finishError(
          new UfwBridgeUnavailableError(
            `Firewall bridge is not running (${config.ufwSocketPath}). Install and start it with: sudo ./install-ufw.sh`,
          ),
        );
        return;
      }
      if (err.code === 'EACCES' || err.code === 'EPERM') {
        finishError(
          new UfwBridgeUnavailableError(
            `Permission denied connecting to firewall bridge (${config.ufwSocketPath}). Check socket group permissions.`,
          ),
        );
        return;
      }
      finishError(new UfwBridgeUnavailableError(err.message));
    });

    socket.on('close', () => {
      if (!settled) {
        finishError(new UfwBridgeUnavailableError('Firewall bridge closed connection unexpectedly'));
      }
    });
  });
}

export async function getFirewallStatus(): Promise<UfwStatusResponse> {
  try {
    const data = await sendBridgeRequest<UfwStatusData>({ action: 'status' });
    return {
      ...data,
      bridgeConnected: true,
      bridgeError: null,
    };
  } catch (err) {
    if (err instanceof UfwBridgeUnavailableError) {
      return {
        bridgeConnected: false,
        bridgeError: err.message,
        installed: false,
        active: false,
        defaultIncoming: null,
        defaultOutgoing: null,
        defaultRouted: null,
        logging: null,
        rules: [],
        appProfiles: [],
        rawStatus: '',
      };
    }
    throw err;
  }
}

export async function discoverFirewall(): Promise<FirewallDiscoveryResponse> {
  try {
    const data = await sendBridgeRequest<FirewallDiscoveryData>({ action: 'discover' });
    return {
      ...data,
      bridgeConnected: true,
      bridgeError: null,
    };
  } catch (err) {
    if (err instanceof UfwBridgeUnavailableError) {
      return {
        bridgeConnected: false,
        bridgeError: err.message,
        discoveredAt: new Date().toISOString(),
        capabilities: {
          ufwInstalled: false,
          ufwActive: false,
          iptablesInstalled: false,
          iptablesMode: null,
          ip6tablesInstalled: false,
          nftablesInstalled: false,
          nftablesActive: false,
          dockerDetected: false,
          tablesAvailable: [],
          interfaces: [],
          persistenceNotes: [],
        },
        ufw: {
          installed: false,
          active: false,
          defaultIncoming: null,
          defaultOutgoing: null,
          defaultRouted: null,
          logging: null,
          rules: [],
          appProfiles: [],
          rawStatus: '',
        },
        chains: [],
        rules: [],
        networkFlow: {
          nodes: [],
          edges: [],
          dockerPublishedPorts: [],
          blockingAlerts: [],
        },
        dockerSummary: {
          detected: false,
          dockerUserRules: 0,
          dockerUserBlockingRules: 0,
          dockerManagedChains: [],
          warnings: [],
        },
      };
    }
    throw err;
  }
}

export async function getFirewallServiceInfo(): Promise<FirewallServiceInfo> {
  try {
    const data = await sendBridgeRequest<UfwBridgeServiceData>({ action: 'service_status' });
    return {
      bridgeConnected: true,
      ufwInstalled: data.ufwInstalled,
      ufwActive: data.ufwActive,
      pid: data.pid,
      memoryBytes: data.memoryBytes,
    };
  } catch {
    return {
      bridgeConnected: false,
      ufwInstalled: false,
      ufwActive: false,
      pid: null,
      memoryBytes: null,
    };
  }
}

export async function runFirewallMutation(
  action: Exclude<UfwBridgeAction, { action: 'status' | 'service_status' | 'discover' }>,
): Promise<FirewallMutationResult> {
  return sendBridgeRequest<FirewallMutationResult>(action);
}
