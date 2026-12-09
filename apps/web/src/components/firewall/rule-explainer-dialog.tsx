import { AlertTriangle, CheckCircle2, Info, ShieldAlert } from 'lucide-react';
import type { UnifiedFirewallRule } from '@server-manager/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { formatBytes } from '@/lib/utils';

export function RuleExplainerDialog({
  rule,
  onClose,
}: {
  rule: UnifiedFirewallRule | null;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={rule !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-w-2xl">
        <DialogHeader className="pr-10">
          <div className="flex flex-wrap items-center gap-2">
            <DialogTitle>Rule Explanation</DialogTitle>
            {rule ? (
              <Badge className="border-line bg-white/[0.04] font-mono text-[10px] text-ink">
                {rule.backend} / {rule.table} / {rule.chain} #{rule.position}
              </Badge>
            ) : null}
          </div>
          <DialogDescription>
            Plain-English breakdown distinguishing verified kernel rule fields from inferred impacts.
          </DialogDescription>
        </DialogHeader>

        {rule ? (
          <div className="max-h-[70vh] space-y-4 overflow-y-auto px-5 py-4 text-xs">
            <div className="rounded-lg border border-accent/25 bg-accent/[0.05] p-3.5 text-[13px] leading-relaxed text-ink">
              {rule.explanation.summary}
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-md border border-line bg-[#0a0c0f] p-2.5">
                <div className="font-mono text-[9.5px] uppercase tracking-[0.1em] text-subtle">
                  Origin
                </div>
                <div className="mt-1 font-medium text-ink">{rule.originLabel}</div>
              </div>
              <div className="rounded-md border border-line bg-[#0a0c0f] p-2.5">
                <div className="font-mono text-[9.5px] uppercase tracking-[0.1em] text-subtle">
                  Affected Ports
                </div>
                <div className="mt-1 font-mono text-ink">{rule.explanation.affectedPorts}</div>
              </div>
              <div className="rounded-md border border-line bg-[#0a0c0f] p-2.5">
                <div className="font-mono text-[9.5px] uppercase tracking-[0.1em] text-subtle">
                  Counters
                </div>
                <div className="mt-1 font-mono text-ink">
                  {rule.packets !== null
                    ? `${rule.packets.toLocaleString()} pkts (${formatBytes(rule.bytes ?? 0)})`
                    : 'Not tracked'}
                </div>
              </div>
            </div>

            {rule.mirroredFrom ? (
              <div className="flex items-start gap-2 rounded-md border border-info/30 bg-info/[0.05] p-3 text-muted">
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-info" />
                <div>
                  <span className="font-medium text-ink">Backend view note: </span>
                  {rule.mirroredFrom}. Modifying one updates the underlying netfilter table.
                </div>
              </div>
            ) : null}

            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.12em] text-success">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Verified Facts (Observed from Rule)
              </div>
              <ul className="space-y-1 rounded-md border border-line bg-[#0a0c0f] p-3 text-muted">
                {rule.explanation.verifiedFacts.map((fact, idx) => (
                  <li key={idx}>- {fact}</li>
                ))}
                <li>
                  - Status: {rule.active ? 'Active in kernel' : 'Inactive'} | Persistence:{' '}
                  {rule.persistent === true
                    ? 'Persistent across reboot'
                    : rule.persistent === false
                      ? 'Runtime-only (not saved to persistent UFW rules)'
                      : 'Unknown'}
                </li>
              </ul>
            </div>

            {rule.explanation.inferredImpacts.length > 0 ? (
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.12em] text-warning">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  Inferred Impacts
                </div>
                <ul className="space-y-1 rounded-md border border-warning/30 bg-warning/[0.04] p-3 text-muted">
                  {rule.explanation.inferredImpacts.map((imp, idx) => (
                    <li key={idx}>- {imp}</li>
                  ))}
                </ul>
              </div>
            ) : null}

            {rule.explanation.precedenceNote ? (
              <div className="rounded-md border border-line bg-[#0a0c0f] p-3 text-muted">
                <div className="mb-1 flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.12em] text-subtle">
                  <ShieldAlert className="h-3.5 w-3.5" />
                  Rule Ordering &amp; Precedence
                </div>
                {rule.explanation.precedenceNote}
              </div>
            ) : null}

            <div className="space-y-1">
              <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-subtle">
                Raw Rule
              </div>
              <pre className="overflow-x-auto rounded-md border border-line bg-[#08090b] p-2.5 font-mono text-[11px] text-muted">
                {rule.raw}
              </pre>
            </div>
          </div>
        ) : null}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
