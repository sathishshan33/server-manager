import * as React from 'react';
import { AlertTriangle } from 'lucide-react';
import {
  IPTABLES_ACTIONS,
  IPTABLES_PROTOCOLS,
  IPTABLES_TABLES,
  type IptablesAction,
  type IptablesProtocol,
  type IptablesReplaceInput,
  type IptablesRuleInput,
  type IptablesTable,
  type UnifiedFirewallRule,
} from '@server-manager/shared';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

export function IptablesRuleDialog({
  open,
  onOpenChange,
  editingRule,
  defaultChain,
  defaultTable,
  defaultFamily,
  isPending,
  onSubmitAdd,
  onSubmitReplace,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingRule: UnifiedFirewallRule | null;
  defaultChain?: string;
  defaultTable?: IptablesTable;
  defaultFamily?: 'ipv4' | 'ipv6';
  isPending: boolean;
  onSubmitAdd: (payload: IptablesRuleInput) => Promise<unknown>;
  onSubmitReplace: (payload: IptablesReplaceInput) => Promise<unknown>;
}) {
  const [family, setFamily] = React.useState<'ipv4' | 'ipv6'>('ipv4');
  const [table, setTable] = React.useState<IptablesTable>('filter');
  const [chain, setChain] = React.useState('DOCKER-USER');
  const [position, setPosition] = React.useState('1');
  const [action, setAction] = React.useState<IptablesAction>('ACCEPT');
  const [protocol, setProtocol] = React.useState<IptablesProtocol>('tcp');
  const [source, setSource] = React.useState('');
  const [destination, setDestination] = React.useState('');
  const [sourcePort, setSourcePort] = React.useState('');
  const [destinationPort, setDestinationPort] = React.useState('');
  const [inInterface, setInInterface] = React.useState('');
  const [outInterface, setOutInterface] = React.useState('');
  const [ctstate, setCtstate] = React.useState('');
  const [comment, setComment] = React.useState('');

  React.useEffect(() => {
    if (!open) return;
    if (editingRule) {
      setFamily(editingRule.family === 'ipv6' ? 'ipv6' : 'ipv4');
      setTable((IPTABLES_TABLES.includes(editingRule.table as IptablesTable) ? editingRule.table : 'filter') as IptablesTable);
      setChain(editingRule.chain);
      setPosition(String(editingRule.position));
      setAction((IPTABLES_ACTIONS.includes(editingRule.action as IptablesAction) ? editingRule.action : 'ACCEPT') as IptablesAction);
      setProtocol((IPTABLES_PROTOCOLS.includes(editingRule.protocol as IptablesProtocol) ? editingRule.protocol : 'all') as IptablesProtocol);
      setSource(editingRule.source === '0.0.0.0/0' || editingRule.source === '::/0' ? '' : editingRule.source);
      setDestination(editingRule.destination === '0.0.0.0/0' || editingRule.destination === '::/0' ? '' : editingRule.destination);
      setSourcePort(editingRule.sourcePort ?? '');
      setDestinationPort(editingRule.destinationPort ?? '');
      setInInterface(editingRule.inInterface ?? '');
      setOutInterface(editingRule.outInterface ?? '');
      setCtstate(editingRule.ctstate ?? '');
      setComment(editingRule.comment ?? '');
    } else {
      setFamily(defaultFamily ?? 'ipv4');
      setTable(defaultTable ?? 'filter');
      setChain(defaultChain ?? 'DOCKER-USER');
      setPosition('1');
      setAction('ACCEPT');
      setProtocol('tcp');
      setSource('');
      setDestination('');
      setSourcePort('');
      setDestinationPort('');
      setInInterface('');
      setOutInterface('');
      setCtstate('');
      setComment('server-manager');
    }
  }, [open, editingRule, defaultChain, defaultTable, defaultFamily]);

  const isDockerManaged = chain.startsWith('DOCKER') && chain !== 'DOCKER-USER';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const base: IptablesRuleInput = {
      family,
      table,
      chain: chain.trim(),
      action,
      protocol,
      source: source.trim() || undefined,
      destination: destination.trim() || undefined,
      sourcePort: protocol === 'tcp' || protocol === 'udp' ? sourcePort.trim() || undefined : undefined,
      destinationPort: protocol === 'tcp' || protocol === 'udp' ? destinationPort.trim() || undefined : undefined,
      inInterface: inInterface.trim() || undefined,
      outInterface: outInterface.trim() || undefined,
      ctstate: ctstate.trim() || undefined,
      comment: comment.trim() || undefined,
    };

    if (editingRule) {
      await onSubmitReplace({ ...base, position: editingRule.position });
    } else {
      const posNum = position.trim() ? Number(position.trim()) : undefined;
      await onSubmitAdd({ ...base, position: posNum });
    }
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {editingRule ? `Edit iptables Rule #${editingRule.position}` : 'Add iptables Rule'}
          </DialogTitle>
          <DialogDescription>
            Directly modifies the selected kernel chain and records a pre-change snapshot for rollback.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit}>
          <div className="max-h-[70vh] space-y-4 overflow-y-auto px-5 py-4">
            {isDockerManaged ? (
              <div className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning/[0.06] p-3 text-xs text-muted">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                <div>
                  <span className="font-medium text-warning">Docker-managed chain:</span> Modifying{' '}
                  <code className="text-ink">{chain}</code> directly can break container networking.
                  Prefer adding custom Docker rules in <code className="text-ink">DOCKER-USER</code>.
                </div>
              </div>
            ) : null}

            <div className="grid gap-3 sm:grid-cols-4">
              <div className="space-y-1.5">
                <Label className="text-xs">Family</Label>
                <Select
                  value={family}
                  onValueChange={(v) => setFamily(v as 'ipv4' | 'ipv6')}
                  disabled={Boolean(editingRule)}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ipv4">IPv4</SelectItem>
                    <SelectItem value="ipv6">IPv6</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Table</Label>
                <Select
                  value={table}
                  onValueChange={(v) => setTable(v as IptablesTable)}
                  disabled={Boolean(editingRule)}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {IPTABLES_TABLES.map((t) => (
                      <SelectItem key={t} value={t}>
                        {t}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Chain</Label>
                <Input
                  required
                  value={chain}
                  onChange={(e) => setChain(e.target.value)}
                  disabled={Boolean(editingRule)}
                  placeholder="DOCKER-USER"
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Position</Label>
                <Input
                  type="number"
                  min={1}
                  value={position}
                  onChange={(e) => setPosition(e.target.value)}
                  disabled={Boolean(editingRule)}
                  placeholder="Append"
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label className="text-xs">Action</Label>
                <Select value={action} onValueChange={(v) => setAction(v as IptablesAction)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {IPTABLES_ACTIONS.map((a) => (
                      <SelectItem key={a} value={a}>
                        {a}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Protocol</Label>
                <Select value={protocol} onValueChange={(v) => setProtocol(v as IptablesProtocol)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {IPTABLES_PROTOCOLS.map((p) => (
                      <SelectItem key={p} value={p}>
                        {p.toUpperCase()}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">ctstate (optional)</Label>
                <Input
                  value={ctstate}
                  onChange={(e) => setCtstate(e.target.value)}
                  placeholder="NEW or ESTABLISHED,RELATED"
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label className="text-xs">Source IP / CIDR</Label>
                <Input
                  value={source}
                  onChange={(e) => setSource(e.target.value)}
                  placeholder="any (e.g. 192.168.1.0/24)"
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Destination IP / CIDR</Label>
                <Input
                  value={destination}
                  onChange={(e) => setDestination(e.target.value)}
                  placeholder="any (e.g. 172.18.0.2)"
                />
              </div>
            </div>

            {protocol === 'tcp' || protocol === 'udp' ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label className="text-xs">Source Port / Range</Label>
                  <Input
                    value={sourcePort}
                    onChange={(e) => setSourcePort(e.target.value)}
                    placeholder="any"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs">Destination Port / Range</Label>
                  <Input
                    value={destinationPort}
                    onChange={(e) => setDestinationPort(e.target.value)}
                    placeholder="27017 or 8000:8100"
                  />
                </div>
              </div>
            ) : null}

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label className="text-xs">In Interface</Label>
                <Input
                  value={inInterface}
                  onChange={(e) => setInInterface(e.target.value)}
                  placeholder="wlp0s20f3, eth0"
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Out Interface</Label>
                <Input
                  value={outInterface}
                  onChange={(e) => setOutInterface(e.target.value)}
                  placeholder="docker0, br-..."
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs">Comment</Label>
              <Input
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder="server-manager: allow MongoDB from LAN"
              />
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={isPending}>
              {editingRule ? 'Replace Rule' : 'Add Rule'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
