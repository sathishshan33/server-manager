import * as React from 'react';
import {
  Cloud,
  CloudOff,
  ExternalLink,
  Globe,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import type { CloudflareIngressInput, CloudflareIngressRule } from '@server-manager/shared';
import { PageHeader } from '@/components/layout/page-header';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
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
import { Switch } from '@/components/ui/switch';
import { useActiveTasks, useProjects } from '@/hooks/use-queries';
import {
  useAddTunnelRule,
  useDeleteTunnelRule,
  useSyncTunnelRules,
  useTunnelStatus,
  useUpdateTunnelRule,
} from '@/hooks/use-tunnels';
import { cn, relativeTime } from '@/lib/utils';

function statusBadgeClass(status: string | null | undefined): string {
  if (status === 'healthy') return 'border-success/30 bg-success/10 text-success';
  if (status === 'degraded') return 'border-warning/30 bg-warning/10 text-warning';
  return 'border-danger/30 bg-danger/10 text-danger';
}

export function TunnelsPage() {
  const tunnelQuery = useTunnelStatus();
  const activeTasks = useActiveTasks();
  const projectsQuery = useProjects();
  const addMutation = useAddTunnelRule();
  const updateMutation = useUpdateTunnelRule();
  const deleteMutation = useDeleteTunnelRule();
  const syncMutation = useSyncTunnelRules();

  const data = tunnelQuery.data;
  const configured = data?.configured ?? false;

  const [search, setSearch] = React.useState('');

  // Shared Add / Edit dialog state
  const [modalOpen, setModalOpen] = React.useState(false);
  const [editingRule, setEditingRule] = React.useState<CloudflareIngressRule | null>(null);
  const [formHostname, setFormHostname] = React.useState('');
  const [formPath, setFormPath] = React.useState('');
  const [formService, setFormService] = React.useState('');
  const [formHostHeader, setFormHostHeader] = React.useState('');
  const [formNoTlsVerify, setFormNoTlsVerify] = React.useState(false);
  const [formSyncDns, setFormSyncDns] = React.useState(true);

  // Delete dialog state
  const [deleteTarget, setDeleteTarget] = React.useState<CloudflareIngressRule | null>(null);
  const [deleteDns, setDeleteDns] = React.useState(false);

  const projectPortOptions = React.useMemo(() => {
    const options: Array<{ key: string; label: string; port: number }> = [];
    for (const p of projectsQuery.data ?? []) {
      const seenPorts = new Set<number>();
      if (p.port !== null && p.port !== undefined) {
        seenPorts.add(p.port);
        options.push({ key: `${p.id}:main:${p.port}`, label: `${p.name} (:${p.port})`, port: p.port });
      }
      for (const runner of p.runners ?? []) {
        if (runner.port !== null && runner.port !== undefined && !seenPorts.has(runner.port)) {
          seenPorts.add(runner.port);
          options.push({
            key: `${p.id}:${runner.id}:${runner.port}`,
            label: `${p.name} · ${runner.label} (:${runner.port})`,
            port: runner.port,
          });
        }
      }
    }
    return options;
  }, [projectsQuery.data]);

  const filteredRules = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.rules ?? []).filter((r) => {
      if (!q) return true;
      return (
        r.hostname.toLowerCase().includes(q) ||
        r.service.toLowerCase().includes(q) ||
        (r.path ?? '').toLowerCase().includes(q)
      );
    });
  }, [data?.rules, search]);

  const syncRunning =
    syncMutation.isPending || Boolean(activeTasks.data?.system.tunnelSyncRunning);

  const anyMutating =
    addMutation.isPending ||
    updateMutation.isPending ||
    deleteMutation.isPending ||
    syncRunning;

  const openAddModal = () => {
    setEditingRule(null);
    setFormHostname('');
    setFormPath('');
    setFormService('');
    setFormHostHeader('');
    setFormNoTlsVerify(false);
    setFormSyncDns(true);
    setModalOpen(true);
  };

  const openEditModal = (rule: CloudflareIngressRule) => {
    setEditingRule(rule);
    setFormHostname(rule.hostname);
    setFormPath(rule.path ?? '');
    setFormService(rule.service);
    setFormHostHeader(rule.httpHostHeader ?? '');
    setFormNoTlsVerify(rule.noTlsVerify);
    setFormSyncDns(false);
    setModalOpen(true);
  };

  const handleSubmitModal = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload: CloudflareIngressInput = {
      hostname: formHostname.trim(),
      path: formPath.trim() || undefined,
      service: formService.trim(),
      noTlsVerify: formNoTlsVerify,
      httpHostHeader: formHostHeader.trim() || undefined,
      syncDns: formSyncDns,
    };

    if (editingRule) {
      await updateMutation.mutateAsync({ id: editingRule.id, payload });
    } else {
      await addMutation.mutateAsync(payload);
    }
    setModalOpen(false);
    setEditingRule(null);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Edge Routing"
        title="Cloudflare Tunnel"
        description="Routes are stored locally and synced to Cloudflare only when you add, edit, delete, or click Sync."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {configured ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => syncMutation.mutate()}
                disabled={anyMutating}
              >
                <RefreshCw
                  className={cn('mr-1.5 h-3.5 w-3.5', syncRunning && 'animate-spin')}
                />
                {syncRunning ? 'Syncing…' : 'Sync from Cloudflare'}
              </Button>
            ) : null}
            {configured ? (
              <Button size="sm" onClick={openAddModal} disabled={anyMutating}>
                <Plus className="mr-1.5 h-3.5 w-3.5" />
                Add Endpoint
              </Button>
            ) : null}
          </div>
        }
      />

      {data && !configured ? (
        <Card className="border-warning/30 bg-warning/[0.04]">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm text-warning">
              <CloudOff className="h-4 w-4" />
              Cloudflare Tunnel Not Configured
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-xs text-muted">
            <p>{data.configError}</p>
            <div className="rounded-md border border-line bg-[#0a0c0f] p-3 font-mono text-[11px] text-ink">
              <div>SERVER_MANAGER_CF_ACCOUNT_ID=...</div>
              <div>SERVER_MANAGER_CF_TUNNEL_ID=...</div>
              <div>SERVER_MANAGER_CF_API_TOKEN=...</div>
            </div>
            <p className="text-subtle">
              Grant your API token <code className="text-ink">Account:Cloudflare Tunnel:Edit</code>{' '}
              (and <code className="text-ink">Zone:DNS:Edit</code> if you want automatic CNAME
              creation).
            </p>
          </CardContent>
        </Card>
      ) : null}

      {configured && data ? (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card>
              <CardContent className="pt-5">
                <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-subtle">
                  Tunnel
                </div>
                <div className="mt-1 truncate text-base font-semibold text-ink">
                  {data.tunnelName ?? '-'}
                </div>
                <div className="mt-0.5 truncate font-mono text-[10px] text-subtle">
                  {data.tunnelId}
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="flex items-center justify-between pt-5">
                <div>
                  <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-subtle">
                    Status
                  </div>
                  <div className="mt-1 flex items-center gap-2 text-base font-semibold capitalize text-ink">
                    <Cloud className="h-4 w-4 text-accent" />
                    {data.status ?? 'Local DB'}
                  </div>
                </div>
                <Badge
                  className={cn(
                    'capitalize',
                    data.status
                      ? statusBadgeClass(data.status)
                      : 'border-line bg-white/[0.04] text-muted',
                  )}
                >
                  {data.status ?? 'cached'}
                </Badge>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="pt-5">
                <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-subtle">
                  Active Connectors
                </div>
                <div className="mt-1 font-mono text-base font-semibold text-ink">
                  {data.connections.length}
                </div>
                <div className="mt-0.5 truncate font-mono text-[10px] text-subtle">
                  {data.connections.length > 0
                    ? data.connections.map((c) => c.coloName || c.originIp).join(', ')
                    : 'No active connections'}
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="pt-5">
                <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-subtle">
                  Endpoints
                </div>
                <div className="mt-1 font-mono text-base font-semibold text-ink">
                  {data.rules.length}
                </div>
                <div className="mt-0.5 truncate font-mono text-[10px] text-subtle">
                  {data.lastSyncedAt
                    ? `Synced ${relativeTime(data.lastSyncedAt)}`
                    : `Catch-all: ${data.catchAllService}`}
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Endpoints table */}
          <Card>
            <CardHeader className="pb-3">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <CardTitle className="flex items-center gap-2 text-sm">
                  <Globe className="h-4 w-4 text-accent" />
                  Published Endpoints
                </CardTitle>
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter hostname or service..."
                  className="h-8 w-56 text-xs"
                />
              </div>
            </CardHeader>
            <CardContent>
              {filteredRules.length === 0 ? (
                <div className="rounded-md border border-line bg-[#0a0c0f] px-4 py-8 text-center text-xs text-subtle">
                  {data.rules.length === 0
                    ? 'No public hostnames configured on this tunnel yet.'
                    : 'No endpoints match your filter.'}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-line font-mono text-[10px] uppercase tracking-[0.12em] text-subtle">
                        <th className="py-2 pr-3">Hostname</th>
                        <th className="py-2 pr-3">Path</th>
                        <th className="py-2 pr-3">Service</th>
                        <th className="py-2 pr-3">Origin Options</th>
                        <th className="py-2 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line/60">
                      {filteredRules.map((rule) => (
                        <tr
                          key={rule.id}
                          className="hover:bg-white/[0.02]"
                        >
                          <td className="py-2.5 pr-3 font-mono text-ink">
                            <a
                              href={`https://${rule.hostname.replace(/^\*\./, '')}${rule.path ?? ''}`}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1.5 hover:text-accent"
                            >
                              {rule.hostname}
                              <ExternalLink className="h-3 w-3 text-subtle" />
                            </a>
                          </td>
                          <td className="py-2.5 pr-3 font-mono text-muted">{rule.path ?? '*'}</td>
                          <td className="py-2.5 pr-3 font-mono text-success">{rule.service}</td>
                          <td className="py-2.5 pr-3 font-mono text-[11px] text-subtle">
                            {[
                              rule.noTlsVerify ? 'noTLSVerify' : null,
                              rule.httpHostHeader ? `Host: ${rule.httpHostHeader}` : null,
                            ]
                              .filter(Boolean)
                              .join(', ') || '-'}
                          </td>
                          <td className="py-2.5 text-right">
                            <div className="inline-flex items-center gap-1">
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 px-2 text-[11px] text-subtle hover:text-ink"
                                onClick={() => openEditModal(rule)}
                                disabled={anyMutating}
                                title="Edit endpoint"
                              >
                                <Pencil className="mr-1 h-3 w-3" />
                                Edit
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-7 w-7 text-subtle hover:text-danger"
                                onClick={() => {
                                  setDeleteDns(false);
                                  setDeleteTarget(rule);
                                }}
                                disabled={anyMutating}
                                title="Delete endpoint"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
        </>
      ) : null}

      {/* Add / Edit endpoint dialog */}
      <Dialog
        open={modalOpen}
        onOpenChange={(open) => {
          setModalOpen(open);
          if (!open) setEditingRule(null);
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{editingRule ? 'Edit Tunnel Endpoint' : 'Add Public Endpoint'}</DialogTitle>
            <DialogDescription>
              {editingRule
                ? 'Updates the Cloudflare Zero Trust tunnel ingress rule immediately.'
                : 'Exposes a local service through your Cloudflare Zero Trust tunnel.'}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSubmitModal}>
            <div className="space-y-4 px-5 py-4">
              <div className="grid gap-4 sm:grid-cols-3">
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="cf-hostname" className="text-xs">
                    Public Hostname
                  </Label>
                  <Input
                    id="cf-hostname"
                    required
                    value={formHostname}
                    onChange={(e) => setFormHostname(e.target.value)}
                    placeholder="app.example.com"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="cf-path" className="text-xs">
                    Path (optional)
                  </Label>
                  <Input
                    id="cf-path"
                    value={formPath}
                    onChange={(e) => setFormPath(e.target.value)}
                    placeholder="/api"
                  />
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="cf-service" className="text-xs">
                    Origin Service URL
                  </Label>
                  <Input
                    id="cf-service"
                    required
                    value={formService}
                    onChange={(e) => setFormService(e.target.value)}
                    placeholder="http://127.0.0.1:3000"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs">Quick-fill from Project</Label>
                  <Select
                    key={editingRule?.id ?? 'new'}
                    onValueChange={(selectedKey) => {
                      const match = projectPortOptions.find((opt) => opt.key === selectedKey);
                      if (match) setFormService(`http://127.0.0.1:${match.port}`);
                    }}
                    disabled={projectPortOptions.length === 0}
                  >
                    <SelectTrigger>
                      <SelectValue
                        placeholder={
                          projectPortOptions.length > 0 ? 'Pick project port' : 'No project ports'
                        }
                      />
                    </SelectTrigger>
                    <SelectContent>
                      {projectPortOptions.map((opt) => (
                        <SelectItem key={opt.key} value={opt.key}>
                          {opt.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="cf-host-header" className="text-xs">
                  HTTP Host Header (optional)
                </Label>
                <Input
                  id="cf-host-header"
                  value={formHostHeader}
                  onChange={(e) => setFormHostHeader(e.target.value)}
                  placeholder="localhost"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 rounded-md border border-line bg-[#0a0c0f] px-3.5 py-2.5">
                <div className="flex items-center gap-2.5">
                  <Switch
                    id="cf-no-tls"
                    checked={formNoTlsVerify}
                    onCheckedChange={setFormNoTlsVerify}
                  />
                  <Label htmlFor="cf-no-tls" className="text-xs text-muted">
                    No TLS Verify
                  </Label>
                </div>
                <div className="flex items-center gap-2.5">
                  <Switch
                    id="cf-sync-dns"
                    checked={formSyncDns}
                    onCheckedChange={setFormSyncDns}
                  />
                  <Label htmlFor="cf-sync-dns" className="text-xs text-muted">
                    {editingRule ? 'Sync DNS CNAME' : 'Auto-create DNS CNAME'}
                  </Label>
                </div>
              </div>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={addMutation.isPending || updateMutation.isPending}>
                {editingRule ? 'Save Endpoint' : 'Add Endpoint'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete confirmation */}
      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove endpoint {deleteTarget?.hostname}?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the ingress route from your Cloudflare Tunnel immediately.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="flex items-center gap-2.5 rounded-md border border-line bg-[#0a0c0f] px-3.5 py-2.5">
            <Switch id="delete-dns" checked={deleteDns} onCheckedChange={setDeleteDns} />
            <Label htmlFor="delete-dns" className="text-xs text-muted">
              Also delete matching proxied CNAME DNS record (if unused)
            </Label>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (deleteTarget) {
                  deleteMutation.mutate({ id: deleteTarget.id, deleteDns });
                }
                setDeleteTarget(null);
              }}
              className="bg-danger text-white hover:bg-danger/90"
            >
              Remove Endpoint
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
