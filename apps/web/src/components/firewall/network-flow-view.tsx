import { ArrowDown, ArrowRight, ShieldAlert, ShieldCheck } from 'lucide-react';
import type { NetworkFlowModel } from '@server-manager/shared';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';

function toneClass(tone: 'neutral' | 'allow' | 'warn' | 'block'): string {
  if (tone === 'block') return 'border-danger/40 bg-danger/[0.06]';
  if (tone === 'allow') return 'border-success/35 bg-success/[0.04]';
  if (tone === 'warn') return 'border-warning/35 bg-warning/[0.04]';
  return 'border-line bg-[#0a0c0f]';
}

export function NetworkFlowView({ flow }: { flow: NetworkFlowModel }) {
  const byId = new Map(flow.nodes.map((n) => [n.id, n]));
  const external = byId.get('external');
  const iface = byId.get('iface');
  const prerouting = byId.get('prerouting');
  const inputNode = byId.get('input');
  const forwardNode = byId.get('forward');
  const dockerUser = byId.get('docker_user');
  const dockerChain = byId.get('docker_chain');

  const renderNode = (node: ReturnType<typeof byId.get>) => {
    if (!node) return null;
    return (
      <div className={cn('rounded-lg border p-3.5', toneClass(node.tone))}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-semibold text-ink">{node.title}</div>
            <div className="mt-0.5 text-[11px] text-subtle">{node.subtitle}</div>
          </div>
          <div className="flex items-center gap-1.5">
            {node.policy ? (
              <Badge className="border-line bg-white/[0.04] font-mono text-[10px] text-muted">
                Policy: {node.policy}
              </Badge>
            ) : null}
            {node.ruleCount !== undefined ? (
              <Badge className="border-line bg-white/[0.04] font-mono text-[10px] text-subtle">
                {node.ruleCount} rule(s)
              </Badge>
            ) : null}
          </div>
        </div>
        {node.highlights.length > 0 ? (
          <div className="mt-2.5 space-y-1 border-t border-line/60 pt-2">
            {node.highlights.map((h) => (
              <div key={h.id} className="flex items-start gap-2 text-[11px]">
                <Badge
                  className={cn(
                    'shrink-0 font-mono text-[9.5px]',
                    h.action === 'DROP' || h.action === 'REJECT'
                      ? 'border-danger/30 bg-danger/10 text-danger'
                      : h.action === 'ACCEPT' || h.action === 'ALLOW'
                        ? 'border-success/30 bg-success/10 text-success'
                        : 'border-line bg-white/[0.04] text-muted',
                  )}
                >
                  {h.action}
                </Badge>
                <span className="text-muted">{h.summary}</span>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {flow.blockingAlerts.length > 0 ? (
        <Card className="border-danger/35 bg-danger/[0.05]">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm text-danger">
              <ShieldAlert className="h-4 w-4" />
              Active Blocking Rules Detected in Docker Packet Path
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 text-xs text-muted">
            {flow.blockingAlerts.map((alert, idx) => (
              <div key={idx} className="font-mono text-[11px] text-ink">
                - {alert}
              </div>
            ))}
          </CardContent>
        </Card>
      ) : (
        <Card className="border-success/30 bg-success/[0.04]">
          <CardContent className="flex items-center gap-2 py-3 text-xs text-success">
            <ShieldCheck className="h-4 w-4 shrink-0" />
            No DROP/REJECT rules detected in DOCKER-USER.
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Live Packet Flow (Host &amp; Docker)</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="mx-auto max-w-3xl space-y-2">
            {renderNode(external)}
            <div className="flex justify-center">
              <ArrowDown className="h-4 w-4 text-subtle" />
            </div>
            {renderNode(iface)}
            <div className="flex justify-center">
              <ArrowDown className="h-4 w-4 text-subtle" />
            </div>
            {renderNode(prerouting)}

            <div className="grid gap-4 pt-2 md:grid-cols-2">
              <div className="space-y-2">
                <div className="flex items-center justify-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.12em] text-subtle">
                  <ArrowDown className="h-3.5 w-3.5" />
                  To Host Services
                </div>
                {renderNode(inputNode)}
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.12em] text-subtle">
                  <ArrowDown className="h-3.5 w-3.5" />
                  Forwarded / Docker DNAT
                </div>
                {renderNode(forwardNode)}
                <div className="flex justify-center">
                  <ArrowDown className="h-4 w-4 text-subtle" />
                </div>
                {renderNode(dockerUser)}
                <div className="flex justify-center">
                  <ArrowDown className="h-4 w-4 text-subtle" />
                </div>
                {renderNode(dockerChain)}
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {flow.dockerPublishedPorts.length > 0 ? (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm">Detected Docker DNAT Port Mappings</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {flow.dockerPublishedPorts.map((m, idx) => (
                <div
                  key={idx}
                  className="flex items-center justify-between rounded-md border border-line bg-[#0a0c0f] px-3 py-2 font-mono text-xs"
                >
                  <span className="text-ink">
                    {m.protocol.toUpperCase()} :{m.hostPort}
                  </span>
                  <ArrowRight className="h-3.5 w-3.5 text-subtle" />
                  <span className="text-success">
                    {m.containerIp}:{m.containerPort}
                  </span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
