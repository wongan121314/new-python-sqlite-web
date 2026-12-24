/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  CloudUpload,
  Download,
  ExternalLink,
  FileArchive,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  HardDrive,
  Loader2,
  LogOut,
  Pencil,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { User } from 'firebase/auth';
import {
  DriveAuthError,
  DriveFileItem,
  DriveQuotaInfo,
  FIELDBASE_FOLDER_NAME,
  FOLDER_MIME,
  deleteDriveFilePermanently,
  downloadDriveFileBlob,
  downloadDriveFileText,
  fetchLocalAppArchiveBlob,
  findFileByName,
  findOrCreateFolder,
  formatBytes,
  getDriveQuota,
  isJsonBackupFile,
  listDriveFiles,
  renameDriveFile,
  trashDriveFile,
  uploadBlobToDrive,
} from '../utils/googleDrive';
import {
  clearCachedToken,
  googleSignIn,
  initAuth,
  logout,
} from '../utils/googleAuth';

export interface GoogleDrivePanelProps {
  workspacePayloadJson: string;
  libraryCount: number;
  recordCount: number;
  onRestoreWorkspaceJson: (jsonText: string) => boolean;
  onLogActivity: (kind: 'export' | 'import' | 'backup', summary: string) => void;
  onNotify?: (text: string, tone?: 'info' | 'error') => void;
}

type ConfirmActionState =
  | {
      kind: 'trash' | 'delete';
      file: DriveFileItem;
    }
  | {
      kind: 'restore';
      file: DriveFileItem;
    }
  | {
      kind: 'overwrite_zip';
      existingFile: DriveFileItem;
      folderId?: string;
      zipName: string;
    };

function GoogleMark() {
  return (
    <svg
      version="1.1"
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 48 48"
      className="w-[18px] h-[18px] shrink-0 block"
      aria-hidden="true"
    >
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
      <path fill="none" d="M0 0h48v48H0z" />
    </svg>
  );
}

function FileTypeIcon({ file }: { file: DriveFileItem }) {
  if (file.mimeType === FOLDER_MIME) {
    return <Folder className="w-4 h-4 text-[var(--warning)] shrink-0" />;
  }
  if (
    file.mimeType === 'application/zip' ||
    file.name.toLowerCase().endsWith('.zip')
  ) {
    return <FileArchive className="w-4 h-4 text-[var(--accent)] shrink-0" />;
  }
  if (isJsonBackupFile(file)) {
    return <FileJson className="w-4 h-4 text-[var(--success)] shrink-0" />;
  }
  return <FileText className="w-4 h-4 text-[var(--text-muted)] shrink-0" />;
}

export function GoogleDrivePanel({
  workspacePayloadJson,
  libraryCount,
  recordCount,
  onRestoreWorkspaceJson,
  onLogActivity,
  onNotify,
}: GoogleDrivePanelProps) {
  const [isCheckingAuth, setIsCheckingAuth] = useState(true);
  const [needsAuth, setNeedsAuth] = useState(true);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);

  const [quota, setQuota] = useState<DriveQuotaInfo | null>(null);
  const [fieldbaseFolder, setFieldbaseFolder] = useState<DriveFileItem | null>(null);
  const [files, setFiles] = useState<DriveFileItem[]>([]);
  const [isLoadingFiles, setIsLoadingFiles] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const [scopeFilter, setScopeFilter] = useState<'fieldbase' | 'all'>('fieldbase');
  const [destination, setDestination] = useState<'fieldbase' | 'root'>('fieldbase');
  const [searchQuery, setSearchQuery] = useState('');

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<{
    tone: 'success' | 'error';
    text: string;
    link?: string;
    linkLabel?: string;
  } | null>(null);

  const [confirmAction, setConfirmAction] = useState<ConfirmActionState | null>(null);
  const [renameTarget, setRenameTarget] = useState<DriveFileItem | null>(null);
  const [renameInput, setRenameInput] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleAuthExpired = useCallback(
    (msg = 'Your Google Drive session expired. Please sign in again.') => {
      clearCachedToken();
      setToken(null);
      setNeedsAuth(true);
      setAuthNotice(msg);
      setStatusBanner(null);
    },
    []
  );

  useEffect(() => {
    const unsubscribe = initAuth(
      (signedInUser, accessToken) => {
        setUser(signedInUser);
        setToken(accessToken);
        setNeedsAuth(false);
        setIsCheckingAuth(false);
      },
      () => {
        setUser(null);
        setToken(null);
        setNeedsAuth(true);
        setIsCheckingAuth(false);
      }
    );
    return unsubscribe;
  }, []);

  const refreshDrive = useCallback(
    async (
      activeToken: string,
      opts?: { targetScope?: 'fieldbase' | 'all'; query?: string; ensureFolder?: boolean }
    ) => {
      const targetScope = opts?.targetScope ?? scopeFilter;
      const query = opts?.query ?? searchQuery;
      setIsLoadingFiles(true);
      setListError(null);
      try {
        const [quotaRes, folderRes] = await Promise.all([
          getDriveQuota(activeToken),
          opts?.ensureFolder !== false
            ? findOrCreateFolder(activeToken, FIELDBASE_FOLDER_NAME)
            : Promise.resolve(fieldbaseFolder),
        ]);
        setQuota(quotaRes);
        if (folderRes) setFieldbaseFolder(folderRes);
        const list = await listDriveFiles(activeToken, {
          search: query,
          folderId: targetScope === 'fieldbase' && folderRes ? folderRes.id : undefined,
          pageSize: 50,
        });
        setFiles(list);
      } catch (err) {
        if (err instanceof DriveAuthError) {
          handleAuthExpired(err.message);
          return;
        }
        setListError(
          err instanceof Error ? err.message : 'Unable to load files from Google Drive.'
        );
      } finally {
        setIsLoadingFiles(false);
      }
    },
    [fieldbaseFolder, handleAuthExpired, scopeFilter, searchQuery]
  );

  useEffect(() => {
    if (token && !needsAuth) {
      void refreshDrive(token, { targetScope: scopeFilter, query: searchQuery });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, needsAuth, scopeFilter]);

  const handleLogin = async () => {
    setIsLoggingIn(true);
    setAuthNotice(null);
    try {
      const result = await googleSignIn();
      if (result) {
        setUser(result.user);
        setToken(result.accessToken);
        setNeedsAuth(false);
        setStatusBanner(null);
      }
    } catch (err) {
      const msg =
        err instanceof Error && err.message.includes('popup')
          ? 'Sign-in pop-up was closed or blocked. Please allow pop-ups and try again.'
          : 'Could not connect to Google Drive. Please try signing in again.';
      setAuthNotice(msg);
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleSignOut = async () => {
    await logout();
    setUser(null);
    setToken(null);
    setQuota(null);
    setFiles([]);
    setFieldbaseFolder(null);
    setNeedsAuth(true);
    setStatusBanner(null);
  };

  const performAppZipUpload = async (
    activeToken: string,
    zipName: string,
    folderId?: string,
    overwriteFileId?: string
  ) => {
    setBusyAction('zip');
    setStatusBanner(null);
    try {
      const blob = await fetchLocalAppArchiveBlob();
      const uploaded = await uploadBlobToDrive(activeToken, {
        name: zipName,
        blob,
        mimeType: 'application/zip',
        folderId,
        overwriteFileId,
        description: `Fieldbase full project archive (${libraryCount} libraries, ${recordCount} records snapshot)`,
      });
      const where = destination === 'fieldbase' ? `${FIELDBASE_FOLDER_NAME} folder` : 'My Drive';
      setStatusBanner({
        tone: 'success',
        text: overwriteFileId
          ? `Updated "${uploaded.name}" in Google Drive (${where}).`
          : `Sent "${uploaded.name}" (${formatBytes(uploaded.size || blob.size)}) to Google Drive (${where}).`,
        link: uploaded.webViewLink,
        linkLabel: 'Open in Drive',
      });
      onLogActivity('export', `Sent ${uploaded.name} to Google Drive (${where})`);
      onNotify?.(`Sent ${uploaded.name} to Google Drive.`, 'info');
      await refreshDrive(activeToken, { targetScope: scopeFilter, query: searchQuery });
    } catch (err) {
      if (err instanceof DriveAuthError) {
        handleAuthExpired(err.message);
        return;
      }
      const message =
        err instanceof Error ? err.message : 'Failed to upload app archive to Google Drive.';
      setStatusBanner({ tone: 'error', text: message });
      onNotify?.(message, 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSendAppToDrive = async () => {
    if (!token) return;
    setBusyAction('checking');
    setStatusBanner(null);
    try {
      let folderId: string | undefined;
      if (destination === 'fieldbase') {
        const folder = fieldbaseFolder || (await findOrCreateFolder(token, FIELDBASE_FOLDER_NAME));
        setFieldbaseFolder(folder);
        folderId = folder.id;
      }
      const zipName = 'fieldbase-project.zip';
      const existing = await findFileByName(token, zipName, folderId);
      if (existing) {
        setBusyAction(null);
        setConfirmAction({
          kind: 'overwrite_zip',
          existingFile: existing,
          folderId,
          zipName,
        });
        return;
      }
      await performAppZipUpload(token, zipName, folderId);
    } catch (err) {
      setBusyAction(null);
      if (err instanceof DriveAuthError) {
        handleAuthExpired(err.message);
        return;
      }
      setStatusBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Could not prepare upload to Google Drive.',
      });
    }
  };

  const handleSaveBackupToDrive = async () => {
    if (!token) return;
    setBusyAction('backup');
    setStatusBanner(null);
    try {
      let folderId: string | undefined;
      if (destination === 'fieldbase') {
        const folder = fieldbaseFolder || (await findOrCreateFolder(token, FIELDBASE_FOLDER_NAME));
        setFieldbaseFolder(folder);
        folderId = folder.id;
      }
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const name = `fieldbase-backup-${stamp}.json`;
      const blob = new Blob([workspacePayloadJson], { type: 'application/json' });
      const uploaded = await uploadBlobToDrive(token, {
        name,
        blob,
        mimeType: 'application/json',
        folderId,
        description: `Fieldbase workspace backup (${libraryCount} libraries, ${recordCount} records)`,
      });
      setStatusBanner({
        tone: 'success',
        text: `Saved workspace backup "${uploaded.name}" (${formatBytes(uploaded.size || blob.size)}) to Google Drive.`,
        link: uploaded.webViewLink,
        linkLabel: 'Open in Drive',
      });
      onLogActivity('backup', `Saved backup ${uploaded.name} to Google Drive`);
      onNotify?.(`Backup saved to Google Drive.`, 'info');
      await refreshDrive(token, { targetScope: scopeFilter, query: searchQuery });
    } catch (err) {
      if (err instanceof DriveAuthError) {
        handleAuthExpired(err.message);
        return;
      }
      setStatusBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to save workspace backup to Drive.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleLocalFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !token) return;
    setBusyAction('upload');
    setStatusBanner(null);
    try {
      let folderId: string | undefined;
      if (destination === 'fieldbase') {
        const folder = fieldbaseFolder || (await findOrCreateFolder(token, FIELDBASE_FOLDER_NAME));
        setFieldbaseFolder(folder);
        folderId = folder.id;
      }
      const uploaded = await uploadBlobToDrive(token, {
        name: file.name,
        blob: file,
        mimeType: file.type || 'application/octet-stream',
        folderId,
      });
      setStatusBanner({
        tone: 'success',
        text: `Uploaded "${uploaded.name}" (${formatBytes(uploaded.size || file.size)}) to Google Drive.`,
        link: uploaded.webViewLink,
        linkLabel: 'Open in Drive',
      });
      onLogActivity('export', `Uploaded ${uploaded.name} to Google Drive`);
      await refreshDrive(token, { targetScope: scopeFilter, query: searchQuery });
    } catch (err) {
      if (err instanceof DriveAuthError) {
        handleAuthExpired(err.message);
        return;
      }
      setStatusBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'File upload failed.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDownloadFile = async (file: DriveFileItem) => {
    if (!token) return;
    setBusyAction(`dl_${file.id}`);
    try {
      const blob = await downloadDriveFileBlob(token, file.id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      if (err instanceof DriveAuthError) {
        handleAuthExpired(err.message);
        return;
      }
      setStatusBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Download failed.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRenameSubmit = async () => {
    if (!token || !renameTarget) return;
    const trimmed = renameInput.trim();
    if (!trimmed) return;
    setBusyAction('rename');
    try {
      await renameDriveFile(token, renameTarget.id, trimmed);
      setStatusBanner({ tone: 'success', text: `Renamed file to "${trimmed}".` });
      setRenameTarget(null);
      await refreshDrive(token, { targetScope: scopeFilter, query: searchQuery });
    } catch (err) {
      if (err instanceof DriveAuthError) {
        handleAuthExpired(err.message);
        return;
      }
      setStatusBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Could not rename file.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const executeConfirmedAction = async (mode: 'primary' | 'copy' = 'primary') => {
    if (!token || !confirmAction) return;
    const current = confirmAction;
    setConfirmAction(null);

    if (current.kind === 'overwrite_zip') {
      if (mode === 'copy') {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 16);
        await performAppZipUpload(token, `fieldbase-project-${stamp}.zip`, current.folderId);
      } else {
        await performAppZipUpload(token, current.zipName, current.folderId, current.existingFile.id);
      }
      return;
    }

    if (current.kind === 'restore') {
      setBusyAction(`restore_${current.file.id}`);
      try {
        const jsonText = await downloadDriveFileText(token, current.file.id);
        const ok = onRestoreWorkspaceJson(jsonText);
        if (ok) {
          setStatusBanner({
            tone: 'success',
            text: `Restored workspace from "${current.file.name}".`,
          });
          onLogActivity('import', `Restored workspace backup from Google Drive (${current.file.name})`);
          onNotify?.('Workspace restored from Google Drive.', 'info');
        } else {
          setStatusBanner({
            tone: 'error',
            text: `"${current.file.name}" is not a valid Fieldbase workspace backup file.`,
          });
        }
      } catch (err) {
        if (err instanceof DriveAuthError) {
          handleAuthExpired(err.message);
          return;
        }
        setStatusBanner({
          tone: 'error',
          text: err instanceof Error ? err.message : 'Restore failed.',
        });
      } finally {
        setBusyAction(null);
      }
      return;
    }

    if (current.kind === 'trash' || current.kind === 'delete') {
      setBusyAction(`rm_${current.file.id}`);
      try {
        if (current.kind === 'delete') {
          await deleteDriveFilePermanently(token, current.file.id);
          setStatusBanner({
            tone: 'success',
            text: `Permanently deleted "${current.file.name}" from Google Drive.`,
          });
        } else {
          await trashDriveFile(token, current.file.id);
          setStatusBanner({
            tone: 'success',
            text: `Moved "${current.file.name}" to Google Drive Trash.`,
          });
        }
        await refreshDrive(token, { targetScope: scopeFilter, query: searchQuery });
      } catch (err) {
        if (err instanceof DriveAuthError) {
          handleAuthExpired(err.message);
          return;
        }
        setStatusBanner({
          tone: 'error',
          text: err instanceof Error ? err.message : 'Could not remove file from Google Drive.',
        });
      } finally {
        setBusyAction(null);
      }
    }
  };

  if (isCheckingAuth) {
    return (
      <div className="flex-1 flex items-center justify-center p-10">
        <div className="flex items-center gap-2.5 text-[13.5px] text-[var(--text-muted)]">
          <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
          Checking Google Drive connection…
        </div>
      </div>
    );
  }

  if (needsAuth) {
    return (
      <div className="flex-1 overflow-y-auto bg-[var(--bg-canvas)]">
        <div className="max-w-xl mx-auto px-4 sm:px-6 py-12 sm:py-20">
          <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-default)] p-6 sm:p-8 shadow-xs space-y-6">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0">
                <HardDrive className="w-5 h-5" />
              </div>
              <div>
                <h1 className="text-[20px] font-bold tracking-tight text-[var(--text-primary)]">
                  Connect Google Drive
                </h1>
                <p className="text-[13px] text-[var(--text-muted)]">
                  Access requires your permission via Google sign-in.
                </p>
              </div>
            </div>

            <div className="space-y-2.5 text-[13px] text-[var(--text-secondary)]">
              <div className="flex items-start gap-2.5">
                <CloudUpload className="w-4 h-4 text-[var(--accent)] mt-0.5 shrink-0" />
                <span>
                  Send the packaged <strong>Fieldbase app ZIP</strong> directly into a dedicated{' '}
                  <strong>Fieldbase</strong> folder (or your Drive root).
                </span>
              </div>
              <div className="flex items-start gap-2.5">
                <FileJson className="w-4 h-4 text-[var(--success)] mt-0.5 shrink-0" />
                <span>
                  Save and restore live workspace backups ({libraryCount} libraries, {recordCount}{' '}
                  records) as JSON files.
                </span>
              </div>
              <div className="flex items-start gap-2.5">
                <FolderOpen className="w-4 h-4 text-[var(--warning)] mt-0.5 shrink-0" />
                <span>
                  Browse, upload, download, rename, and remove files from your real Google Drive
                  with confirmation before any change or deletion.
                </span>
              </div>
            </div>

            {authNotice && (
              <div className="rounded-xl bg-[var(--danger-soft)] border border-[var(--danger)]/30 px-3.5 py-2.5 text-[12.5px] text-[var(--danger)] flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{authNotice}</span>
              </div>
            )}

            <div className="pt-1 flex flex-col sm:flex-row sm:items-center gap-3">
              <button
                type="button"
                onClick={handleLogin}
                disabled={isLoggingIn}
                className="h-11 px-5 rounded-lg border border-[#747775]/40 dark:border-[#8e918f]/50 bg-white dark:bg-[#131314] hover:bg-[#f8f9fa] dark:hover:bg-[#1f2023] text-[#1f1f1f] dark:text-[#e3e3e3] text-[14px] font-medium inline-flex items-center justify-center gap-3 transition-colors shadow-2xs cursor-pointer disabled:opacity-60"
              >
                {isLoggingIn ? (
                  <Loader2 className="w-[18px] h-[18px] animate-spin text-[var(--accent)]" />
                ) : (
                  <GoogleMark />
                )}
                <span>{isLoggingIn ? 'Signing in…' : 'Sign in with Google'}</span>
              </button>
              <span className="text-[12px] text-[var(--text-faint)]">
                Your session token is kept in memory only.
              </span>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const quotaPercent =
    quota && quota.limitBytes && quota.limitBytes > 0
      ? Math.min(100, Math.round((quota.usageBytes / quota.limitBytes) * 100))
      : null;

  return (
    <div className="flex-1 overflow-y-auto bg-[var(--bg-canvas)]">
      <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
        {/* Header + connected account */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-[22px] font-bold tracking-tight text-[var(--text-primary)] flex items-center gap-2.5">
              <HardDrive className="w-5 h-5 text-[var(--accent)] shrink-0" />
              Google Drive
            </h1>
            <p className="text-[13px] text-[var(--text-muted)] mt-0.5">
              {user?.email || quota?.userEmail || 'Connected account'}
              {quota && quota.limitBytes
                ? ` · ${formatBytes(quota.usageBytes)} of ${formatBytes(quota.limitBytes)} used`
                : quota
                ? ` · ${formatBytes(quota.usageBytes)} used`
                : ''}
            </p>
            {quotaPercent !== null && (
              <div className="mt-2 h-1.5 w-48 max-w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                <div
                  className="h-full rounded-full bg-[var(--accent)] transition-all"
                  style={{ width: `${quotaPercent}%` }}
                />
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => token && refreshDrive(token, { targetScope: scopeFilter, query: searchQuery })}
              disabled={isLoadingFiles}
              className="h-9 px-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[12.5px] font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoadingFiles ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={handleSignOut}
              className="h-9 px-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] hover:border-[var(--danger)]/35 text-[12.5px] font-medium text-[var(--text-secondary)] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign out
            </button>
          </div>
        </div>

        {/* Status feedback */}
        {statusBanner && (
          <div
            className={`rounded-xl border px-4 py-3 text-[13px] flex flex-wrap items-center gap-2.5 ${
              statusBanner.tone === 'success'
                ? 'bg-[var(--success-soft)] border-[var(--success)]/30 text-[var(--text-primary)]'
                : 'bg-[var(--danger-soft)] border-[var(--danger)]/30 text-[var(--danger)]'
            }`}
          >
            {statusBanner.tone === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-[var(--success)] shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-[var(--danger)] shrink-0" />
            )}
            <span className="flex-1 min-w-0">{statusBanner.text}</span>
            {statusBanner.link && (
              <a
                href={statusBanner.link}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[12.5px] font-semibold text-[var(--accent)] hover:underline inline-flex items-center gap-1 whitespace-nowrap"
              >
                {statusBanner.linkLabel || 'Open'}
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
            <button
              type="button"
              onClick={() => setStatusBanner(null)}
              className="p-1 rounded-md hover:bg-black/5 dark:hover:bg-white/10 text-[var(--text-muted)] cursor-pointer"
              aria-label="Dismiss status"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Primary Action Card: Send Current App to Drive */}
        <section className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-default)] p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-[15.5px] font-semibold text-[var(--text-primary)]">
                Send current app to Google Drive
              </h2>
              <p className="text-[12.5px] text-[var(--text-muted)] mt-0.5">
                Upload the packaged Fieldbase source archive (<span className="font-mono">fieldbase-project.zip</span>) or back up your live workspace data.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <label
                htmlFor="drive-dest-select"
                className="text-[12px] text-[var(--text-muted)] whitespace-nowrap"
              >
                Save to:
              </label>
              <select
                id="drive-dest-select"
                value={destination}
                onChange={(e) => setDestination(e.target.value as 'fieldbase' | 'root')}
                className="h-9 px-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[12.5px] text-[var(--text-primary)]"
              >
                <option value="fieldbase">Fieldbase folder</option>
                <option value="root">My Drive (root)</option>
              </select>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-2.5">
            <button
              type="button"
              onClick={handleSendAppToDrive}
              disabled={busyAction !== null}
              className="h-10 px-4 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer disabled:opacity-60"
            >
              {busyAction === 'zip' || busyAction === 'checking' ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <CloudUpload className="w-4 h-4" />
              )}
              Send App ZIP to Drive
            </button>

            <button
              type="button"
              onClick={handleSaveBackupToDrive}
              disabled={busyAction !== null}
              className="h-10 px-4 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] text-[13px] font-medium inline-flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer disabled:opacity-60"
            >
              {busyAction === 'backup' ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <FileJson className="w-4 h-4 text-[var(--success)]" />
              )}
              Save Workspace Backup (.json)
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={busyAction !== null}
              className="h-10 px-4 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] text-[13px] font-medium inline-flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer disabled:opacity-60"
            >
              {busyAction === 'upload' ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Upload className="w-4 h-4 text-[var(--text-secondary)]" />
              )}
              Upload File
            </button>
            <input
              ref={fileInputRef}
              type="file"
              className="hidden"
              onChange={handleLocalFileUpload}
            />
          </div>
        </section>

        {/* Drive Files Browser */}
        <section className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-default)] overflow-hidden">
          <div className="p-4 border-b border-[var(--border-subtle)] flex flex-col sm:flex-row sm:items-center gap-3">
            <div className="inline-flex rounded-lg bg-[var(--bg-subtle)] p-0.5 self-start shrink-0">
              <button
                type="button"
                onClick={() => setScopeFilter('fieldbase')}
                className={`h-8 px-3 rounded-md text-[12.5px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  scopeFilter === 'fieldbase'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-2xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                Fieldbase Folder
              </button>
              <button
                type="button"
                onClick={() => setScopeFilter('all')}
                className={`h-8 px-3 rounded-md text-[12.5px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  scopeFilter === 'all'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-2xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                All Drive Files
              </button>
            </div>

            <form
              className="flex-1 flex items-center gap-2 min-w-0"
              onSubmit={(e) => {
                e.preventDefault();
                if (token) {
                  void refreshDrive(token, { targetScope: scopeFilter, query: searchQuery });
                }
              }}
            >
              <div className="relative flex-1 min-w-0">
                <Search className="w-3.5 h-3.5 text-[var(--text-faint)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search Drive files..."
                  className="w-full h-9 pl-8 pr-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                />
              </div>
              <button
                type="submit"
                className="h-9 px-3 rounded-lg border border-[var(--border-default)] hover:bg-[var(--bg-hover)] text-[12.5px] font-medium text-[var(--text-primary)] shrink-0 cursor-pointer"
              >
                Search
              </button>
            </form>
          </div>

          {listError && (
            <div className="m-4 rounded-xl bg-[var(--danger-soft)] border border-[var(--danger)]/30 px-4 py-3 text-[12.5px] text-[var(--danger)] flex items-center justify-between gap-3">
              <span className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                {listError}
              </span>
              <button
                type="button"
                onClick={() => token && refreshDrive(token)}
                className="font-semibold underline shrink-0 cursor-pointer"
              >
                Retry
              </button>
            </div>
          )}

          {isLoadingFiles ? (
            <div className="divide-y divide-[var(--border-subtle)]">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="px-4 py-3.5 flex items-center gap-3 animate-pulse">
                  <div className="w-4 h-4 rounded bg-[var(--bg-subtle)]" />
                  <div className="h-3.5 w-48 rounded bg-[var(--bg-subtle)]" />
                  <div className="ml-auto h-3 w-20 rounded bg-[var(--bg-subtle)]" />
                </div>
              ))}
            </div>
          ) : files.length === 0 ? (
            <div className="px-6 py-12 text-center space-y-2">
              <FolderOpen className="w-7 h-7 text-[var(--text-faint)] mx-auto" />
              <p className="text-[14px] font-semibold text-[var(--text-primary)]">
                {searchQuery.trim()
                  ? 'No matching files found'
                  : scopeFilter === 'fieldbase'
                  ? 'Your Fieldbase folder is empty'
                  : 'No files found in Google Drive'}
              </p>
              <p className="text-[12.5px] text-[var(--text-muted)] max-w-sm mx-auto">
                {searchQuery.trim()
                  ? 'Try clearing your search or switching to All Drive Files.'
                  : 'Click "Send App ZIP to Drive" above to upload Fieldbase to your Google Drive.'}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)]">
              {files.map((file) => {
                const isFolder = file.mimeType === FOLDER_MIME;
                const canRestore = !isFolder && isJsonBackupFile(file);
                return (
                  <div
                    key={file.id}
                    className="px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-4 hover:bg-[var(--bg-canvas)]/70 transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <FileTypeIcon file={file} />
                      <div className="min-w-0 flex-1">
                        <div className="text-[13.5px] font-medium text-[var(--text-primary)] truncate">
                          {file.name}
                        </div>
                        <div className="text-[11.5px] font-mono text-[var(--text-muted)] tabular-nums">
                          {file.modifiedTime
                            ? new Date(file.modifiedTime).toLocaleString()
                            : '—'}
                          {!isFolder && file.size ? ` · ${formatBytes(file.size)}` : ''}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      {file.webViewLink && (
                        <a
                          href={file.webViewLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="h-8 px-2.5 rounded-lg border border-[var(--border-default)] hover:bg-[var(--bg-hover)] text-[12px] font-medium text-[var(--text-primary)] inline-flex items-center gap-1"
                        >
                          <ExternalLink className="w-3 h-3" />
                          Open
                        </a>
                      )}
                      {canRestore && (
                        <button
                          type="button"
                          onClick={() => setConfirmAction({ kind: 'restore', file })}
                          disabled={busyAction !== null}
                          className="h-8 px-2.5 rounded-lg border border-[var(--accent)]/40 text-[var(--accent)] hover:bg-[var(--accent-soft)] text-[12px] font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                        >
                          <RotateCcw className="w-3 h-3" />
                          Restore
                        </button>
                      )}
                      {!isFolder && (
                        <button
                          type="button"
                          onClick={() => handleDownloadFile(file)}
                          disabled={busyAction !== null}
                          className="h-8 px-2 rounded-lg border border-[var(--border-default)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] inline-flex items-center justify-center cursor-pointer disabled:opacity-60"
                          title="Download file"
                          aria-label={`Download ${file.name}`}
                        >
                          {busyAction === `dl_${file.id}` ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Download className="w-3.5 h-3.5" />
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setRenameTarget(file);
                          setRenameInput(file.name);
                        }}
                        disabled={busyAction !== null}
                        className="h-8 px-2 rounded-lg border border-[var(--border-default)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] inline-flex items-center justify-center cursor-pointer disabled:opacity-60"
                        title="Rename file"
                        aria-label={`Rename ${file.name}`}
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmAction({ kind: 'trash', file })}
                        disabled={busyAction !== null}
                        className="h-8 px-2 rounded-lg border border-[var(--border-default)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] hover:border-[var(--danger)]/35 text-[var(--text-secondary)] inline-flex items-center justify-center cursor-pointer disabled:opacity-60"
                        title="Move to Trash"
                        aria-label={`Move ${file.name} to Trash`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Confirmation Modal (Mandatory for Drive mutations/deletes/overwrites) */}
      {confirmAction && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-[70] bg-black/45 backdrop-blur-[1px] flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-default)] shadow-xl p-5 space-y-4">
            <h3 className="text-[16px] font-bold text-[var(--text-primary)]">
              {confirmAction.kind === 'overwrite_zip' && 'Replace existing app archive?'}
              {confirmAction.kind === 'restore' && 'Restore workspace from Google Drive?'}
              {confirmAction.kind === 'trash' && 'Move file to Google Drive Trash?'}
              {confirmAction.kind === 'delete' && 'Permanently delete file?'}
            </h3>
            <p className="text-[13px] text-[var(--text-secondary)] leading-relaxed">
              {confirmAction.kind === 'overwrite_zip' && (
                <>
                  A file named <strong>{confirmAction.existingFile.name}</strong> already exists in
                  the selected Google Drive location. Do you want to update it in place or save a
                  timestamped copy?
                </>
              )}
              {confirmAction.kind === 'restore' && (
                <>
                  This will replace your current local libraries and records with the contents of{' '}
                  <strong>{confirmAction.file.name}</strong>. A safety backup of your current
                  workspace will be saved automatically first.
                </>
              )}
              {confirmAction.kind === 'trash' && (
                <>
                  Move <strong>{confirmAction.file.name}</strong> to your Google Drive Trash? You
                  can restore it later from Drive Trash.
                </>
              )}
              {confirmAction.kind === 'delete' && (
                <>
                  Permanently delete <strong>{confirmAction.file.name}</strong> from Google Drive?
                  This action cannot be undone.
                </>
              )}
            </p>
            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                className="h-9 px-3.5 rounded-lg border border-[var(--border-default)] text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                Cancel
              </button>
              {confirmAction.kind === 'overwrite_zip' ? (
                <>
                  <button
                    type="button"
                    onClick={() => executeConfirmedAction('copy')}
                    className="h-9 px-3.5 rounded-lg border border-[var(--border-default)] text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    Save as New Copy
                  </button>
                  <button
                    type="button"
                    onClick={() => executeConfirmedAction('primary')}
                    className="h-9 px-3.5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-semibold cursor-pointer"
                  >
                    Update Existing
                  </button>
                </>
              ) : confirmAction.kind === 'restore' ? (
                <button
                  type="button"
                  onClick={() => executeConfirmedAction('primary')}
                  className="h-9 px-3.5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-semibold cursor-pointer"
                >
                  Confirm Restore
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => executeConfirmedAction('primary')}
                  className="h-9 px-3.5 rounded-lg bg-[var(--danger)] hover:opacity-90 text-white text-[13px] font-semibold cursor-pointer"
                >
                  {confirmAction.kind === 'delete' ? 'Delete Permanently' : 'Move to Trash'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Rename Modal */}
      {renameTarget && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-[70] bg-black/45 backdrop-blur-[1px] flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-default)] shadow-xl p-5 space-y-4">
            <h3 className="text-[16px] font-bold text-[var(--text-primary)]">
              Rename Drive file
            </h3>
            <input
              type="text"
              value={renameInput}
              onChange={(e) => setRenameInput(e.target.value)}
              className="w-full h-10 px-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[13.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              autoFocus
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="h-9 px-3.5 rounded-lg border border-[var(--border-default)] text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleRenameSubmit}
                disabled={busyAction === 'rename' || !renameInput.trim()}
                className="h-9 px-4 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-semibold cursor-pointer disabled:opacity-60"
              >
                Save Name
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
