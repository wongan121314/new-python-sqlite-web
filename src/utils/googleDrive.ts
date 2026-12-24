/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Pure Google Drive REST API v3 helpers for browsing, uploading, backing up,
 * restoring, renaming, and deleting files using a client-side Bearer token.
 */

export interface DriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  webViewLink?: string;
  parents?: string[];
  description?: string;
}

export interface DriveQuotaInfo {
  usageBytes: number;
  limitBytes: number | null;
  userEmail?: string;
  displayName?: string;
}

export class DriveAuthError extends Error {
  constructor(message = 'Your Google Drive session expired. Please sign in again.') {
    super(message);
    this.name = 'DriveAuthError';
  }
}

export class DriveApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'DriveApiError';
    this.status = status;
  }
}

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
export const FOLDER_MIME = 'application/vnd.google-apps.folder';
export const FIELDBASE_FOLDER_NAME = 'Fieldbase';

export function formatBytes(bytes: number | string | undefined): string {
  const num = typeof bytes === 'string' ? Number(bytes) : bytes;
  if (num === undefined || !Number.isFinite(num) || num < 0) return '—';
  if (num < 1024) return `${Math.round(num)} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  if (num < 1024 * 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(1)} MB`;
  return `${(num / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function escapeDriveQueryValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export function isJsonBackupFile(file: Pick<DriveFileItem, 'name' | 'mimeType'>): boolean {
  return (
    file.name.toLowerCase().endsWith('.json') ||
    file.mimeType === 'application/json'
  );
}

export function buildMultipartRequestBody(
  metadata: Record<string, unknown>,
  content: Blob | string,
  contentType: string,
  boundary = 'fieldbase_drive_boundary_v1'
): { body: Blob; contentTypeHeader: string } {
  const metaPart =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n`;
  const fileHeader =
    `--${boundary}\r\n` +
    `Content-Type: ${contentType || 'application/octet-stream'}\r\n\r\n`;
  const footer = `\r\n--${boundary}--`;
  const body = new Blob([metaPart, fileHeader, content, footer], {
    type: `multipart/related; boundary=${boundary}`,
  });
  return {
    body,
    contentTypeHeader: `multipart/related; boundary=${boundary}`,
  };
}

async function parseErrorResponse(res: Response): Promise<never> {
  if (res.status === 401) {
    throw new DriveAuthError();
  }
  let detail = `Google Drive request failed (${res.status})`;
  try {
    const json = await res.json();
    if (json?.error?.message) {
      detail = String(json.error.message);
    }
  } catch {
    // ignore JSON parse failure
  }
  throw new DriveApiError(res.status, detail);
}

function authHeaders(token: string, extra?: Record<string, string>): HeadersInit {
  return {
    Authorization: `Bearer ${token}`,
    ...(extra || {}),
  };
}

export async function getDriveQuota(token: string): Promise<DriveQuotaInfo> {
  const res = await fetch(
    `${DRIVE_API_BASE}/about?fields=user(displayName,emailAddress),storageQuota(usage,limit)`,
    { headers: authHeaders(token) }
  );
  if (!res.ok) await parseErrorResponse(res);
  const data = await res.json();
  return {
    usageBytes: Number(data?.storageQuota?.usage || 0),
    limitBytes: data?.storageQuota?.limit ? Number(data.storageQuota.limit) : null,
    userEmail: data?.user?.emailAddress,
    displayName: data?.user?.displayName,
  };
}

export async function findOrCreateFolder(
  token: string,
  folderName = FIELDBASE_FOLDER_NAME
): Promise<DriveFileItem> {
  const escaped = escapeDriveQueryValue(folderName);
  const q = `name = '${escaped}' and mimeType = '${FOLDER_MIME}' and trashed = false`;
  const listRes = await fetch(
    `${DRIVE_API_BASE}/files?q=${encodeURIComponent(q)}&fields=files(id,name,mimeType,webViewLink)&pageSize=5`,
    { headers: authHeaders(token) }
  );
  if (!listRes.ok) await parseErrorResponse(listRes);
  const listData = await listRes.json();
  if (Array.isArray(listData.files) && listData.files.length > 0) {
    return listData.files[0] as DriveFileItem;
  }

  const createRes = await fetch(`${DRIVE_API_BASE}/files?fields=id,name,mimeType,webViewLink`, {
    method: 'POST',
    headers: authHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      name: folderName,
      mimeType: FOLDER_MIME,
      description: 'Fieldbase application archives and workspace backups',
    }),
  });
  if (!createRes.ok) await parseErrorResponse(createRes);
  return (await createRes.json()) as DriveFileItem;
}

export async function findFileByName(
  token: string,
  name: string,
  folderId?: string
): Promise<DriveFileItem | null> {
  const parts = [`name = '${escapeDriveQueryValue(name)}'`, 'trashed = false'];
  if (folderId) {
    parts.push(`'${escapeDriveQueryValue(folderId)}' in parents`);
  }
  const q = parts.join(' and ');
  const res = await fetch(
    `${DRIVE_API_BASE}/files?q=${encodeURIComponent(q)}&fields=files(id,name,mimeType,size,modifiedTime,webViewLink,parents)&pageSize=5`,
    { headers: authHeaders(token) }
  );
  if (!res.ok) await parseErrorResponse(res);
  const data = await res.json();
  return Array.isArray(data.files) && data.files.length > 0
    ? (data.files[0] as DriveFileItem)
    : null;
}

export async function listDriveFiles(
  token: string,
  options: { search?: string; folderId?: string; pageSize?: number } = {}
): Promise<DriveFileItem[]> {
  const clauses = ['trashed = false'];
  if (options.folderId) {
    clauses.push(`'${escapeDriveQueryValue(options.folderId)}' in parents`);
  }
  const trimmed = options.search?.trim();
  if (trimmed) {
    clauses.push(`name contains '${escapeDriveQueryValue(trimmed)}'`);
  }
  const pageSize = Math.min(Math.max(options.pageSize || 50, 1), 100);
  const url =
    `${DRIVE_API_BASE}/files` +
    `?q=${encodeURIComponent(clauses.join(' and '))}` +
    `&orderBy=${encodeURIComponent('modifiedTime desc')}` +
    `&pageSize=${pageSize}` +
    `&fields=${encodeURIComponent('files(id,name,mimeType,size,modifiedTime,webViewLink,parents,description)')}`;
  const res = await fetch(url, { headers: authHeaders(token) });
  if (!res.ok) await parseErrorResponse(res);
  const data = await res.json();
  return Array.isArray(data.files) ? (data.files as DriveFileItem[]) : [];
}

export async function uploadBlobToDrive(
  token: string,
  params: {
    name: string;
    blob: Blob;
    mimeType?: string;
    folderId?: string;
    description?: string;
    overwriteFileId?: string;
  }
): Promise<DriveFileItem> {
  const contentType = params.mimeType || params.blob.type || 'application/octet-stream';
  const metadata: Record<string, unknown> = {
    name: params.name,
  };
  if (params.description) metadata.description = params.description;
  if (!params.overwriteFileId && params.folderId) {
    metadata.parents = [params.folderId];
  }

  const { body, contentTypeHeader } = buildMultipartRequestBody(
    metadata,
    params.blob,
    contentType
  );

  const isUpdate = Boolean(params.overwriteFileId);
  const endpoint = isUpdate
    ? `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(params.overwriteFileId!)}?uploadType=multipart&fields=id,name,mimeType,size,modifiedTime,webViewLink,parents`
    : `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=id,name,mimeType,size,modifiedTime,webViewLink,parents`;

  const res = await fetch(endpoint, {
    method: isUpdate ? 'PATCH' : 'POST',
    headers: authHeaders(token, { 'Content-Type': contentTypeHeader }),
    body,
  });
  if (!res.ok) await parseErrorResponse(res);
  return (await res.json()) as DriveFileItem;
}

export async function fetchLocalAppArchiveBlob(): Promise<Blob> {
  const res = await fetch('/fieldbase-project.zip', { cache: 'no-store' });
  if (!res.ok) {
    throw new Error('Could not load the packaged app archive (/fieldbase-project.zip).');
  }
  return await res.blob();
}

export async function downloadDriveFileText(token: string, fileId: string): Promise<string> {
  const res = await fetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`, {
    headers: authHeaders(token),
  });
  if (!res.ok) await parseErrorResponse(res);
  return await res.text();
}

export async function downloadDriveFileBlob(token: string, fileId: string): Promise<Blob> {
  const res = await fetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`, {
    headers: authHeaders(token),
  });
  if (!res.ok) await parseErrorResponse(res);
  return await res.blob();
}

export async function renameDriveFile(
  token: string,
  fileId: string,
  newName: string
): Promise<DriveFileItem> {
  const trimmed = newName.trim();
  if (!trimmed) throw new Error('File name cannot be empty.');
  const res = await fetch(
    `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,size,modifiedTime,webViewLink,parents`,
    {
      method: 'PATCH',
      headers: authHeaders(token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ name: trimmed }),
    }
  );
  if (!res.ok) await parseErrorResponse(res);
  return (await res.json()) as DriveFileItem;
}

export async function trashDriveFile(token: string, fileId: string): Promise<void> {
  const res = await fetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}`, {
    method: 'PATCH',
    headers: authHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ trashed: true }),
  });
  if (!res.ok) await parseErrorResponse(res);
}

export async function deleteDriveFilePermanently(token: string, fileId: string): Promise<void> {
  const res = await fetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}`, {
    method: 'DELETE',
    headers: authHeaders(token),
  });
  if (!res.ok) await parseErrorResponse(res);
}
