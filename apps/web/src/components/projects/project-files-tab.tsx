import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  ChevronRight,
  FileCode2,
  FilePlus2,
  FileText,
  Folder,
  KeyRound,
  Link2,
  Lock,
  Mail,
  MoreVertical,
  RefreshCw,
  Save,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  TriangleAlert,
} from 'lucide-react';
import type {
  ProjectDto,
  ProjectFileEntry,
  ProjectFileResponse,
  ProjectFilesUnlockStatusResponse,
} from '@server-manager/shared';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ApiError, api, getProjectFilesToken, setProjectFilesToken } from '@/lib/api';
import { cn, formatBytes, relativeTime } from '@/lib/utils';
import { toast } from 'sonner';

interface UnlockState {
  token: string;
  expiresAt: string;
}

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export function ProjectFilesTab({ project }: { project: ProjectDto }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = React.useState<ProjectFilesUnlockStatusResponse | null>(null);
  const [statusLoading, setStatusLoading] = React.useState(true);
  const [unlock, setUnlock] = React.useState<UnlockState | null>(null);
  const [openMenuPath, setOpenMenuPath] = React.useState<string | null>(null);
  const [togglingBackupPath, setTogglingBackupPath] = React.useState<string | null>(null);

  const [password, setPassword] = React.useState('');
  const [otpCode, setOtpCode] = React.useState('');
  const [sendingCode, setSendingCode] = React.useState(false);
  const [verifying, setVerifying] = React.useState(false);
  const [nowMs, setNowMs] = React.useState(() => Date.now());

  const [currentDir, setCurrentDir] = React.useState('');
  const [entries, setEntries] = React.useState<ProjectFileEntry[]>([]);
  const [listLoading, setListLoading] = React.useState(false);
  const [filterQuery, setFilterQuery] = React.useState('');

  const [activeFile, setActiveFile] = React.useState<ProjectFileResponse | null>(null);
  const [draft, setDraft] = React.useState('');
  const [savedContent, setSavedContent] = React.useState('');
  const [fileLoading, setFileLoading] = React.useState(false);
  const [saving, setSaving] = React.useState(false);

  const [creatingFile, setCreatingFile] = React.useState(false);
  const [newFilePath, setNewFilePath] = React.useState('');

  const [error, setError] = React.useState<string | null>(null);
  const tokenRef = React.useRef<string | null>(getProjectFilesToken(project.id));

  const secureTransport = React.useMemo(() => {
    if (typeof window === 'undefined') return true;
    return window.isSecureContext || window.location.protocol === 'https:';
  }, []);

  const refreshStatus = React.useCallback(async () => {
    const stored = tokenRef.current ?? getProjectFilesToken(project.id);
    try {
      const data = await api.projects.files.status(project.id, stored);
      setStatus(data);
      if (data.unlocked && data.unlockExpiresAt && stored) {
        tokenRef.current = stored;
        setUnlock({ token: stored, expiresAt: data.unlockExpiresAt });
      } else if (stored) {
        tokenRef.current = null;
        setProjectFilesToken(project.id, null);
        setUnlock(null);
      }
    } catch {
      // Ignore transient status errors
    } finally {
      setStatusLoading(false);
    }
  }, [project.id]);

  React.useEffect(() => {
    tokenRef.current = getProjectFilesToken(project.id);
    void refreshStatus();
  }, [project.id, refreshStatus]);

  React.useEffect(() => {
    if (unlock) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [unlock]);

  const lock = React.useCallback(async () => {
    const token = tokenRef.current;
    tokenRef.current = null;
    setProjectFilesToken(project.id, null);
    setUnlock(null);
    setPassword('');
    setOtpCode('');
    setCurrentDir('');
    setEntries([]);
    setFilterQuery('');
    setActiveFile(null);
    setDraft('');
    setSavedContent('');
    setCreatingFile(false);
    setNewFilePath('');
    await api.projects.files.lock(project.id, token).catch(() => undefined);
    await refreshStatus();
  }, [project.id, refreshStatus]);

  React.useEffect(() => {
    if (!unlock) return;
    const remaining = new Date(unlock.expiresAt).getTime() - Date.now();
    const timer = window.setTimeout(() => {
      void lock();
      toast.info('Files tab locked after timeout');
    }, Math.max(0, remaining));
    return () => window.clearTimeout(timer);
  }, [unlock, lock]);

  const loadDirectory = React.useCallback(
    async (token: string, dirPath: string) => {
      setListLoading(true);
      setError(null);
      try {
        const result = await api.projects.files.list(project.id, token, dirPath);
        setCurrentDir(result.directory);
        setEntries(result.entries);
      } catch (loadError) {
        if (loadError instanceof ApiError && loadError.status === 401) {
          await lock();
          setError('Unlock expired. Verify your password and OTP code again.');
        } else {
          setError(loadError instanceof Error ? loadError.message : 'Could not list project files');
        }
      } finally {
        setListLoading(false);
      }
    },
    [project.id, lock],
  );

  const openFile = React.useCallback(
    async (filePath: string) => {
      const token = tokenRef.current;
      if (!token) return;
      if (draft !== savedContent && !window.confirm('Discard unsaved changes in the current file?')) {
        return;
      }
      setFileLoading(true);
      setError(null);
      try {
        const data = await api.projects.files.read(project.id, token, filePath);
        setActiveFile(data);
        setDraft(data.content);
        setSavedContent(data.content);
      } catch (loadError) {
        if (loadError instanceof ApiError && loadError.status === 401) {
          await lock();
          setError('Unlock expired. Verify your password and OTP code again.');
        } else {
          setError(loadError instanceof Error ? loadError.message : 'Could not open file');
        }
      } finally {
        setFileLoading(false);
      }
    },
    [project.id, draft, savedContent, lock],
  );

  const saveFile = React.useCallback(async () => {
    const token = tokenRef.current;
    if (!token || !activeFile || saving) return;
    setSaving(true);
    setError(null);
    try {
      const data = await api.projects.files.write(project.id, token, activeFile.path, draft);
      setActiveFile(data);
      setDraft(data.content);
      setSavedContent(data.content);
      toast.success(`Saved ${data.path}`);
      await loadDirectory(token, currentDir);
    } catch (saveError) {
      if (saveError instanceof ApiError && saveError.status === 401) {
        await lock();
        setError('Unlock expired. Verify your password and OTP code again.');
      } else {
        setError(saveError instanceof Error ? saveError.message : 'Could not save file');
      }
    } finally {
      setSaving(false);
    }
  }, [project.id, activeFile, draft, saving, currentDir, loadDirectory, lock]);

  const handleSendCode = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (!password || sendingCode) return;
    setSendingCode(true);
    setError(null);
    try {
      const res = await api.projects.files.sendCode(project.id, password);
      setOtpCode('');
      setStatus((prev) =>
        prev
          ? {
              ...prev,
              challengePending: true,
              challengeExpiresAt: res.expiresAt,
              resendAvailableAt: res.resendAvailableAt,
            }
          : prev,
      );
      toast.success(`6-digit code sent to ${res.maskedEmail}`);
    } catch (sendError) {
      setError(sendError instanceof Error ? sendError.message : 'Failed to send verification code');
    } finally {
      setSendingCode(false);
    }
  };

  React.useEffect(() => {
    if (!unlock) return;
    void loadDirectory(unlock.token, '');
  }, [unlock, loadDirectory]);

  const handleVerify = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!/^\d{6}$/.test(otpCode.trim()) || verifying) return;
    setVerifying(true);
    setError(null);
    try {
      const result = await api.projects.files.verifyCode(project.id, otpCode.trim());
      tokenRef.current = result.token;
      setProjectFilesToken(project.id, result.token);
      setUnlock(result);
      setPassword('');
      setOtpCode('');
      toast.success('Project files unlocked');
    } catch (verifyError) {
      setError(verifyError instanceof Error ? verifyError.message : 'Verification failed');
    } finally {
      setVerifying(false);
    }
  };

  const handleToggleBackup = React.useCallback(
    async (entry: ProjectFileEntry) => {
      const token = tokenRef.current;
      if (!token || togglingBackupPath) return;
      const nextEnabled = !entry.backupBeforeDeploy;
      setTogglingBackupPath(entry.path);
      setOpenMenuPath(null);
      setError(null);
      try {
        await api.projects.files.setBackup(project.id, token, entry.path, nextEnabled);
        setEntries((current) =>
          current.map((item) =>
            item.path === entry.path ? { ...item, backupBeforeDeploy: nextEnabled } : item,
          ),
        );
        void queryClient.invalidateQueries({ queryKey: ['project', project.id] });
        void queryClient.invalidateQueries({ queryKey: ['projects'] });
        toast.success(
          nextEnabled
            ? `Marked ${entry.name} for backup before deploy`
            : `Removed ${entry.name} from deploy backups`,
        );
      } catch (toggleError) {
        if (toggleError instanceof ApiError && toggleError.status === 401) {
          await lock();
          setError('Unlock expired. Verify your password and OTP code again.');
        } else {
          setError(
            toggleError instanceof Error ? toggleError.message : 'Could not update backup setting',
          );
        }
      } finally {
        setTogglingBackupPath(null);
      }
    },
    [project.id, queryClient, togglingBackupPath, lock],
  );

  const handleCreateNewFile = (event: React.FormEvent) => {
    event.preventDefault();
    const cleaned = newFilePath.trim().replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleaned) return;
    if (draft !== savedContent && !window.confirm('Discard unsaved changes in the current file?')) {
      return;
    }
    const targetPath = currentDir ? `${currentDir}/${cleaned}` : cleaned;
    setActiveFile({
      path: targetPath,
      name: targetPath.split('/').pop() ?? targetPath,
      exists: false,
      content: '',
      size: 0,
      modifiedAt: null,
    });
    setDraft('');
    setSavedContent('');
    setCreatingFile(false);
    setNewFilePath('');
    setError(null);
  };

  const challengeExpiresMs = status?.challengeExpiresAt
    ? new Date(status.challengeExpiresAt).getTime()
    : 0;
  const resendAvailableMs = status?.resendAvailableAt
    ? new Date(status.resendAvailableAt).getTime()
    : 0;
  const challengeRemainingMs = Math.max(0, challengeExpiresMs - nowMs);
  const resendRemainingMs = Math.max(0, resendAvailableMs - nowMs);
  const hasActiveChallenge = Boolean(status?.challengePending && challengeRemainingMs > 0);
  const challengeExpired = Boolean(status?.challengeExpiresAt && challengeRemainingMs === 0);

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
                <CardTitle>Protected project files</CardTitle>
                <p className="mt-0.5 text-[10.5px] leading-5 text-subtle">
                  Password and a fresh email OTP are required to browse or edit project files.
                </p>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-4 p-5 text-xs">
            {!secureTransport ? (
              <div className="rounded-md border border-danger/25 bg-danger/[0.06] px-3.5 py-3 text-[10.5px] leading-5 text-danger/90">
                <div className="flex items-center gap-1.5 font-medium">
                  <TriangleAlert className="h-3.5 w-3.5" />
                  HTTPS required
                </div>
                <p className="mt-1 text-danger/75">
                  This page is running over plain HTTP. Unlocking or editing project files would
                  send your password and file contents unencrypted. Open Server-manager over HTTPS
                  (or localhost) to continue.
                </p>
              </div>
            ) : statusLoading ? (
              <div className="text-subtle">Checking 2FA status...</div>
            ) : !status?.configuredEmail ? (
              <div className="space-y-2 rounded-md border border-warning/30 bg-warning/[0.04] p-3 text-muted">
                <div className="font-medium text-warning">2FA email not configured</div>
                <p>
                  Set <code className="text-ink">SERVER_MANAGER_FIREWALL_2FA_EMAIL</code> in{' '}
                  <code className="text-ink">.env</code> and restart{' '}
                  <code className="text-ink">server-manager</code> to enable Files access.
                </p>
              </div>
            ) : !status.smtpConfigured ? (
              <div className="space-y-2 rounded-md border border-warning/30 bg-warning/[0.04] p-3 text-muted">
                <div className="font-medium text-warning">SMTP not configured</div>
                <p>
                  Set <code className="text-ink">SERVER_MANAGER_SMTP_HOST</code> (and credentials)
                  in <code className="text-ink">.env</code> and restart{' '}
                  <code className="text-ink">server-manager</code> so 6-digit codes can be sent to{' '}
                  <span className="font-mono text-ink">{status.configuredEmail}</span>.
                </p>
              </div>
            ) : (
              <>
                <div className="rounded-md border border-warning/20 bg-warning/[0.045] px-3.5 py-3 text-[10.5px] leading-5 text-warning/90">
                  <div className="flex items-center gap-1.5 font-medium">
                    <ShieldAlert className="h-3.5 w-3.5" />
                    Two-step verification required
                  </div>
                  <p className="mt-1 text-warning/75">
                    Confirm your admin password to send a new 6-digit code to{' '}
                    <span className="font-mono text-warning">{status.configuredEmail}</span>. The
                    unlock token stays valid for 5 minutes across tab switches, or until you lock
                    it manually.
                  </p>
                </div>

                {!hasActiveChallenge && !challengeExpired ? (
                  <form onSubmit={(event) => void handleSendCode(event)} className="space-y-3">
                    <div className="space-y-1.5">
                      <Label htmlFor="files-unlock-password">Admin password</Label>
                      <Input
                        id="files-unlock-password"
                        type="password"
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                        placeholder="Enter your password"
                        autoComplete="current-password"
                        autoFocus
                      />
                    </div>
                    <Button type="submit" className="w-full" disabled={!password || sendingCode}>
                      <Mail className="h-3.5 w-3.5" />
                      {sendingCode ? 'Verifying & sending code...' : 'Verify password & send OTP'}
                    </Button>
                  </form>
                ) : (
                  <form onSubmit={(event) => void handleVerify(event)} className="space-y-3">
                    <div className="flex items-center justify-between rounded-md border border-line bg-[#0a0c0f] px-3 py-2">
                      <span className="text-subtle">
                        {hasActiveChallenge ? 'Code expires in' : 'Code expired'}
                      </span>
                      <span
                        className={cn(
                          'font-mono text-xs font-semibold',
                          hasActiveChallenge ? 'text-accent' : 'text-danger',
                        )}
                      >
                        {hasActiveChallenge ? formatCountdown(challengeRemainingMs) : '00:00'}
                      </span>
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="files-otp">6-digit verification code</Label>
                      <Input
                        id="files-otp"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        value={otpCode}
                        onChange={(event) =>
                          setOtpCode(event.target.value.replace(/\D/g, '').slice(0, 6))
                        }
                        placeholder="000000"
                        className="text-center font-mono text-base tracking-[0.35em]"
                        autoFocus
                      />
                    </div>

                    <div className="flex gap-2">
                      <Button
                        type="submit"
                        className="flex-1"
                        disabled={!hasActiveChallenge || otpCode.length !== 6 || verifying}
                      >
                        <KeyRound className="h-3.5 w-3.5" />
                        {verifying ? 'Verifying...' : 'Verify & Unlock'}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={
                          sendingCode ||
                          !password ||
                          (hasActiveChallenge && resendRemainingMs > 0)
                        }
                        onClick={() => void handleSendCode()}
                      >
                        {hasActiveChallenge && resendRemainingMs > 0
                          ? `Resend (${Math.ceil(resendRemainingMs / 1000)}s)`
                          : 'Resend code'}
                      </Button>
                    </div>

                    {!password ? (
                      <button
                        type="button"
                        onClick={() => {
                          setStatus((prev) =>
                            prev
                              ? { ...prev, challengePending: false, challengeExpiresAt: null }
                              : prev,
                          );
                          setOtpCode('');
                        }}
                        className="text-[10.5px] text-subtle underline-offset-2 hover:text-ink hover:underline"
                      >
                        Need a new code? Re-enter password
                      </button>
                    ) : null}
                  </form>
                )}

                {error ? (
                  <div className="rounded-md border border-danger/25 bg-danger/[0.06] px-3 py-2 text-[10.5px] text-danger/90">
                    {error}
                  </div>
                ) : null}
              </>
            )}
          </CardContent>
        </Card>
      </div>
    );
  }

  const dirty = activeFile !== null && draft !== savedContent;
  const breadcrumbs = currentDir ? currentDir.split('/') : [];
  const filteredEntries = filterQuery.trim()
    ? entries.filter((entry) =>
        entry.name.toLowerCase().includes(filterQuery.trim().toLowerCase()),
      )
    : entries;

  const parentDir = breadcrumbs.length > 0 ? breadcrumbs.slice(0, -1).join('/') : '';

  return (
    <Card className="overflow-hidden">
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0 border-b border-line/70 pb-3.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="grid h-7 w-7 shrink-0 place-items-center rounded-md border border-line bg-elevated">
            <FileCode2 className="h-3.5 w-3.5 text-subtle" />
          </div>
          <div className="min-w-0">
            <CardTitle className="truncate">Files</CardTitle>
            <p className="mt-0.5 truncate font-mono text-[9px] text-subtle">
              {project.installDirectory}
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

      <CardContent className="p-0">
        {error ? (
          <div className="border-b border-danger/25 bg-danger/[0.06] px-4 py-2 text-[10.5px] text-danger/90">
            {error}
          </div>
        ) : null}

        <div className="grid min-h-[540px] grid-cols-1 lg:grid-cols-[290px_1fr]">
          {/* Left pane: File browser */}
          <div className="flex flex-col border-b border-line/70 lg:border-b-0 lg:border-r">
            <div className="flex items-center justify-between gap-1 border-b border-line/60 px-3 py-2">
              <div className="flex min-w-0 items-center gap-1 overflow-x-auto font-mono text-[10px] text-subtle">
                <button
                  type="button"
                  onClick={() => tokenRef.current && void loadDirectory(tokenRef.current, '')}
                  className={cn(
                    'shrink-0 rounded px-1 py-0.5 hover:bg-white/[0.05] hover:text-ink',
                    currentDir === '' && 'text-ink',
                  )}
                >
                  /
                </button>
                {breadcrumbs.map((segment, index) => {
                  const segPath = breadcrumbs.slice(0, index + 1).join('/');
                  const isLast = index === breadcrumbs.length - 1;
                  return (
                    <React.Fragment key={segPath}>
                      <ChevronRight className="h-3 w-3 shrink-0 opacity-40" />
                      <button
                        type="button"
                        onClick={() =>
                          tokenRef.current && void loadDirectory(tokenRef.current, segPath)
                        }
                        className={cn(
                          'shrink-0 rounded px-1 py-0.5 hover:bg-white/[0.05] hover:text-ink',
                          isLast && 'text-ink',
                        )}
                      >
                        {segment}
                      </button>
                    </React.Fragment>
                  );
                })}
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6"
                  title="New file"
                  onClick={() => setCreatingFile((prev) => !prev)}
                >
                  <FilePlus2 className="h-3.5 w-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6"
                  title="Refresh directory"
                  disabled={listLoading}
                  onClick={() =>
                    tokenRef.current && void loadDirectory(tokenRef.current, currentDir)
                  }
                >
                  <RefreshCw className={cn('h-3 w-3', listLoading && 'animate-spin')} />
                </Button>
              </div>
            </div>

            {creatingFile ? (
              <form
                onSubmit={handleCreateNewFile}
                className="flex items-center gap-1.5 border-b border-line/60 bg-white/[0.02] px-2.5 py-2"
              >
                <Input
                  value={newFilePath}
                  onChange={(event) => setNewFilePath(event.target.value)}
                  placeholder="e.g. .env.local or config/a.json"
                  className="h-7 text-[11px]"
                  autoFocus
                />
                <Button type="submit" size="sm" className="h-7 px-2 text-[10px]">
                  Create
                </Button>
              </form>
            ) : null}

            <div className="border-b border-line/60 px-2.5 py-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-subtle" />
                <Input
                  value={filterQuery}
                  onChange={(event) => setFilterQuery(event.target.value)}
                  placeholder="Filter files..."
                  className="h-7 pl-7 text-[11px]"
                />
              </div>
            </div>

            <div className="max-h-[440px] flex-1 overflow-y-auto p-1.5">
              {currentDir ? (
                <button
                  type="button"
                  onClick={() => tokenRef.current && void loadDirectory(tokenRef.current, parentDir)}
                  className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[11.5px] text-subtle hover:bg-white/[0.04] hover:text-ink"
                >
                  <ArrowLeft className="h-3.5 w-3.5 shrink-0" />
                  <span>..</span>
                </button>
              ) : null}

              {listLoading && entries.length === 0 ? (
                <div className="px-2 py-4 text-center text-[11px] text-subtle">Loading files...</div>
              ) : filteredEntries.length === 0 ? (
                <div className="px-2 py-4 text-center text-[11px] text-subtle">
                  {filterQuery ? 'No matching files' : 'Empty directory'}
                </div>
              ) : (
                filteredEntries.map((entry) => {
                  const isActive = activeFile?.path === entry.path;
                  const canToggleBackup = entry.type === 'file' && !entry.isSymlink;

                  return (
                    <div
                      key={entry.path}
                      className={cn(
                        'group flex w-full items-center gap-1 rounded transition-colors',
                        entry.isSymlink
                          ? 'text-subtle/50'
                          : isActive
                            ? 'bg-accent/15 text-ink'
                            : 'text-muted hover:bg-white/[0.04] hover:text-ink',
                      )}
                      onContextMenu={(event) => {
                        if (!canToggleBackup) return;
                        event.preventDefault();
                        setOpenMenuPath(entry.path);
                      }}
                    >
                      <button
                        type="button"
                        disabled={entry.isSymlink}
                        onClick={() => {
                          if (entry.type === 'directory') {
                            if (tokenRef.current) {
                              setFilterQuery('');
                              void loadDirectory(tokenRef.current, entry.path);
                            }
                          } else {
                            void openFile(entry.path);
                          }
                        }}
                        className={cn(
                          'flex min-w-0 flex-1 items-center justify-between gap-2 px-2 py-1.5 text-left text-[11.5px]',
                          entry.isSymlink && 'cursor-not-allowed',
                        )}
                        title={
                          entry.isSymlink
                            ? 'Symlinks cannot be opened'
                            : entry.backupBeforeDeploy
                              ? `${entry.path} (backed up before deploy)`
                              : entry.path
                        }
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          {entry.isSymlink ? (
                            <Link2 className="h-3.5 w-3.5 shrink-0 opacity-50" />
                          ) : entry.type === 'directory' ? (
                            <Folder className="h-3.5 w-3.5 shrink-0 text-accent/80" />
                          ) : entry.backupBeforeDeploy ? (
                            <ShieldCheck
                              className="h-3.5 w-3.5 shrink-0 text-success"
                              aria-label="Backed up before deploy"
                            />
                          ) : (
                            <FileText className="h-3.5 w-3.5 shrink-0 text-subtle" />
                          )}
                          <span className="truncate">{entry.name}</span>
                        </span>
                        {entry.type === 'file' && !entry.isSymlink ? (
                          <span className="shrink-0 font-mono text-[9px] text-subtle/70">
                            {formatBytes(entry.size)}
                          </span>
                        ) : null}
                      </button>

                      {canToggleBackup ? (
                        <DropdownMenu
                          open={openMenuPath === entry.path}
                          onOpenChange={(open) => setOpenMenuPath(open ? entry.path : null)}
                        >
                          <DropdownMenuTrigger asChild>
                            <button
                              type="button"
                              aria-label={`Actions for ${entry.name}`}
                              className={cn(
                                'mr-1 grid h-6 w-6 shrink-0 place-items-center rounded text-subtle transition-opacity hover:bg-white/[0.08] hover:text-ink',
                                openMenuPath === entry.path || entry.backupBeforeDeploy
                                  ? 'opacity-100'
                                  : 'opacity-0 group-hover:opacity-100 focus:opacity-100',
                              )}
                              onClick={(event) => event.stopPropagation()}
                            >
                              <MoreVertical className="h-3 w-3" />
                            </button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-56">
                            <DropdownMenuItem
                              disabled={togglingBackupPath === entry.path}
                              onSelect={() => void handleToggleBackup(entry)}
                            >
                              {entry.backupBeforeDeploy ? (
                                <>
                                  <ShieldOff className="h-3.5 w-3.5 text-warning" />
                                  Remove backup before deploy
                                </>
                              ) : (
                                <>
                                  <ShieldCheck className="h-3.5 w-3.5 text-success" />
                                  Mark as backup before deploy
                                </>
                              )}
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      ) : null}
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Right pane: Editor */}
          <div className="flex flex-col">
            {!activeFile ? (
              <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
                <FileText className="mb-2.5 h-8 w-8 text-subtle/40" />
                <div className="text-[13px] font-medium text-ink">Select a file to edit</div>
                <p className="mt-1 max-w-sm text-[11px] text-subtle">
                  Browse any folder inside the project root on the left, or click the new file icon
                  to create one.
                </p>
              </div>
            ) : (
              <div className="flex flex-1 flex-col gap-3 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate font-mono text-[12px] font-medium text-ink">
                      {activeFile.path}
                    </div>
                    <div className="font-mono text-[9.5px] text-subtle">
                      {activeFile.exists && activeFile.modifiedAt
                        ? `Modified ${relativeTime(activeFile.modifiedAt)} · ${formatBytes(activeFile.size)}`
                        : 'New file — saving creates it'}
                      {dirty ? <span className="ml-2 text-warning/85">unsaved changes</span> : null}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {activeFile.exists ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={fileLoading}
                        onClick={() => void openFile(activeFile.path)}
                      >
                        <RefreshCw className={cn('h-3.5 w-3.5', fileLoading && 'animate-spin')} />
                        Reload
                      </Button>
                    ) : null}
                    <Button size="sm" onClick={() => void saveFile()} disabled={!dirty || saving}>
                      {saving ? (
                        <span className="h-3 w-3 animate-spin rounded-full border border-current border-t-transparent" />
                      ) : (
                        <Save className="h-3.5 w-3.5" />
                      )}
                      Save
                    </Button>
                  </div>
                </div>

                <Textarea
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
                      event.preventDefault();
                      if (dirty && !saving) void saveFile();
                    }
                  }}
                  spellCheck={false}
                  disabled={fileLoading}
                  placeholder="File contents..."
                  className="min-h-[430px] flex-1 resize-y bg-[#080a0c] font-mono text-[12px] leading-6"
                  aria-label={`Editing ${activeFile.path}`}
                />
              </div>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
