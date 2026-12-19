import type {
  AnalyticsResponse,
  ArchiveSummary,
  AvatarCacheStatus,
  BatchAvatarExecuteResponse,
  BatchAvatarPreviewResponse,
  BookmarkItem,
  CollectionItem,
  ContextResponse,
  DiscoverResponse,
  ExportedPackageItem,
  GalleryResponse,
  ImportJob,
  MemberListResponse,
  MemberProfile,
  PackageInspectResponse,
  ScannedGroup,
  SearchResponse,
  TimelineResponse,
  TransferJob,
  UploadAvatarResponse,
} from '../types/api';

const API_BASE = '/api';

export class ApiError extends Error {
  status: number;
  detail: string;

  constructor(status: number, detail: string) {
    super(detail || `HTTP ${status}`);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers,
  });

  if (!res.ok) {
    let detail = `请求失败 (${res.status})`;
    try {
      const data = await res.json();
      if (typeof data?.detail === 'string') {
        detail = data.detail;
      } else if (Array.isArray(data?.detail)) {
        detail = data.detail.map((d: { msg?: string }) => d.msg || String(d)).join('; ');
      }
    } catch {
      const txt = await res.text().catch(() => '');
      if (txt) detail = txt;
    }
    throw new ApiError(res.status, detail);
  }

  return res.json() as Promise<T>;
}

function buildQuery(params: Record<string, string | number | boolean | undefined | null>): string {
  const usp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    usp.set(k, String(v));
  }
  const s = usp.toString();
  return s ? `?${s}` : '';
}

function encodeRelPath(relPath: string): string {
  return relPath
    .replace(/^\/+/, '')
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/');
}

export function mediaUrl(archiveId: string, relPath?: string | null): string {
  if (!relPath) return '';
  return `${API_BASE}/archives/${encodeURIComponent(archiveId)}/media/${encodeRelPath(relPath)}`;
}

export function thumbUrl(archiveId: string, relPath?: string | null): string {
  const base = mediaUrl(archiveId, relPath);
  if (!base) return '';
  return `${base}?thumb=1`;
}

export function voiceWavUrl(archiveId: string, relPath?: string | null): string {
  const base = mediaUrl(archiveId, relPath);
  if (!base) return '';
  return `${base}?transcode=wav`;
}

export function avatarUrl(
  archiveId: string,
  uin: number,
  version?: number | string,
): string {
  const base = `${API_BASE}/archives/${encodeURIComponent(archiveId)}/avatars/${uin}`;
  if (version !== undefined && version !== null && String(version) !== '') {
    return `${base}?v=${encodeURIComponent(String(version))}`;
  }
  return base;
}

export function exportDownloadUrl(fileName: string): string {
  return `${API_BASE}/transfer/exports/${encodeURIComponent(fileName)}/download`;
}

export interface TimelineQueryParams {
  before_id?: number;
  after_id?: number;
  date_day?: string;
  limit?: number;
}

export interface ContextQueryParams {
  msg_id?: number;
  msg_seq?: number;
  before?: number;
  after?: number;
}

export interface SearchQueryParams {
  q?: string;
  regex?: boolean;
  sender_uins?: number[] | string;
  date_from?: string;
  date_to?: string;
  msg_types?: string[] | string;
  media_types?: string[] | string;
  only_has_media?: boolean;
  sort?: 'asc' | 'desc';
  page?: number;
  page_size?: number;
}

export interface MembersQueryParams {
  q?: string;
  sort?: 'msg_count' | 'media_count' | 'last_seen' | 'first_seen' | string;
  page?: number;
  page_size?: number;
}

export interface GalleryQueryParams {
  media_type?: string;
  sender_uin?: number | null;
  month?: string;
  include_missing?: boolean;
  page?: number;
  page_size?: number;
}

export const api = {
  health(): Promise<{ status: string; version: string }> {
    return request<{ status: string; version: string }>('/health');
  },

  async listArchives(): Promise<ArchiveSummary[]> {
    const res = await request<{ archives: ArchiveSummary[] }>('/archives');
    return res.archives;
  },

  deleteArchive(archiveId: string): Promise<{ deleted: boolean; archive_id: string }> {
    return request<{ deleted: boolean; archive_id: string }>(
      `/archives/${encodeURIComponent(archiveId)}`,
      { method: 'DELETE' },
    );
  },

  getTimeline(archiveId: string, params: TimelineQueryParams = {}): Promise<TimelineResponse> {
    const qs = buildQuery({
      before_id: params.before_id,
      after_id: params.after_id,
      date_day: params.date_day,
      limit: params.limit,
    });
    return request<TimelineResponse>(`/archives/${encodeURIComponent(archiveId)}/timeline${qs}`);
  },

  getContext(archiveId: string, params: ContextQueryParams): Promise<ContextResponse> {
    const qs = buildQuery({
      msg_id: params.msg_id,
      msg_seq: params.msg_seq,
      before: params.before,
      after: params.after,
    });
    return request<ContextResponse>(`/archives/${encodeURIComponent(archiveId)}/context${qs}`);
  },

  searchMessages(archiveId: string, params: SearchQueryParams = {}): Promise<SearchResponse> {
    const senderUins = Array.isArray(params.sender_uins)
      ? params.sender_uins.join(',')
      : params.sender_uins;
    const msgTypes = Array.isArray(params.msg_types)
      ? params.msg_types.join(',')
      : params.msg_types;
    const mediaTypes = Array.isArray(params.media_types)
      ? params.media_types.join(',')
      : params.media_types;

    const qs = buildQuery({
      q: params.q,
      regex: params.regex ? true : undefined,
      sender_uins: senderUins,
      date_from: params.date_from,
      date_to: params.date_to,
      msg_types: msgTypes,
      media_types: mediaTypes,
      only_has_media: params.only_has_media ? true : undefined,
      sort: params.sort,
      page: params.page,
      page_size: params.page_size,
    });
    return request<SearchResponse>(`/archives/${encodeURIComponent(archiveId)}/search${qs}`);
  },

  listMembers(archiveId: string, params: MembersQueryParams = {}): Promise<MemberListResponse> {
    const qs = buildQuery({
      q: params.q,
      sort: params.sort,
      page: params.page,
      page_size: params.page_size,
    });
    return request<MemberListResponse>(`/archives/${encodeURIComponent(archiveId)}/members${qs}`);
  },

  getMemberProfile(archiveId: string, uin: number): Promise<MemberProfile> {
    return request<MemberProfile>(`/archives/${encodeURIComponent(archiveId)}/members/${uin}`);
  },

  updateMemberMeta(
    archiveId: string,
    uin: number,
    payload: { custom_alias?: string; custom_tags?: string[] },
  ): Promise<MemberProfile> {
    return request<MemberProfile>(`/archives/${encodeURIComponent(archiveId)}/members/${uin}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  uploadAvatar(archiveId: string, uin: number, file: File): Promise<UploadAvatarResponse> {
    const fd = new FormData();
    fd.append('file', file);
    return request<UploadAvatarResponse>(
      `/archives/${encodeURIComponent(archiveId)}/avatars/${uin}`,
      {
        method: 'POST',
        body: fd,
      },
    );
  },

  toggleAvatarOverride(
    archiveId: string,
    uin: number,
    enabled: boolean,
  ): Promise<MemberProfile> {
    return request<MemberProfile>(
      `/archives/${encodeURIComponent(archiveId)}/avatars/${uin}/override`,
      {
        method: 'PATCH',
        body: JSON.stringify({ enabled }),
      },
    );
  },

  deleteCustomAvatar(archiveId: string, uin: number): Promise<MemberProfile> {
    return request<MemberProfile>(
      `/archives/${encodeURIComponent(archiveId)}/avatars/${uin}/custom`,
      {
        method: 'DELETE',
      },
    );
  },

  previewBatchAvatars(archiveId: string, folder: string): Promise<BatchAvatarPreviewResponse> {
    return request<BatchAvatarPreviewResponse>(
      `/archives/${encodeURIComponent(archiveId)}/avatars/batch/preview`,
      {
        method: 'POST',
        body: JSON.stringify({ folder }),
      },
    );
  },

  executeBatchAvatars(
    archiveId: string,
    folder: string,
    conflictPolicy: 'skip' | 'overwrite' = 'skip',
  ): Promise<BatchAvatarExecuteResponse> {
    return request<BatchAvatarExecuteResponse>(
      `/archives/${encodeURIComponent(archiveId)}/avatars/batch/execute`,
      {
        method: 'POST',
        body: JSON.stringify({ folder, conflict_policy: conflictPolicy }),
      },
    );
  },

  startAvatarCache(
    archiveId: string,
    opts: { refresh_existing_cache?: boolean; concurrency?: number } = {},
  ): Promise<AvatarCacheStatus> {
    return request<AvatarCacheStatus>(
      `/archives/${encodeURIComponent(archiveId)}/avatars/cache/start`,
      {
        method: 'POST',
        body: JSON.stringify({
          refresh_existing_cache: Boolean(opts.refresh_existing_cache),
          concurrency: opts.concurrency ?? 6,
        }),
      },
    );
  },

  getAvatarCacheStatus(archiveId: string): Promise<AvatarCacheStatus> {
    return request<AvatarCacheStatus>(
      `/archives/${encodeURIComponent(archiveId)}/avatars/cache/status`,
    );
  },

  getGallery(archiveId: string, params: GalleryQueryParams = {}): Promise<GalleryResponse> {
    const qs = buildQuery({
      media_type: params.media_type,
      sender_uin: params.sender_uin ?? undefined,
      month: params.month,
      include_missing: params.include_missing ? true : undefined,
      page: params.page,
      page_size: params.page_size,
    });
    return request<GalleryResponse>(`/archives/${encodeURIComponent(archiveId)}/gallery${qs}`);
  },

  getAnalytics(archiveId: string): Promise<AnalyticsResponse> {
    return request<AnalyticsResponse>(`/archives/${encodeURIComponent(archiveId)}/analytics`);
  },

  async listCollections(archiveId: string): Promise<CollectionItem[]> {
    const res = await request<{ collections: CollectionItem[] }>(
      `/archives/${encodeURIComponent(archiveId)}/collections`,
    );
    return res.collections;
  },

  createCollection(
    archiveId: string,
    payload: { name: string; description?: string; color?: string },
  ): Promise<CollectionItem> {
    return request<CollectionItem>(`/archives/${encodeURIComponent(archiveId)}/collections`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async listBookmarks(
    archiveId: string,
    collectionId?: number | null,
  ): Promise<BookmarkItem[]> {
    const qs = buildQuery({
      collection_id: collectionId ?? undefined,
    });
    const res = await request<{ bookmarks: BookmarkItem[] }>(
      `/archives/${encodeURIComponent(archiveId)}/bookmarks${qs}`,
    );
    return res.bookmarks;
  },

  createBookmark(
    archiveId: string,
    payload: {
      start_msg_id: number;
      end_msg_id?: number | null;
      collection_id?: number | null;
      title?: string;
      note?: string;
      tags?: string[];
    },
  ): Promise<BookmarkItem> {
    return request<BookmarkItem>(`/archives/${encodeURIComponent(archiveId)}/bookmarks`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deleteBookmark(archiveId: string, bookmarkId: number): Promise<{ deleted: boolean }> {
    return request<{ deleted: boolean }>(
      `/archives/${encodeURIComponent(archiveId)}/bookmarks/${bookmarkId}`,
      {
        method: 'DELETE',
      },
    );
  },

  importDiscover(extraRoot?: string): Promise<DiscoverResponse> {
    const qs = buildQuery({ extra_root: extraRoot });
    return request<DiscoverResponse>(`/import/discover${qs}`);
  },

  importDecrypt(payload: {
    db_dir: string;
    account_label?: string;
    out_dir?: string;
    key_map_path?: string;
  }): Promise<ImportJob> {
    return request<ImportJob>('/import/decrypt', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async importScanGroups(decryptedDir: string): Promise<ScannedGroup[]> {
    const qs = buildQuery({ decrypted_dir: decryptedDir });
    const res = await request<{ groups: ScannedGroup[] }>(`/import/groups${qs}`);
    return res.groups;
  },

  importBuild(payload: {
    decrypted_dir: string;
    group_ids: number[];
    nt_data_dir?: string;
    source_tag?: string;
  }): Promise<ImportJob> {
    return request<ImportJob>('/import/build', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async importListJobs(): Promise<ImportJob[]> {
    const res = await request<{ jobs: ImportJob[] }>('/import/jobs');
    return res.jobs;
  },

  importGetJob(jobId: string): Promise<ImportJob> {
    return request<ImportJob>(`/import/jobs/${encodeURIComponent(jobId)}`);
  },

  // ── Cross-PC Portable Archive Export / Import ─────────────────────────────

  startArchiveExport(
    archiveId: string,
    body: { include_custom_avatars?: boolean; include_bookmarks?: boolean } = {},
  ): Promise<TransferJob> {
    return request<TransferJob>(`/archives/${encodeURIComponent(archiveId)}/export`, {
      method: 'POST',
      body: JSON.stringify({
        include_custom_avatars: body.include_custom_avatars ?? true,
        include_bookmarks: body.include_bookmarks ?? true,
      }),
    });
  },

  async listExports(): Promise<ExportedPackageItem[]> {
    const res = await request<{ exports: ExportedPackageItem[] } | ExportedPackageItem[]>(
      '/transfer/exports',
    );
    return Array.isArray(res) ? res : (res.exports ?? []);
  },

  deleteExport(fileName: string): Promise<{ deleted: boolean }> {
    return request<{ deleted: boolean }>(`/transfer/exports/${encodeURIComponent(fileName)}`, {
      method: 'DELETE',
    });
  },

  exportDownloadUrl(fileName: string): string {
    return exportDownloadUrl(fileName);
  },

  inspectArchivePackage(packagePath: string): Promise<PackageInspectResponse> {
    return request<PackageInspectResponse>('/transfer/import/inspect', {
      method: 'POST',
      body: JSON.stringify({ package_path: packagePath }),
    });
  },

  uploadInspectArchivePackage(file: File): Promise<PackageInspectResponse> {
    const fd = new FormData();
    fd.append('file', file);
    return request<PackageInspectResponse>('/transfer/import/upload-inspect', {
      method: 'POST',
      body: fd,
    });
  },

  executeArchivePackageImport(body: {
    package_path: string;
    target_archive_id?: string;
  }): Promise<TransferJob> {
    return request<TransferJob>('/transfer/import/execute', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  async listTransferJobs(): Promise<TransferJob[]> {
    const res = await request<{ jobs: TransferJob[] } | TransferJob[]>('/transfer/jobs');
    return Array.isArray(res) ? res : (res.jobs ?? []);
  },

  getTransferJob(jobId: string): Promise<TransferJob> {
    return request<TransferJob>(`/transfer/jobs/${encodeURIComponent(jobId)}`);
  },

  pickLocalPath(body: {
    mode: 'folder' | 'file';
    title?: string;
    initial_dir?: string;
    file_filter?: string;
  }): Promise<{ path: string; cancelled: boolean }> {
    return request<{ path: string; cancelled: boolean }>('/system/pick-path', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
};
