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
import { useProjects } from '@/hooks/use-queries';
import {
  useAddTunnelRule,
  useDeleteTunnelRule,
  useTunnelStatus,
  useUpdateTunnelRule,
} from '@/hooks/use-tunnels';
import { cn } from '@/lib/utils';

function statusBadgeClass(status: string | null | undefined): string {
  if (status === 'healthy') return 'border-success/30 bg-success/10 text-success';
  if (status === 'degraded') return 'border-warning/30 bg-warning/10 text-warning';
  return 'border-danger/30 bg-danger/10 text-danger';
}

export function TunnelsPage() {
  const tunnelQuery = useTunnelStatus();
  const projectsQuery = useProjects();
  const addMutation = useAddTunnelRule();
  const updateMutation = useUpdateTunnelRule();
  const deleteMutation = useDeleteTunnelRule();

  const data = tunnelQuery.data;
  const configured = data?.configured ?? false;

  // Add endpoint form
  const [hostname, setHostname] = React.useState('');
  const [path, setPath] = React.useState('');
  const [service, setService] = React.useState('');
  const [httpHostHeader, setHttpHostHeader] = React.useState('');
  const [noTlsVerify, setNoTlsVerify] = React.useState(false);
  const [syncDns, setSyncDns] = React.useState(true);
  const [search, setSearch] = React.useState('');

  // Edit dialog state
  const [editingRule, setEditingRule] = React.useState<CloudflareIngressRule | null>(null);
  const [editHostname, setEditHostname] = React.useState('');
  const [editPath, setEditPath] = React.useState('');
  const [editService, setEditService] = React.useState('');
  const [editHostHeader, setEditHostHeader] = React.useState('');
  const [editNoTlsVerify, setEditNoTlsVerify] = React.useState(false);
  const [editSyncDns, setEditSyncDns] = React.useState(false);

  // Delete dialog state
  const [deleteTarget, setDeleteTarget] = React.useState<CloudflareIngressRule | null>(null);
  const [deleteDns, setDeleteDns] = React.useState(false);

  const projectsWithPorts = React.useMemo(
    () => (projectsQuery.data ?? []).filter((p) => p.port !== null && p.port !== undefined),
    [projectsQuery.data],
  );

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

  const anyMutating =
    addMutation.isPending || updateMutation.isPending || deleteMutation.isPending;

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload: CloudflareIngressInput = {
      hostname: hostname.trim(),
      path: path.trim() || undefined,
      service: service.trim(),
      noTlsVerify,
      httpHostHeader: httpHostHeader.trim() || undefined,
      syncDns,
    };
    await addMutation.mutateAsync(payload);
    setHostname('');
    setPath('');
    setService('');
    setHttpHostHeader('');
    setNoTlsVerify(false);
  };

  const openEdit = (rule: CloudflareIngressRule) => {
    setEditingRule(rule);
    setEditHostname(rule.hostname);
    setEditPath(rule.path ?? '');
    setEditService(rule.service);
    setEditHostHeader(rule.httpHostHeader ?? '');
    setEditNoTlsVerify(rule.noTlsVerify);
    setEditSyncDns(false);
  };

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingRule) return;
    await updateMutation.mutateAsync({
      index: editingRule.index,
      payload: {
        hostname: editHostname.trim(),
        path: editPath.trim() || undefined,
        service: editService.trim(),
        noTlsVerify: editNoTlsVerify,
        httpHostHeader: editHostHeader.trim() || undefined,
        syncDns: editSyncDns,
      },
    });
    setEditingRule(null);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Edge Routing"
        title="Cloudflare Tunnel"
        description="Manage Zero Trust remotely-managed tunnel endpoints and public hostnames."
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={() => tunnelQuery.refetch()}
            disabled={tunnelQuery.isFetching}
          >
            <RefreshCw
              className={cn('mr-1.5 h-3.5 w-3.5', tunnelQuery.isFetching && 'animate-spin')}
            />
            Refresh
          </Button>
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
                    {data.status ?? 'unknown'}
                  </div>
                </div>
                <Badge className={cn('capitalize', statusBadgeClass(data.status))}>
                  {data.status ?? 'unknown'}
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
                  Catch-all: {data.catchAllService}
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Add endpoint */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-sm">
                <Plus className="h-4 w-4 text-accent" />
                Add Public Endpoint
              </CardTitle>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleAdd} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <div className="space-y-1.5">
                  <Label className="text-xs">Public Hostname</Label>
                  <Input
                    required
                    value={hostname}
                    onChange={(e) => setHostname(e.target.value)}
                    placeholder="app.example.com"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label className="text-xs">Path (optional)</Label>
                  <Input
                    value={path}
                    onChange={(e) => setPath(e.target.value)}
                    placeholder="/api"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label className="text-xs">Origin Service URL</Label>
                  <Input
                    required
                    value={service}
                    onChange={(e) => setService(e.target.value)}
                    placeholder="http://127.0.0.1:3000"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label className="text-xs">Quick-fill from Project</Label>
                  <Select
                    value=""
                    onValueChange={(port) => {
                      if (port) setService(`http://127.0.0.1:${port}`);
                    }}
                    disabled={projectsWithPorts.length === 0}
                  >
                    <SelectTrigger>
                      <SelectValue
                        placeholder={
                          projectsWithPorts.length > 0 ? 'Pick project port' : 'No project ports'
                        }
                      />
                    </SelectTrigger>
                    <SelectContent>
                      {projectsWithPorts.map((p) => (
                        <SelectItem key={p.id} value={String(p.port)}>
                          {p.name} (:{p.port})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1.5">
                  <Label className="text-xs">HTTP Host Header (optional)</Label>
                  <Input
                    value={httpHostHeader}
                    onChange={(e) => setHttpHostHeader(e.target.value)}
                    placeholder="localhost"
                  />
                </div>

                <div className="flex items-center gap-2.5 pt-6">
                  <Switch
                    id="add-no-tls"
                    checked={noTlsVerify}
                    onCheckedChange={setNoTlsVerify}
                  />
                  <Label htmlFor="add-no-tls" className="text-xs text-muted">
                    No TLS Verify
                  </Label>
                </div>

                <div className="flex items-center gap-2.5 pt-6">
                  <Switch id="add-sync-dns" checked={syncDns} onCheckedChange={setSyncDns} />
                  <Label htmlFor="add-sync-dns" className="text-xs text-muted">
                    Auto-create DNS CNAME
                  </Label>
                </div>

                <div className="flex items-end">
                  <Button type="submit" className="w-full" disabled={anyMutating}>
                    <Plus className="mr-1.5 h-3.5 w-3.5" />
                    Add Endpoint
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>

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
                        <tr key={`${rule.index}-${rule.hostname}-${rule.path ?? ''}`} className="hover:bg-white/[0.02]">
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
                                size="icon"
                                className="h-7 w-7 text-subtle hover:text-ink"
                                onClick={() => openEdit(rule)}
                                disabled={anyMutating}
                                title="Edit endpoint"
                              >
                                <Pencil className="h-3.5 w-3.5" />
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

      {/* Edit endpoint dialog */}
      <Dialog
        open={editingRule !== null}
        onOpenChange={(open) => {
          if (!open) setEditingRule(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit Tunnel Endpoint</DialogTitle>
            <DialogDescription>
              Updates the Cloudflare Zero Trust tunnel ingress rule immediately.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleUpdate} className="space-y-4">
            <div className="space-y-1.5">
              <Label className="text-xs">Public Hostname</Label>
              <Input
                required
                value={editHostname}
                onChange={(e) => setEditHostname(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Path (optional)</Label>
              <Input value={editPath} onChange={(e) => setEditPath(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Origin Service URL</Label>
              <Input
                required
                value={editService}
                onChange={(e) => setEditService(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">HTTP Host Header (optional)</Label>
              <Input
                value={editHostHeader}
                onChange={(e) => setEditHostHeader(e.target.value)}
              />
            </div>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Switch
                  id="edit-no-tls"
                  checked={editNoTlsVerify}
                  onCheckedChange={setEditNoTlsVerify}
                />
                <Label htmlFor="edit-no-tls" className="text-xs text-muted">
                  No TLS Verify
                </Label>
              </div>
              <div className="flex items-center gap-2">
                <Switch
                  id="edit-sync-dns"
                  checked={editSyncDns}
                  onCheckedChange={setEditSyncDns}
                />
                <Label htmlFor="edit-sync-dns" className="text-xs text-muted">
                  Sync DNS CNAME
                </Label>
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setEditingRule(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={updateMutation.isPending}>
                Save Endpoint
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
          <div className="flex items-center gap-2.5 py-2">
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
                  deleteMutation.mutate({ index: deleteTarget.index, deleteDns });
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
