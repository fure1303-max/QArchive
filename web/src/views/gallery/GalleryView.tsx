import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Calendar,
  Download,
  File,
  FileArchive,
  FileAudio,
  FileCode,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Film,
  Image as ImageIcon,
  Loader2,
  Mic,
  Play,
  Smile,
  X,
} from 'lucide-react';
import { api, avatarUrl } from '../../api/client';
import type { GalleryItem, GalleryPreset, LightboxMedia, MemberItem } from '../../types/api';
import {
  formatBytes,
  formatCount,
  formatDuration,
  formatFullDateTime,
} from '../../utils/format';
import { Avatar } from '../../components/common/Avatar';
import { VoicePlayer } from '../../components/common/VoicePlayer';
import { MemberMultiSelect } from '../search/MemberMultiSelect';

export interface GalleryViewProps {
  archiveId: string;
  galleryPreset?: GalleryPreset | null;
  onConsumePreset?: () => void;
  onJumpToMessage: (msgId: number) => void;
  onOpenMember: (uin: number) => void;
  onOpenLightbox: (media: LightboxMedia) => void;
}

type MediaTab = 'image' | 'emoji' | 'video' | 'voice' | 'file';

interface MediaTabDef {
  key: MediaTab;
  label: string;
  icon: React.ReactNode;
  pageSize: number;
}

const MEDIA_TABS: MediaTabDef[] = [
  { key: 'image', label: '图片', icon: <ImageIcon className="w-4 h-4" />, pageSize: 60 },
  { key: 'emoji', label: '表情包', icon: <Smile className="w-4 h-4" />, pageSize: 60 },
  { key: 'video', label: '视频', icon: <Film className="w-4 h-4" />, pageSize: 24 },
  { key: 'voice', label: '语音', icon: <Mic className="w-4 h-4" />, pageSize: 30 },
  { key: 'file', label: '文件', icon: <FileText className="w-4 h-4" />, pageSize: 40 },
];

function appendQuery(url: string, param: string): string {
  if (!url) return '';
  if (url.includes(param)) return url;
  return url.includes('?') ? `${url}&${param}` : `${url}?${param}`;
}

function getFileIcon(fileName: string): React.ReactNode {
  const ext = (fileName.split('.').pop() || '').toLowerCase();
  if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2'].includes(ext)) {
    return <FileArchive className="w-5 h-5 text-amber-500" />;
  }
  if (['xls', 'xlsx', 'csv'].includes(ext)) {
    return <FileSpreadsheet className="w-5 h-5 text-emerald-500" />;
  }
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg'].includes(ext)) {
    return <FileImage className="w-5 h-5 text-sky-500" />;
  }
  if (['mp4', 'mov', 'mkv', 'avi', 'webm'].includes(ext)) {
    return <FileVideo className="w-5 h-5 text-purple-500" />;
  }
  if (['mp3', 'wav', 'flac', 'ogg', 'm4a', 'aac'].includes(ext)) {
    return <FileAudio className="w-5 h-5 text-pink-500" />;
  }
  if (['js', 'ts', 'tsx', 'py', 'json', 'md', 'html', 'css', 'cpp', 'java', 'go', 'rs'].includes(ext)) {
    return <FileCode className="w-5 h-5 text-indigo-500" />;
  }
  if (['pdf', 'doc', 'docx', 'ppt', 'pptx', 'txt'].includes(ext)) {
    return <FileText className="w-5 h-5 text-[var(--qa-accent)]" />;
  }
  return <File className="w-5 h-5 text-[var(--qa-text-secondary)]" />;
}

function makeFallbackMember(archiveId: string, uin: number): MemberItem {
  return {
    uin,
    uid: '',
    display_name: String(uin),
    latest_nick: '',
    latest_card: '',
    custom_alias: '',
    custom_tags: [],
    role: 0,
    level: 0,
    msg_count: 0,
    media_count: 0,
    first_seen_ts: 0,
    last_seen_ts: 0,
    avatar_url: avatarUrl(archiveId, uin),
    avatar_active_layer: 'fallback',
    has_custom_avatar: false,
    custom_avatar_source: '',
    has_cached_avatar: false,
    cached_avatar_source: '',
    avatar_override_enabled: false,
  };
}

export const GalleryView: React.FC<GalleryViewProps> = ({
  archiveId,
  galleryPreset,
  onConsumePreset,
  onJumpToMessage,
  onOpenMember,
  onOpenLightbox,
}) => {
  const [activeTab, setActiveTab] = useState<MediaTab>(
    () => galleryPreset?.mediaType ?? 'image'
  );
  const [selectedMembers, setSelectedMembers] = useState<MemberItem[]>(() =>
    galleryPreset?.senderUin && galleryPreset.senderUin > 0
      ? [makeFallbackMember(archiveId, galleryPreset.senderUin)]
      : []
  );
  const [month, setMonth] = useState(() => galleryPreset?.month ?? '');

  const [items, setItems] = useState<GalleryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reqSeqRef = useRef(0);
  const prevArchiveIdRef = useRef(archiveId);
  const lastPresetNonceRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const selectedMemberUin = selectedMembers[0]?.uin;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const currentTabDef = MEDIA_TABS.find((t) => t.key === activeTab) || MEDIA_TABS[0];

  const fetchPage = useCallback(
    async (targetPage: number, append: boolean) => {
      if (!archiveId) return;
      const reqId = ++reqSeqRef.current;

      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
      }
      setError(null);

      try {
        const res = await api.getGallery(archiveId, {
          media_type: activeTab,
          sender_uin: selectedMemberUin,
          month: month || undefined,
          page: targetPage,
          page_size: currentTabDef.pageSize,
        });
        if (reqId !== reqSeqRef.current) return;

        setTotal(res.total);
        setPage(res.page);
        setItems((prev) => (append ? [...prev, ...res.items] : res.items));
      } catch (err) {
        if (reqId === reqSeqRef.current) {
          setError(err instanceof Error ? err.message : '加载媒体列表失败');
        }
      } finally {
        if (reqId === reqSeqRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [archiveId, activeTab, selectedMemberUin, month, currentTabDef.pageSize]
  );

  // Reset filters only when switching to a different archive
  useEffect(() => {
    if (prevArchiveIdRef.current !== archiveId) {
      prevArchiveIdRef.current = archiveId;
      setSelectedMembers([]);
      setMonth('');
      setActiveTab('image');
    }
  }, [archiveId]);

  // Apply cross-module galleryPreset cleanly and hydrate member display name/avatar
  useEffect(() => {
    if (!archiveId || !galleryPreset) return;
    if (galleryPreset.nonce === lastPresetNonceRef.current) return;
    lastPresetNonceRef.current = galleryPreset.nonce;

    const targetArchive = archiveId;
    if (galleryPreset.mediaType) {
      setActiveTab(galleryPreset.mediaType);
    }
    if (galleryPreset.month !== undefined) {
      setMonth(galleryPreset.month || '');
    } else {
      setMonth('');
    }

    if (galleryPreset.senderUin && galleryPreset.senderUin > 0) {
      const targetUin = galleryPreset.senderUin;
      setSelectedMembers([makeFallbackMember(targetArchive, targetUin)]);
      api
        .getMemberProfile(targetArchive, targetUin)
        .then((profile) => {
          if (mountedRef.current && prevArchiveIdRef.current === targetArchive) {
            setSelectedMembers((prev) =>
              prev.map((m) => (m.uin === targetUin ? { ...m, ...profile } : m))
            );
          }
        })
        .catch(() => {
          // Keep fallback chip if profile lookup fails
        });
    } else {
      setSelectedMembers([]);
    }

    onConsumePreset?.();
  }, [archiveId, galleryPreset, onConsumePreset]);

  // Reload from page 1 when archive, tab, member, or month changes
  useEffect(() => {
    setItems([]);
    setTotal(0);
    setPage(1);
    void fetchPage(1, false);
  }, [fetchPage]);

  const hasMore = items.length < total;
  const remaining = Math.max(0, total - items.length);

  const handleLoadMore = () => {
    if (loading || loadingMore || !hasMore) return;
    void fetchPage(page + 1, true);
  };

  const openMediaLightbox = (item: GalleryItem, mediaType: 'image' | 'emoji' | 'video') => {
    const thumb =
      mediaType === 'video'
        ? item.thumb_url && item.thumb_url !== item.url
          ? appendQuery(item.thumb_url, 'thumb=1')
          : undefined
        : appendQuery(item.thumb_url || item.url, 'thumb=1');

    onOpenLightbox({
      url: item.url,
      thumbUrl: thumb,
      mediaType,
      fileName: item.file_name,
      senderName: item.sender_name,
      timestamp: item.timestamp,
      msgId: item.msg_id,
    });
  };

  const renderImageEmojiGrid = () => {
    const isEmoji = activeTab === 'emoji';
    return (
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-2.5">
        {items.map((item) => {
          const thumbSrc = appendQuery(item.thumb_url || item.url, 'thumb=1');
          return (
            <div
              key={item.id}
              role="button"
              tabIndex={0}
              onClick={() => openMediaLightbox(item, isEmoji ? 'emoji' : 'image')}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  openMediaLightbox(item, isEmoji ? 'emoji' : 'image');
                }
              }}
              className="group relative aspect-square rounded-xl overflow-hidden border border-[var(--qa-border)] bg-[var(--qa-surface)] cursor-pointer transition-all hover:border-[var(--qa-accent)] hover:shadow-md focus:outline-none focus:ring-2 focus:ring-[var(--qa-accent)]"
            >
              <img
                src={thumbSrc}
                alt={item.file_name || (isEmoji ? '表情包' : '群图片')}
                loading="lazy"
                className={`w-full h-full transition-transform duration-300 group-hover:scale-105 ${
                  isEmoji ? 'object-contain p-2 bg-[var(--qa-surface-2)]' : 'object-cover'
                }`}
              />

              {/* Hover Overlay */}
              <div className="absolute inset-x-0 bottom-0 p-2 pt-7 bg-gradient-to-t from-black/80 via-black/45 to-transparent opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity flex items-end justify-between gap-1.5">
                <div className="min-w-0 flex-1 text-white">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (item.sender_uin) onOpenMember(item.sender_uin);
                    }}
                    className="block text-xs font-medium truncate hover:underline text-left max-w-full"
                  >
                    {item.sender_name}
                  </button>
                  <div className="text-[10px] text-white/80 tabular-nums">{item.date_day}</div>
                </div>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onJumpToMessage(item.msg_id);
                  }}
                  title="回到当时现场"
                  className="w-7 h-7 rounded-lg bg-[var(--qa-accent)] hover:bg-[var(--qa-accent-hover)] text-white flex items-center justify-center shrink-0 shadow transition-colors"
                >
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  const renderVideoGrid = () => (
    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3.5">
      {items.map((item) => {
        const hasDedicatedPoster = Boolean(item.thumb_url && item.thumb_url !== item.url);
        const posterSrc = hasDedicatedPoster ? appendQuery(item.thumb_url, 'thumb=1') : '';
        return (
          <div
            key={item.id}
            className="group rounded-2xl overflow-hidden border border-[var(--qa-border)] bg-[var(--qa-surface)] flex flex-col transition-all hover:border-[var(--qa-accent)]/60 hover:shadow-md"
          >
            <button
              type="button"
              onClick={() => openMediaLightbox(item, 'video')}
              className="relative aspect-video w-full bg-black/90 overflow-hidden flex items-center justify-center"
            >
              {hasDedicatedPoster ? (
                <img
                  src={posterSrc}
                  alt={item.file_name || '视频封面'}
                  loading="lazy"
                  className="w-full h-full object-cover opacity-90 group-hover:scale-105 transition-transform duration-300"
                />
              ) : (
                <video
                  src={item.url}
                  preload="metadata"
                  muted
                  playsInline
                  className="w-full h-full object-cover opacity-85 pointer-events-none"
                />
              )}

              {/* Play Overlay */}
              <span className="absolute inset-0 flex items-center justify-center bg-black/15 group-hover:bg-black/30 transition-colors">
                <span className="w-11 h-11 rounded-full bg-black/60 group-hover:bg-[var(--qa-accent)] text-white flex items-center justify-center shadow-lg transition-colors">
                  <Play className="w-5 h-5 fill-current ml-0.5" />
                </span>
              </span>

              {/* Duration & Size Badges */}
              <div className="absolute bottom-2 inset-x-2 flex items-center justify-between gap-2 pointer-events-none">
                {item.file_size > 0 ? (
                  <span className="px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-black/65 text-white/90 tabular-nums">
                    {formatBytes(item.file_size)}
                  </span>
                ) : (
                  <span />
                )}
                {item.duration_sec > 0 && (
                  <span className="px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-black/75 text-white tabular-nums">
                    {formatDuration(item.duration_sec)}
                  </span>
                )}
              </div>
            </button>

            <div className="p-3 flex items-center justify-between gap-2">
              <div className="min-w-0 flex-1">
                <button
                  type="button"
                  onClick={() => item.sender_uin && onOpenMember(item.sender_uin)}
                  className="text-xs font-semibold text-[var(--qa-text)] hover:text-[var(--qa-accent)] truncate block max-w-full text-left"
                >
                  {item.sender_name}
                </button>
                <div className="text-[11px] text-[var(--qa-text-muted)] tabular-nums mt-0.5">
                  {formatFullDateTime(item.timestamp)}
                </div>
              </div>

              <button
                type="button"
                onClick={() => onJumpToMessage(item.msg_id)}
                title="回到当时现场"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[var(--qa-accent-soft)] text-[var(--qa-accent)] hover:bg-[var(--qa-accent)] hover:text-white transition-colors shrink-0"
              >
                <span>现场</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );

  const renderVoiceList = () => (
    <div className="space-y-2.5">
      {items.map((item) => (
        <div
          key={item.id}
          className="rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-3.5 flex flex-col sm:flex-row sm:items-center gap-3 hover:border-[var(--qa-accent)]/45 transition-colors"
        >
          <div className="flex items-center gap-3 min-w-0 sm:w-56 shrink-0">
            <Avatar
              src={avatarUrl(archiveId, item.sender_uin)}
              name={item.sender_name}
              size={38}
              onClick={item.sender_uin ? () => onOpenMember(item.sender_uin) : undefined}
              className="shrink-0"
            />
            <div className="min-w-0 flex-1">
              <button
                type="button"
                onClick={() => item.sender_uin && onOpenMember(item.sender_uin)}
                className="text-sm font-semibold text-[var(--qa-text)] hover:text-[var(--qa-accent)] truncate block max-w-full text-left"
              >
                {item.sender_name}
              </button>
              <div className="text-xs text-[var(--qa-text-muted)] tabular-nums mt-0.5">
                {formatFullDateTime(item.timestamp)}
              </div>
            </div>
          </div>

          <div className="flex-1 flex items-center gap-3 min-w-0">
            <VoicePlayer
              src={appendQuery(item.url, 'transcode=wav')}
              duration={item.duration_sec}
            />
            {item.file_size > 0 && (
              <span className="text-[11px] text-[var(--qa-text-muted)] tabular-nums hidden md:inline">
                {formatBytes(item.file_size)}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() => onJumpToMessage(item.msg_id)}
            className="inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium text-white bg-[var(--qa-accent)] hover:bg-[var(--qa-accent-hover)] transition-colors shrink-0 self-end sm:self-center"
          >
            <span>回到当时现场</span>
            <ArrowUpRight className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}
    </div>
  );

  const renderFileList = () => (
    <div className="rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-[var(--qa-border)] bg-[var(--qa-surface-2)] text-[11px] font-medium text-[var(--qa-text-muted)]">
              <th className="py-2.5 px-4">文件名</th>
              <th className="py-2.5 px-3 w-28">大小</th>
              <th className="py-2.5 px-3 w-44">发送者</th>
              <th className="py-2.5 px-3 w-40">时间</th>
              <th className="py-2.5 px-4 w-44 text-right">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--qa-border)] text-sm">
            {items.map((item) => (
              <tr
                key={item.id}
                className="hover:bg-[var(--qa-surface-2)]/70 transition-colors"
              >
                <td className="py-3 px-4">
                  <div className="flex items-center gap-2.5 min-w-0 max-w-md">
                    <span className="w-9 h-9 rounded-xl bg-[var(--qa-surface-2)] border border-[var(--qa-border)] flex items-center justify-center shrink-0">
                      {getFileIcon(item.file_name || '')}
                    </span>
                    <span
                      className="text-xs sm:text-sm font-medium text-[var(--qa-text)] truncate"
                      title={item.file_name || '未命名文件'}
                    >
                      {item.file_name || '未命名文件'}
                    </span>
                  </div>
                </td>
                <td className="py-3 px-3 text-xs text-[var(--qa-text-secondary)] tabular-nums whitespace-nowrap">
                  {formatBytes(item.file_size)}
                </td>
                <td className="py-3 px-3">
                  <button
                    type="button"
                    onClick={() => item.sender_uin && onOpenMember(item.sender_uin)}
                    className="inline-flex items-center gap-2 max-w-[160px] text-xs font-medium text-[var(--qa-text)] hover:text-[var(--qa-accent)] transition-colors"
                  >
                    <Avatar
                      src={avatarUrl(archiveId, item.sender_uin)}
                      name={item.sender_name}
                      size={22}
                      className="shrink-0"
                    />
                    <span className="truncate">{item.sender_name}</span>
                  </button>
                </td>
                <td className="py-3 px-3 text-xs text-[var(--qa-text-muted)] tabular-nums whitespace-nowrap">
                  {formatFullDateTime(item.timestamp)}
                </td>
                <td className="py-3 px-4 text-right whitespace-nowrap">
                  <div className="inline-flex items-center gap-1.5">
                    {item.url && (
                      <a
                        href={item.url}
                        download={item.file_name || undefined}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-[var(--qa-border)] bg-[var(--qa-surface-2)] text-[var(--qa-text-secondary)] hover:text-[var(--qa-accent)] hover:border-[var(--qa-accent)]/60 transition-colors"
                      >
                        <Download className="w-3.5 h-3.5" />
                        下载
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => onJumpToMessage(item.msg_id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-white bg-[var(--qa-accent)] hover:bg-[var(--qa-accent-hover)] transition-colors"
                    >
                      <span>回到当时现场</span>
                      <ArrowUpRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );

  return (
    <div className="h-full flex flex-col bg-[var(--qa-bg)] text-[var(--qa-text)] overflow-hidden">
      {/* Top Bar: Sub-tabs + Filter Controls */}
      <div className="shrink-0 border-b border-[var(--qa-border)] bg-[var(--qa-surface)] px-4 sm:px-6 py-3.5 space-y-3">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3">
          {/* Sub-tabs */}
          <div className="inline-flex items-center p-1 rounded-xl bg-[var(--qa-surface-2)] border border-[var(--qa-border)] overflow-x-auto max-w-full">
            {MEDIA_TABS.map((tab) => {
              const isActive = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setActiveTab(tab.key)}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium transition-all whitespace-nowrap ${
                    isActive
                      ? 'bg-[var(--qa-accent)] text-white shadow-sm'
                      : 'text-[var(--qa-text-secondary)] hover:text-[var(--qa-text)]'
                  }`}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {/* Total Count Badge */}
          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium bg-[var(--qa-accent-soft)] text-[var(--qa-accent)] tabular-nums">
            <span>
              共 {formatCount(total)} 项{currentTabDef.label}
            </span>
          </div>
        </div>

        {/* Filter Bar */}
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
          <div className="flex-1 max-w-md">
            <MemberMultiSelect
              archiveId={archiveId}
              selected={selectedMembers}
              onChange={setSelectedMembers}
              single
              placeholder="按发送人筛选（搜索 QQ号 / 群名片 / 备注）"
            />
          </div>

          <div className="flex items-center gap-1.5 min-h-[38px] px-3 py-1 rounded-xl border bg-[var(--qa-surface-2)] border-[var(--qa-border)] sm:w-52">
            <Calendar className="w-4 h-4 text-[var(--qa-text-muted)] shrink-0" />
            <input
              type="month"
              value={month}
              onChange={(e) => setMonth(e.target.value)}
              aria-label="按月份筛选"
              className="w-full min-w-0 bg-transparent text-xs text-[var(--qa-text)] outline-none"
            />
            {month && (
              <button
                type="button"
                onClick={() => setMonth('')}
                className="p-1 rounded-md text-[var(--qa-text-muted)] hover:text-[var(--qa-text)] hover:bg-[var(--qa-border)]/50 shrink-0"
                title="清除月份筛选"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {(selectedMembers.length > 0 || month) && (
            <button
              type="button"
              onClick={() => {
                setSelectedMembers([]);
                setMonth('');
              }}
              className="inline-flex items-center justify-center gap-1 px-3 h-[38px] rounded-xl text-xs font-medium border border-[var(--qa-border)] bg-[var(--qa-surface-2)] text-[var(--qa-text-secondary)] hover:text-[var(--qa-text)] hover:border-[var(--qa-accent)]/50 transition-colors shrink-0"
            >
              <X className="w-3.5 h-3.5" />
              清空筛选
            </button>
          )}
        </div>
      </div>

      {/* Main Content Area */}
      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5">
        <div className="max-w-7xl mx-auto space-y-5">
          {error && (
            <div className="flex items-center gap-2.5 px-4 py-3 rounded-xl border border-red-500/30 bg-red-500/10 text-red-500 text-sm">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {loading && items.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-24 gap-3 text-[var(--qa-text-muted)]">
              <Loader2 className="w-7 h-7 animate-spin text-[var(--qa-accent)]" />
              <span className="text-sm">正在加载{currentTabDef.label}...</span>
            </div>
          ) : items.length === 0 ? (
            <div className="rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] py-20 px-6 text-center space-y-2">
              <div className="w-11 h-11 mx-auto rounded-2xl bg-[var(--qa-surface-2)] border border-[var(--qa-border)] flex items-center justify-center text-[var(--qa-text-muted)]">
                {currentTabDef.icon}
              </div>
              <div className="text-sm font-medium text-[var(--qa-text)]">
                当前条件下暂无{currentTabDef.label}
              </div>
              <p className="text-xs text-[var(--qa-text-muted)]">
                {selectedMembers.length > 0 || month
                  ? '尝试切换发送人或清除月份筛选'
                  : '当前归档中暂无此类内容'}
              </p>
            </div>
          ) : (
            <>
              {(activeTab === 'image' || activeTab === 'emoji') && renderImageEmojiGrid()}
              {activeTab === 'video' && renderVideoGrid()}
              {activeTab === 'voice' && renderVoiceList()}
              {activeTab === 'file' && renderFileList()}

              {/* Load More / End Footer */}
              <div className="flex flex-col items-center justify-center pt-2 pb-6 gap-2">
                {hasMore ? (
                  <button
                    type="button"
                    disabled={loadingMore}
                    onClick={handleLoadMore}
                    className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl text-xs font-medium border border-[var(--qa-border)] bg-[var(--qa-surface)] text-[var(--qa-text)] hover:border-[var(--qa-accent)] hover:text-[var(--qa-accent)] shadow-sm transition-colors disabled:opacity-60"
                  >
                    {loadingMore ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin text-[var(--qa-accent)]" />
                        <span>正在加载更多...</span>
                      </>
                    ) : (
                      <span>
                        加载更多（剩余 {remaining.toLocaleString()} 项）
                      </span>
                    )}
                  </button>
                ) : (
                  <span className="text-xs text-[var(--qa-text-muted)] tabular-nums">
                    已加载全部 {total.toLocaleString()} 项{currentTabDef.label}
                  </span>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
