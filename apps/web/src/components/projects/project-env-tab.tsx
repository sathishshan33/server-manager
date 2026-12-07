import * as React from 'react';
import {
  FileText,
  KeyRound,
  Lock,
  RefreshCw,
  Save,
  ShieldAlert,
  TriangleAlert,
} from 'lucide-react';
import type { ProjectDto, ProjectEnvResponse } from '@server-manager/shared';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ApiError, api } from '@/lib/api';
import { cn, relativeTime } from '@/lib/utils';
import { toast } from 'sonner';

interface UnlockState {
  token: string;
  expiresAt: string;
}

export function ProjectEnvTab({ project }: { project: ProjectDto }) {
  const [unlock, setUnlock] = React.useState<UnlockState | null>(null);
  const [password, setPassword] = React.useState('');
  const [unlocking, setUnlocking] = React.useState(false);
  const [env, setEnv] = React.useState<ProjectEnvResponse | null>(null);
  const [draft, setDraft] = React.useState('');
  const [saved, setSaved] = React.useState('');
  const [loading, setLoading] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const tokenRef = React.useRef<string | null>(null);
  const secureTransport = React.useMemo(() => {
    if (typeof window === 'undefined') return true;
    return window.isSecureContext || window.location.protocol === 'https:';
  }, []);

  const lock = React.useCallback(async () => {
    const token = tokenRef.current;
    tokenRef.current = null;
    setUnlock(null);
    setEnv(null);
    setDraft('');
    setSaved('');
    setPassword('');
    if (token) {
      await api.projects.env.lock(project.id, token).catch(() => undefined);
    }
  }, [project.id]);

  React.useEffect(() => {
    return () => {
      const token = tokenRef.current;
      tokenRef.current = null;
      if (token) void api.projects.env.lock(project.id, token).catch(() => undefined);
    };
  }, [project.id]);

  React.useEffect(() => {
    if (!unlock) return;
    const remaining = new Date(unlock.expiresAt).getTime() - Date.now();
    const timer = window.setTimeout(() => {
      void lock();
    }, Math.max(0, remaining));
    return () => window.clearTimeout(timer);
  }, [unlock, lock]);

  const loadFile = React.useCallback(
    async (token: string) => {
      setLoading(true);
      setError(null);
      try {
        const data = await api.projects.env.read(project.id, token);
        setEnv(data);
        setDraft(data.content);
        setSaved(data.content);
      } catch (loadError) {
        if (loadError instanceof ApiError && loadError.status === 401) {
          await lock();
          setError('Unlock expired. Verify your password again.');
        } else {
          setError(loadError instanceof Error ? loadError.message : 'Could not read .env');
        }
      } finally {
        setLoading(false);
      }
    },
    [project.id, lock],
  );

  const handleUnlock = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!password || unlocking) return;
    setUnlocking(true);
    setError(null);
    try {
      const result = await api.projects.env.unlock(project.id, password);
      tokenRef.current = result.token;
      setUnlock(result);
      setPassword('');
      await loadFile(result.token);
    } catch (unlockError) {
      setError(unlockError instanceof Error ? unlockError.message : 'Could not unlock .env');
    } finally {
      setUnlocking(false);
    }
  };

  const reload = async () => {
    if (!tokenRef.current) return;
    await loadFile(tokenRef.current);
  };

  const save = async () => {
    const token = tokenRef.current;
    if (!token || saving) return;
    setSaving(true);
    setError(null);
    try {
      const data = await api.projects.env.write(project.id, token, draft);
      setEnv(data);
      setSaved(data.content);
      setDraft(data.content);
      toast.success('.env saved', { description: project.name });
    } catch (saveError) {
      if (saveError instanceof ApiError && saveError.status === 401) {
        await lock();
        setError('Unlock expired. Verify your password again.');
      } else {
        setError(saveError instanceof Error ? saveError.message : 'Could not save .env');
      }
    } finally {
      setSaving(false);
    }
  };

  if (!unlock) {
    return (
      <div className="mx-auto w-full max-w-xl">
        <Card className="overflow-hidden">
          <CardHeader className="border-b border-line/70 pb-3.5">
            <div className="flex items-center gap-2">
              <div className="grid h-8 w-8 place-items-center rounded-md border border-warning/25 bg-warning/[0.08]">
                <Lock className="h-4 w-4 text-warning" />
              </div>
              <div>
                <CardTitle>Protected file</CardTitle>
                <p className="mt-0.5 text-[10.5px] leading-5 text-subtle">
                  The <span className="font-mono text-[10px]">.env</span> file can contain secrets.
                </p>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-4 p-5">
            {!secureTransport ? (
              <div className="rounded-md border border-danger/25 bg-danger/[0.06] px-3.5 py-3 text-[10.5px] leading-5 text-danger/90">
                <div className="flex items-center gap-1.5 font-medium">
                  <TriangleAlert className="h-3.5 w-3.5" />
                  HTTPS required
                </div>
                <p className="mt-1 text-danger/75">
                  This page is running over plain HTTP. Unlocking or editing .env would send your
                  password and file contents unencrypted. Open Server-manager over HTTPS (or
                  localhost) to continue.
                </p>
              </div>
            ) : (
              <>
                <div className="rounded-md border border-warning/20 bg-warning/[0.045] px-3.5 py-3 text-[10.5px] leading-5 text-warning/90">
                  <div className="flex items-center gap-1.5 font-medium">
                    <ShieldAlert className="h-3.5 w-3.5" />
                    Re-authentication required
                  </div>
                  <p className="mt-1 text-warning/75">
                    Confirm your admin password to unlock this project&apos;s file for 5 minutes.
                    The unlock is scoped to this project, expires automatically, and is discarded
                    when you leave this tab.
                  </p>
                </div>

                <form onSubmit={(event) => void handleUnlock(event)} className="space-y-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="env-unlock-password">Admin password</Label>
                    <div className="flex gap-2">
                      <Input
                        id="env-unlock-password"
                        type="password"
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                        placeholder="Enter your password"
                        autoComplete="current-password"
                        autoFocus
                      />
                      <Button type="submit" disabled={!password || unlocking}>
                        {unlocking ? (
                          <span className="h-3 w-3 animate-spin rounded-full border border-current border-t-transparent" />
                        ) : (
                          <KeyRound className="h-3.5 w-3.5" />
                        )}
                        Unlock
                      </Button>
                    </div>
                  </div>
                  {error ? (
                    <div className="rounded-md border border-danger/25 bg-danger/[0.06] px-3 py-2 text-[10.5px] text-danger/90">
                      {error}
                    </div>
                  ) : null}
                </form>
              </>
            )}
          </CardContent>
        </Card>
      </div>
    );
  }

  const dirty = draft !== saved;

  return (
    <Card className="overflow-hidden">
      <CardHeader className="flex-row items-center justify-between space-y-0 border-b border-line/70 pb-3.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="grid h-7 w-7 shrink-0 place-items-center rounded-md border border-line bg-elevated">
            <FileText className="h-3.5 w-3.5 text-subtle" />
          </div>
          <div className="min-w-0">
            <CardTitle className="truncate">.env</CardTitle>
            <p className="mt-0.5 truncate font-mono text-[9px] text-subtle">
              {project.installDirectory}/.env
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="hidden items-center gap-1 font-mono text-[9px] uppercase tracking-[0.06em] text-success sm:flex">
            <span className="h-1 w-1 rounded-full bg-success" />
            unlocked
          </span>
          <Button variant="outline" size="sm" onClick={() => void lock()}>
            <Lock className="h-3.5 w-3.5" />
            Lock
          </Button>
        </div>
      </CardHeader>

      <CardContent className="space-y-3 p-4">
        <div className="rounded-md border border-warning/20 bg-warning/[0.045] px-3 py-2 text-[10px] leading-5 text-warning/85">
          <div className="flex items-center gap-1.5 font-medium">
            <TriangleAlert className="h-3 w-3" />
            Secrets are visible while this tab is unlocked.
          </div>
          <p className="mt-0.5 text-warning/70">
            Editing this file affects applications that read .env themselves. Environment variables
            managed in Server-manager are stored separately.
          </p>
        </div>

        {!env?.exists ? (
          <div className="rounded-md border border-line/70 bg-white/[0.015] px-3 py-2 text-[10.5px] text-subtle">
            The file does not exist yet. Saving creates it.
          </div>
        ) : null}

        <Textarea
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          spellCheck={false}
          placeholder="# KEY=value"
          className="h-[460px] resize-y bg-[#080a0c] font-mono text-[12px] leading-6"
          aria-label="Project .env contents"
        />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-mono text-[9px] text-subtle">
            {env?.modifiedAt ? `Modified ${relativeTime(env.modifiedAt)}` : 'New file'}
            {dirty ? <span className="ml-2 text-warning/80">unsaved changes</span> : null}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={() => void reload()} disabled={loading}>
              <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
              Reload
            </Button>
            <Button size="sm" onClick={() => void save()} disabled={!dirty || saving}>
              {saving ? (
                <span className="h-3 w-3 animate-spin rounded-full border border-current border-t-transparent" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              Save .env
            </Button>
          </div>
        </div>

        {error ? (
          <div className="rounded-md border border-danger/25 bg-danger/[0.06] px-3 py-2 text-[10.5px] text-danger/90">
            {error}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
