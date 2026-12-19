export interface ArchiveSummary {
  archive_id: string;
  group_id: number;
  group_name: string;
  total_messages: number;
  members_count: number;
  media_count: number;
  first_ts: number;
  last_ts: number;
  created_at: string;
  updated_at: string;
  sources: string[];
  db_size_bytes: number;
}

export type MessageSegment =
  | { type: 'text'; text: string }
  | { type: 'at'; at_type: number; uin: number; uid: string; text: string }
  | {
      type: 'image';
      md5?: string;
      file_name?: string;
      size?: number;
      width?: number;
      height?: number;
      rel_path?: string;
      thumb_rel_path?: string;
    }
  | {
      type: 'emoji';
      md5?: string;
      file_name?: string;
      size?: number;
      width?: number;
      height?: number;
      rel_path?: string;
      thumb_rel_path?: string;
    }
  | {
      type: 'marketface';
      package_id?: number;
      emoji_id?: string;
      label?: string;
      width?: number;
      height?: number;
      rel_path?: string;
      thumb_rel_path?: string;
    }
  | {
      type: 'file';
      md5?: string;
      file_name?: string;
      size?: number;
      rel_path?: string;
      thumb_rel_path?: string;
    }
  | {
      type: 'voice';
      md5?: string;
      file_name?: string;
      size?: number;
      duration?: number;
      rel_path?: string;
    }
  | {
      type: 'video';
      md5?: string;
      file_name?: string;
      size?: number;
      duration?: number;
      width?: number;
      height?: number;
      rel_path?: string;
      thumb_rel_path?: string;
    }
  | { type: 'face'; face_id: number; text: string }
  | {
      type: 'reply';
      reply_seq?: number;
      reply_uid?: string;
      reply_time?: number;
      snippet?: string;
    }
  | { type: 'system'; subtype?: number; text: string }
  | { type: 'wallet'; title?: string; notice?: string; label?: string }
  | {
      type: 'forward';
      title?: string;
      summary?: string;
      preview_lines?: string[];
      resid?: string;
      prompt?: string;
    }
  | {
      type: 'ark';
      app?: string;
      title?: string;
      desc?: string;
      source?: string;
      jump_url?: string;
      prompt?: string;
      raw?: string;
    }
  | { type: 'av_call'; text: string }
  | { type: 'unknown'; elem_type?: number; text?: string };

export interface ReplyTarget {
  msg_id?: number;
  msg_seq?: number;
  seq?: number;
  timestamp?: number;
  sender_uin?: number;
  sender_uid?: string;
  sender_name?: string;
  msg_type?: string;
  snippet?: string;
}

export interface ReactionItem {
  emoji_id: string;
  emoji_type: number;
  count: number;
}

export interface ChatMessage {
  id: number;
  msg_seq: number;
  timestamp: number;
  date_day: string;
  sender_uin: number;
  sender_uid: string;
  sender_name: string;
  sender_name_snapshot: string;
  sender_role: number;
  avatar_url: string;
  msg_type: string;
  plain_text: string;
  segments: MessageSegment[];
  reply_to_seq: number;
  reply_target: ReplyTarget | null;
  reactions: ReactionItem[];
  has_media: number;
  source_tag: string;
}

export interface TimelineResponse {
  messages: ChatMessage[];
  has_older: boolean;
  has_newer: boolean;
  first_id: number | null;
  last_id: number | null;
}

export interface ContextResponse extends TimelineResponse {
  anchor_id: number;
}

export interface SearchResponse {
  total: number;
  page: number;
  page_size: number;
  elapsed_ms: number;
  used_substring_fallback: boolean;
  messages: ChatMessage[];
}

export interface MemberItem {
  uin: number;
  uid: string;
  display_name: string;
  latest_nick: string;
  latest_card: string;
  custom_alias: string;
  custom_tags: string[];
  role: number;
  level: number;
  msg_count: number;
  media_count: number;
  first_seen_ts: number;
  last_seen_ts: number;
  avatar_url: string;
  avatar_active_layer: 'custom' | 'cached' | 'fallback';
  has_custom_avatar: boolean;
  custom_avatar_source: string;
  has_cached_avatar: boolean;
  cached_avatar_source: string;
  avatar_override_enabled: boolean;
}

export interface MemberListResponse {
  total: number;
  page: number;
  page_size: number;
  members: MemberItem[];
}

export interface MemberAlias {
  alias_name: string;
  first_ts: number;
  last_ts: number;
  use_count: number;
}

export interface MemberPartner {
  uin: number;
  display_name: string;
  interactions: number;
  sent_replies: number;
  received_replies: number;
  avatar_url: string;
}

export interface MemberPeakDay {
  date_day: string;
  msg_count: number;
}

export interface MemberProfile extends MemberItem {
  rank: number;
  aliases: MemberAlias[];
  hourly_activity: number[];
  top_partners: MemberPartner[];
  active_days: number;
  peak_day: MemberPeakDay | null;
  night_msg_count: number;
  night_ratio: number;
  msg_type_breakdown: Record<string, number>;
  recent_media: GalleryItem[];
}

export interface UploadAvatarResponse {
  uin: number;
  custom_avatar_path: string;
  source: string;
  avatar_url: string;
}

export interface BatchAvatarPreviewItem {
  file_name: string;
  file_path: string;
  uin: number;
  display_name: string;
  existing_custom_source: string;
}

export interface BatchAvatarPreviewResponse {
  folder: string;
  matched_new_count: number;
  matched_conflict_count: number;
  unmatched_count: number;
  matched_new: BatchAvatarPreviewItem[];
  matched_conflicts: BatchAvatarPreviewItem[];
  unmatched_files: string[];
}

export interface BatchAvatarExecuteResponse {
  imported: number;
  skipped_conflicts: number;
  unmatched_count: number;
  failed_count: number;
  failed: Array<{ file_name: string; error: string }>;
}

export interface AvatarCacheStatus {
  running: boolean;
  total: number;
  done: number;
  fetched: number;
  skipped_cached: number;
  failed: number;
  error?: string;
}

export interface GalleryItem {
  id: number;
  msg_id: number;
  sender_uin: number;
  sender_name: string;
  timestamp: number;
  date_day: string;
  media_type: string;
  file_name: string;
  file_size: number;
  duration_sec: number;
  width: number;
  height: number;
  is_missing: boolean;
  url: string;
  thumb_url: string;
}

export interface GalleryResponse {
  total: number;
  page: number;
  page_size: number;
  items: GalleryItem[];
}

export interface DailyStat {
  date_day: string;
  msg_count: number;
  active_senders: number;
  media_count: number;
}

export interface MonthlyStat {
  month: string;
  msg_count: number;
  media_count: number;
  active_days: number;
}

export interface AnalyticsSummary {
  total_messages: number;
  total_members: number;
  active_members: number;
  active_days: number;
  total_media: number;
  avg_daily_messages: number;
  longest_streak_days: number;
  longest_streak_start: string;
  longest_streak_end: string;
  first_date: string;
  last_date: string;
}

export interface NightOwlItem {
  uin: number;
  display_name: string;
  avatar_url: string;
  night_msg_count: number;
  total_msg_count: number;
  night_ratio: number;
}

export interface MediaKingItem {
  uin: number;
  display_name: string;
  avatar_url: string;
  media_count: number;
  image_count: number;
  emoji_count: number;
  video_count: number;
}

export interface ReplyPairItem {
  uin_a: number;
  name_a: string;
  avatar_a: string;
  uin_b: number;
  name_b: string;
  avatar_b: string;
  total_replies: number;
  a_to_b: number;
  b_to_a: number;
}

export interface AnalyticsResponse {
  daily_heatmap: DailyStat[];
  peak_days: DailyStat[];
  monthly: MonthlyStat[];
  top_speakers: MemberItem[];
  type_counts: Record<string, number>;
  hourly_distribution: number[];
  summary: AnalyticsSummary;
  weekday_distribution: number[];
  night_owls: NightOwlItem[];
  media_kings: MediaKingItem[];
  top_reply_pairs: ReplyPairItem[];
}

export interface CollectionItem {
  id: number;
  name: string;
  description: string;
  color: string;
  created_at: number;
  bookmark_count: number;
}

export interface BookmarkItem {
  id: number;
  collection_id: number | null;
  start_msg_id: number;
  end_msg_id: number;
  title: string;
  note: string;
  tags: string[];
  created_at: number;
  start_ts?: number | null;
  date_day?: string | null;
  sender_name_snapshot?: string | null;
  preview_text?: string | null;
}

export interface DiscoveredAccount {
  qq_number: string;
  root_dir: string;
  nt_db_dir: string;
  nt_data_dir: string;
  nt_msg_size_bytes: number;
}

export interface DiscoveredDecryptedDir {
  name: string;
  path: string;
  has_key_map: boolean;
  nt_msg_size_bytes: number;
}

export interface DiscoverResponse {
  ntqq_accounts: DiscoveredAccount[];
  decrypted_dirs: DiscoveredDecryptedDir[];
}

export interface ScannedGroup {
  group_id: number;
  group_name: string;
  msg_count: number;
  sender_count: number;
  first_ts: number;
  last_ts: number;
  already_archived: boolean;
  existing_total_messages: number;
}

export interface ImportBuildReport {
  group_id: number;
  group_name: string;
  archive_dir: string;
  scanned_rows: number;
  inserted_messages: number;
  skipped_duplicates: number;
  upgraded_media: number;
  media_copied: number;
  media_deduped: number;
  media_missing: number;
  members_count: number;
  aliases_count: number;
  cached_local_avatars: number;
  elapsed_sec: number;
  msg_type_counts: Record<string, number>;
}

export interface ImportDecryptFileResult {
  db_name: string;
  output_path: string;
  ok: boolean;
  tables: number;
  elapsed_sec: number;
  error: string;
}

export interface ImportJobResult {
  decrypted_dir?: string;
  files?: ImportDecryptFileResult[];
  reports?: ImportBuildReport[];
}

export interface ImportJob {
  job_id: string;
  kind: 'decrypt' | 'import';
  status: 'queued' | 'running' | 'done' | 'failed';
  stage: string;
  current: number;
  total: number;
  percent: number;
  started_at: number;
  finished_at: number;
  result: ImportJobResult | null;
  error: string;
  logs: string[];
}

export interface ExportedPackageItem {
  file_name: string;
  file_path: string;
  size_bytes: number;
  created_at: number;
  archive_id: string;
  group_name: string;
  total_messages: number;
  download_url: string;
}

export interface PackageInspectResponse {
  package_path: string;
  file_name: string;
  size_bytes: number;
  archive_id: string;
  group_id: number;
  group_name: string;
  total_messages: number;
  members_count: number;
  media_count: number;
  first_ts: number;
  last_ts: number;
  exported_at: string | number;
  already_exists: boolean;
  existing_total_messages: number;
  mode: 'create' | 'merge';
}

export interface TransferJobResult {
  archive_id?: string;
  group_name?: string;
  file_name?: string;
  file_path?: string;
  size_bytes?: number;
  download_url?: string;
  mode?: 'create' | 'merge';
  inserted_messages?: number;
  skipped_duplicates?: number;
  upgraded_media?: number;
  copied_media?: number;
  total_messages?: number;
  [key: string]: unknown;
}

export interface TransferJob {
  job_id: string;
  kind: 'export' | 'import_package' | string;
  status: 'queued' | 'running' | 'done' | 'failed';
  stage: string;
  current: number;
  total: number;
  percent: number;
  started_at: number;
  finished_at: number;
  result: TransferJobResult | null;
  error: string;
  logs: string[];
}

export type NavTab =
  | 'timeline'
  | 'search'
  | 'gallery'
  | 'members'
  | 'analytics'
  | 'bookmarks'
  | 'wizard';

export type WizardSubTab = 'qq' | 'import-pkg' | 'export-pkg';

export interface JumpTarget {
  msgId?: number;
  msgSeq?: number;
  dateDay?: string;
  nonce: number;
}

export interface SearchPreset {
  q?: string;
  senderUins?: number[];
  dateFrom?: string;
  dateTo?: string;
  mediaTypes?: string[];
  msgTypes?: string[];
  nonce: number;
}

export interface GalleryPreset {
  senderUin?: number;
  mediaType?: 'image' | 'emoji' | 'video' | 'voice' | 'file';
  month?: string;
  nonce: number;
}

export interface LightboxMedia {
  url: string;
  thumbUrl?: string;
  mediaType: 'image' | 'emoji' | 'video';
  fileName?: string;
  senderName?: string;
  timestamp?: number;
  msgId?: number;
}
