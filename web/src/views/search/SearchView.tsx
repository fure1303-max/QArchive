import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDownUp,
  ArrowUpRight,
  Calendar,
  ChevronLeft,
  ChevronRight,
  CornerUpLeft,
  FileText,
  Film,
  Gift,
  Image as ImageIcon,
  Loader2,
  Mic,
  Play,
  Regex,
  RotateCcw,
  Search,
  Share2,
  Smile,
  X,
} from 'lucide-react';
import { api, avatarUrl, mediaUrl, thumbUrl } from '../../api/client';
import type {
  ChatMessage,
  LightboxMedia,
  MemberItem,
  MessageSegment,
  SearchPreset,
  SearchResponse,
} from '../../types/api';
import { formatBytes, formatCount, formatDuration, formatFullDateTime } from '../../utils/format';
import { Avatar } from '../../components/common/Avatar';
import { InfoTip } from '../../components/common/InfoTip';
import { MemberMultiSelect } from './MemberMultiSelect';

export interface SearchViewProps {
  archiveId: string;
  initialSenderUin?: number | null;
  onConsumeInitialSender?: () => void;
  searchPreset?: SearchPreset | null;
  onConsumePreset?: () => void;
  onJumpToMessage: (msgId: number) => void;
  onOpenMember: (uin: number) => void;
  onOpenLightbox: (media: LightboxMedia) => void;
}

type FilterChipKey =
  | 'all'
  | 'image'
  | 'emoji'
  | 'video'
  | 'voice'
  | 'file'
  | 'reply'
  | 'forward_ark'
  | 'wallet';

interface FilterChipDef {
  key: FilterChipKey;
  label: string;
  mediaTypes?: string[];
  msgTypes?: string[];
  icon?: React.ReactNode;
}

const FILTER_CHIPS: FilterChipDef[] = [
  { key: 'all', label: '全部' },
  {
    key: 'image',
    label: '含图片',
    mediaTypes: ['image'],
    icon: <ImageIcon className="w-3.5 h-3.5" />,
  },
  {
    key: 'emoji',
    label: '表情包',
    mediaTypes: ['emoji'],
    icon: <Smile className="w-3.5 h-3.5" />,
  },
  {
    key: 'video',
    label: '视频',
    mediaTypes: ['video'],
    icon: <Film className="w-3.5 h-3.5" />,
  },
  {
    key: 'voice',
    label: '语音',
    mediaTypes: ['voice'],
    icon: <Mic className="w-3.5 h-3.5" />,
  },
  {
    key: 'file',
    label: '文件',
    mediaTypes: ['file'],
    icon: <FileText className="w-3.5 h-3.5" />,
  },
  {
    key: 'reply',
    label: '回复',
    msgTypes: ['reply'],
    icon: <CornerUpLeft className="w-3.5 h-3.5" />,
  },
  {
    key: 'forward_ark',
    label: '转发/卡片',
    msgTypes: ['forward', 'ark'],
    icon: <Share2 className="w-3.5 h-3.5" />,
  },
  {
    key: 'wallet',
    label: '红包',
    msgTypes: ['wallet'],
    icon: <Gift className="w-3.5 h-3.5" />,
  },
];

const MSG_TYPE_LABELS: Record<string, string> = {
  reply: '回复',
  forward: '转发记录',
  ark: '卡片',
  wallet: '红包',
  recall: '撤回',
  system: '系统',
  media: '媒体',
};

const PAGE_SIZE = 30;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildHighlightRegex(query: string, regexMode: boolean): RegExp | null {
  const trimmed = query.trim();
  if (!trimmed) return null;
  try {
    if (regexMode) {
      return new RegExp(trimmed, 'gi');
    }
    const tokens = trimmed
      .split(/\s+/)
      .filter((t) => t.length > 0 && !t.startsWith('-'))
      .sort((a, b) => b.length - a.length);
    if (tokens.length === 0) return null;
    return new RegExp(tokens.map(escapeRegExp).join('|'), 'gi');
  } catch {
    return null;
  }
}

function renderHighlightedText(text: string, matcher: RegExp | null): React.ReactNode {
  if (!text) return null;
  if (!matcher) return text;

  const nodes: React.ReactNode[] = [];
  const re = new RegExp(matcher.source, matcher.flags.includes('g') ? matcher.flags : `${matcher.flags}g`);
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let guard = 0;

  while ((match = re.exec(text)) !== null && guard < 200) {
    guard += 1;
    const matched = match[0];
    if (!matched) {
      re.lastIndex += 1;
      continue;
    }
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    nodes.push(
      <mark
        key={`${match.index}-${guard}`}
        className="rounded px-0.5 font-medium bg-[var(--qa-accent-soft)] text-[var(--qa-accent)]"
      >
        {matched}
      </mark>
    );
    lastIndex = match.index + matched.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes.length > 0 ? nodes : text;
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

function resolveChipFromPreset(
  mediaTypes?: string[],
  msgTypes?: string[]
): { chip: FilterChipKey; customMediaTypes?: string[]; customMsgTypes?: string[] } {
  const mTypes = (mediaTypes || []).filter(Boolean);
  const tTypes = (msgTypes || []).filter(Boolean);

  if (mTypes.length === 0 && tTypes.length === 0) {
    return { chip: 'all' };
  }

  for (const def of FILTER_CHIPS) {
    if (def.key === 'all') continue;
    const defM = def.mediaTypes || [];
    const defT = def.msgTypes || [];
    if (
      defM.length === mTypes.length &&
      defT.length === tTypes.length &&
      defM.every((v) => mTypes.includes(v)) &&
      defT.every((v) => tTypes.includes(v))
    ) {
      return { chip: def.key };
    }
  }

  return {
    chip: 'all',
    customMediaTypes: mTypes.length > 0 ? mTypes : undefined,
    customMsgTypes: tTypes.length > 0 ? tTypes : undefined,
  };
}

export const SearchView: React.FC<SearchViewProps> = ({
  archiveId,
  initialSenderUin,
  onConsumeInitialSender,
  searchPreset,
  onConsumePreset,
  onJumpToMessage,
  onOpenMember,
  onOpenLightbox,
}) => {
  const [keyword, setKeyword] = useState('');
  const [appliedKeyword, setAppliedKeyword] = useState('');
  const [regexMode, setRegexMode] = useState(false);
  const [appliedRegexMode, setAppliedRegexMode] = useState(false);
  const [selectedMembers, setSelectedMembers] = useState<MemberItem[]>([]);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [activeChip, setActiveChip] = useState<FilterChipKey>('all');
  const [customMediaTypes, setCustomMediaTypes] = useState<string[] | undefined>(undefined);
  const [customMsgTypes, setCustomMsgTypes] = useState<string[] | undefined>(undefined);
  const [sortOrder, setSortOrder] = useState<'desc' | 'asc'>('desc');
  const [page, setPage] = useState(1);

  const [result, setResult] = useState<SearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const requestSeqRef = useRef(0);
  const initializedArchiveRef = useRef<string | null>(null);
  const lastPresetNonceRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const listTopRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const executeSearch = useCallback(
    async (opts: {
      q: string;
      regex: boolean;
      members: MemberItem[];
      from: string;
      to: string;
      chip: FilterChipKey;
      extraMediaTypes?: string[];
      extraMsgTypes?: string[];
      sort: 'desc' | 'asc';
      targetPage: number;
    }) => {
      if (!archiveId) return;
      const reqId = ++requestSeqRef.current;
      const chipDef = FILTER_CHIPS.find((c) => c.key === opts.chip);
      const effectiveMediaTypes = chipDef?.mediaTypes ?? opts.extraMediaTypes;
      const effectiveMsgTypes = chipDef?.msgTypes ?? opts.extraMsgTypes;

      setLoading(true);
      setError(null);
      try {
        const res = await api.searchMessages(archiveId, {
          q: opts.q.trim() || undefined,
          regex: opts.regex || undefined,
          sender_uins: opts.members.length > 0 ? opts.members.map((m) => m.uin) : undefined,
          date_from: opts.from || undefined,
          date_to: opts.to || undefined,
          media_types: effectiveMediaTypes,
          msg_types: effectiveMsgTypes,
          sort: opts.sort,
          page: opts.targetPage,
          page_size: PAGE_SIZE,
        });
        if (reqId === requestSeqRef.current) {
          setResult(res);
          setAppliedKeyword(opts.q);
          setAppliedRegexMode(opts.regex);
          setPage(res.page);
        }
      } catch (err) {
        if (reqId === requestSeqRef.current) {
          setError(err instanceof Error ? err.message : '搜索失败，请检查筛选条件');
        }
      } finally {
        if (reqId === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [archiveId]
  );

  const hydrateMemberProfiles = useCallback(
    (targetArchive: string, uins: number[]) => {
      if (uins.length === 0) return;
      Promise.allSettled(uins.map((u) => api.getMemberProfile(targetArchive, u))).then(
        (outcomes) => {
          if (!mountedRef.current || initializedArchiveRef.current !== targetArchive) return;
          const profileMap = new Map<number, MemberItem>();
          outcomes.forEach((o) => {
            if (o.status === 'fulfilled' && o.value) {
              profileMap.set(o.value.uin, o.value);
            }
          });
          if (profileMap.size === 0) return;
          setSelectedMembers((prev) =>
            prev.map((m) => {
              const found = profileMap.get(m.uin);
              return found ? { ...m, ...found } : m;
            })
          );
        }
      );
    },
    []
  );

  // Handle cross-module searchPreset, initialSenderUin, and archive initialization cleanly
  useEffect(() => {
    if (!archiveId) return;

    if (searchPreset && searchPreset.nonce !== lastPresetNonceRef.current) {
      lastPresetNonceRef.current = searchPreset.nonce;
      initializedArchiveRef.current = archiveId;

      const uniqueUins = Array.from(
        new Set((searchPreset.senderUins || []).filter((u) => Number.isFinite(u) && u > 0))
      );
      const placeholders = uniqueUins.map((u) => makeFallbackMember(archiveId, u));
      const { chip, customMediaTypes: cMedia, customMsgTypes: cMsg } = resolveChipFromPreset(
        searchPreset.mediaTypes,
        searchPreset.msgTypes
      );
      const nextQ = searchPreset.q ?? '';
      const nextFrom = searchPreset.dateFrom ?? '';
      const nextTo = searchPreset.dateTo ?? '';

      setKeyword(nextQ);
      setRegexMode(false);
      setSelectedMembers(placeholders);
      setDateFrom(nextFrom);
      setDateTo(nextTo);
      setActiveChip(chip);
      setCustomMediaTypes(cMedia);
      setCustomMsgTypes(cMsg);
      setSortOrder('desc');
      setPage(1);

      void executeSearch({
        q: nextQ,
        regex: false,
        members: placeholders,
        from: nextFrom,
        to: nextTo,
        chip,
        extraMediaTypes: cMedia,
        extraMsgTypes: cMsg,
        sort: 'desc',
        targetPage: 1,
      });

      onConsumePreset?.();
      hydrateMemberProfiles(archiveId, uniqueUins);
      return;
    }

    if (initialSenderUin != null && initialSenderUin > 0) {
      const targetUin = initialSenderUin;
      initializedArchiveRef.current = archiveId;

      const placeholder = makeFallbackMember(archiveId, targetUin);
      setKeyword('');
      setRegexMode(false);
      setDateFrom('');
      setDateTo('');
      setActiveChip('all');
      setCustomMediaTypes(undefined);
      setCustomMsgTypes(undefined);
      setSortOrder('desc');
      setPage(1);
      setSelectedMembers([placeholder]);

      void executeSearch({
        q: '',
        regex: false,
        members: [placeholder],
        from: '',
        to: '',
        chip: 'all',
        sort: 'desc',
        targetPage: 1,
      });

      onConsumeInitialSender?.();
      hydrateMemberProfiles(archiveId, [targetUin]);
      return;
    }

    if (initializedArchiveRef.current !== archiveId) {
      initializedArchiveRef.current = archiveId;
      setKeyword('');
      setAppliedKeyword('');
      setRegexMode(false);
      setAppliedRegexMode(false);
      setSelectedMembers([]);
      setDateFrom('');
      setDateTo('');
      setActiveChip('all');
      setCustomMediaTypes(undefined);
      setCustomMsgTypes(undefined);
      setSortOrder('desc');
      setPage(1);
      void executeSearch({
        q: '',
        regex: false,
        members: [],
        from: '',
        to: '',
        chip: 'all',
        sort: 'desc',
        targetPage: 1,
      });
    }
  }, [
    archiveId,
    searchPreset,
    onConsumePreset,
    initialSenderUin,
    onConsumeInitialSender,
    executeSearch,
    hydrateMemberProfiles,
  ]);

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    void executeSearch({
      q: keyword,
      regex: regexMode,
      members: selectedMembers,
      from: dateFrom,
      to: dateTo,
      chip: activeChip,
      extraMediaTypes: customMediaTypes,
      extraMsgTypes: customMsgTypes,
      sort: sortOrder,
      targetPage: 1,
    });
  };

  const handleMembersChange = (next: MemberItem[]) => {
    setSelectedMembers(next);
    void executeSearch({
      q: keyword,
      regex: regexMode,
      members: next,
      from: dateFrom,
      to: dateTo,
      chip: activeChip,
      extraMediaTypes: customMediaTypes,
      extraMsgTypes: customMsgTypes,
      sort: sortOrder,
      targetPage: 1,
    });
  };

  const handleDateChange = (nextFrom: string, nextTo: string) => {
    setDateFrom(nextFrom);
    setDateTo(nextTo);
    void executeSearch({
      q: keyword,
      regex: regexMode,
      members: selectedMembers,
      from: nextFrom,
      to: nextTo,
      chip: activeChip,
      extraMediaTypes: customMediaTypes,
      extraMsgTypes: customMsgTypes,
      sort: sortOrder,
      targetPage: 1,
    });
  };

  const handleChipSelect = (chip: FilterChipKey) => {
    setActiveChip(chip);
    setCustomMediaTypes(undefined);
    setCustomMsgTypes(undefined);
    void executeSearch({
      q: keyword,
      regex: regexMode,
      members: selectedMembers,
      from: dateFrom,
      to: dateTo,
      chip,
      sort: sortOrder,
      targetPage: 1,
    });
  };

  const handleSortToggle = (nextSort: 'desc' | 'asc') => {
    if (nextSort === sortOrder) return;
    setSortOrder(nextSort);
    void executeSearch({
      q: keyword,
      regex: regexMode,
      members: selectedMembers,
      from: dateFrom,
      to: dateTo,
      chip: activeChip,
      extraMediaTypes: customMediaTypes,
      extraMsgTypes: customMsgTypes,
      sort: nextSort,
      targetPage: 1,
    });
  };

  const handleResetAll = () => {
    setKeyword('');
    setRegexMode(false);
    setSelectedMembers([]);
    setDateFrom('');
    setDateTo('');
    setActiveChip('all');
    setCustomMediaTypes(undefined);
    setCustomMsgTypes(undefined);
    setSortOrder('desc');
    void executeSearch({
      q: '',
      regex: false,
      members: [],
      from: '',
      to: '',
      chip: 'all',
      sort: 'desc',
      targetPage: 1,
    });
  };

  const handlePageChange = (nextPage: number) => {
    void executeSearch({
      q: keyword,
      regex: regexMode,
      members: selectedMembers,
      from: dateFrom,
      to: dateTo,
      chip: activeChip,
      extraMediaTypes: customMediaTypes,
      extraMsgTypes: customMsgTypes,
      sort: sortOrder,
      targetPage: nextPage,
    });
    listTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const hasActiveFilters =
    Boolean(keyword.trim()) ||
    regexMode ||
    selectedMembers.length > 0 ||
    Boolean(dateFrom) ||
    Boolean(dateTo) ||
    activeChip !== 'all' ||
    Boolean(customMediaTypes?.length) ||
    Boolean(customMsgTypes?.length);

  const highlightMatcher = useMemo(
    () => buildHighlightRegex(appliedKeyword, appliedRegexMode),
    [appliedKeyword, appliedRegexMode]
  );

  const totalPages = result ? Math.max(1, Math.ceil(result.total / result.page_size)) : 1;

  const renderInlineMedia = (msg: ChatMessage) => {
    const mediaSegments = (msg.segments || []).filter(
      (s: MessageSegment) =>
        s.type === 'image' ||
        s.type === 'emoji' ||
        s.type === 'marketface' ||
        s.type === 'video' ||
        s.type === 'voice' ||
        s.type === 'file'
    );
    if (mediaSegments.length === 0) return null;

    return (
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        {mediaSegments.slice(0, 8).map((seg, idx) => {
          if (seg.type === 'image' || seg.type === 'emoji' || seg.type === 'marketface') {
            const rel = seg.rel_path || '';
            const thumbRel = seg.thumb_rel_path || rel;
            if (!rel && !thumbRel) return null;
            const fullSrc = mediaUrl(archiveId, rel || thumbRel);
            const tSrc = thumbUrl(archiveId, thumbRel || rel);
            const isSticker = seg.type === 'emoji' || seg.type === 'marketface';
            const fileName = seg.type === 'marketface' ? seg.label : seg.file_name;
            return (
              <button
                key={`${msg.id}-seg-${idx}`}
                type="button"
                onClick={() =>
                  onOpenLightbox({
                    url: fullSrc,
                    thumbUrl: tSrc,
                    mediaType: isSticker ? 'emoji' : 'image',
                    fileName,
                    senderName: msg.sender_name,
                    timestamp: msg.timestamp,
                    msgId: msg.id,
                  })
                }
                className="group relative h-16 w-16 rounded-lg overflow-hidden border border-[var(--qa-border)] bg-[var(--qa-surface-2)] hover:border-[var(--qa-accent)] transition-all shrink-0"
                title={fileName || (isSticker ? '查看表情包' : '查看大图')}
              >
                <img
                  src={tSrc}
                  alt={fileName || seg.type}
                  loading="lazy"
                  className={`h-full w-full transition-transform duration-200 group-hover:scale-105 ${
                    isSticker ? 'object-contain p-1' : 'object-cover'
                  }`}
                />
              </button>
            );
          }

          if (seg.type === 'video') {
            const rel = seg.rel_path || '';
            if (!rel) return null;
            const fullSrc = mediaUrl(archiveId, rel);
            const hasImagePoster = Boolean(seg.thumb_rel_path && seg.thumb_rel_path !== rel);
            const posterSrc = hasImagePoster ? thumbUrl(archiveId, seg.thumb_rel_path!) : undefined;
            return (
              <button
                key={`${msg.id}-seg-${idx}`}
                type="button"
                onClick={() =>
                  onOpenLightbox({
                    url: fullSrc,
                    thumbUrl: posterSrc,
                    mediaType: 'video',
                    fileName: seg.file_name,
                    senderName: msg.sender_name,
                    timestamp: msg.timestamp,
                    msgId: msg.id,
                  })
                }
                className="group relative h-16 w-24 rounded-lg overflow-hidden border border-[var(--qa-border)] bg-black/80 hover:border-[var(--qa-accent)] transition-all shrink-0 flex items-center justify-center"
                title={seg.file_name || '播放视频'}
              >
                {posterSrc && (
                  <img
                    src={posterSrc}
                    alt={seg.file_name || '视频缩略图'}
                    loading="lazy"
                    className="h-full w-full object-cover opacity-80 group-hover:opacity-100 transition-opacity"
                  />
                )}
                <span className="absolute inset-0 flex items-center justify-center">
                  <span className="w-7 h-7 rounded-full bg-black/55 text-white flex items-center justify-center group-hover:bg-[var(--qa-accent)] transition-colors">
                    <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                  </span>
                </span>
                {seg.duration ? (
                  <span className="absolute bottom-1 right-1 px-1 py-0.5 rounded text-[10px] font-medium bg-black/70 text-white tabular-nums">
                    {formatDuration(seg.duration)}
                  </span>
                ) : null}
              </button>
            );
          }

          if (seg.type === 'voice') {
            return (
              <span
                key={`${msg.id}-seg-${idx}`}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs border border-[var(--qa-border)] bg-[var(--qa-surface-2)] text-[var(--qa-text-secondary)]"
              >
                <Mic className="w-3.5 h-3.5 text-[var(--qa-accent)]" />
                <span>语音{seg.duration ? ` ${formatDuration(seg.duration)}` : ''}</span>
              </span>
            );
          }

          if (seg.type === 'file') {
            return (
              <span
                key={`${msg.id}-seg-${idx}`}
                className="inline-flex items-center gap-1.5 max-w-[260px] px-2.5 py-1 rounded-lg text-xs border border-[var(--qa-border)] bg-[var(--qa-surface-2)] text-[var(--qa-text-secondary)]"
              >
                <FileText className="w-3.5 h-3.5 text-[var(--qa-accent)] shrink-0" />
                <span className="truncate">{seg.file_name || '群文件'}</span>
                {seg.size ? (
                  <span className="text-[11px] text-[var(--qa-text-muted)] shrink-0">
                    ({formatBytes(seg.size)})
                  </span>
                ) : null}
              </span>
            );
          }

          return null;
        })}
        {mediaSegments.length > 8 && (
          <span className="text-xs text-[var(--qa-text-muted)]">
            +{mediaSegments.length - 8} 个附件
          </span>
        )}
      </div>
    );
  };

  return (
    <div className="h-full flex flex-col bg-[var(--qa-bg)] text-[var(--qa-text)] overflow-hidden">
      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5">
        <div ref={listTopRef} className="max-w-5xl mx-auto space-y-4">
          {/* Header */}
          <div className="flex items-center justify-between gap-3">
            <div>
              <h1 className="text-lg font-semibold tracking-tight text-[var(--qa-text)]">
                组合搜索
              </h1>
              <p className="text-xs text-[var(--qa-text-muted)] mt-0.5">
                支持多词同时包含、减号排除、正则匹配，以及群友、日期与媒体类型组合查找
              </p>
            </div>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleResetAll}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-[var(--qa-border)] bg-[var(--qa-surface)] text-[var(--qa-text-secondary)] hover:text-[var(--qa-text)] hover:border-[var(--qa-accent)]/50 transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                重置筛选
              </button>
            )}
          </div>

          {/* Top Filter Card */}
          <form
            onSubmit={handleSubmit}
            className="rounded-2xl border p-4 space-y-3.5 shadow-sm bg-[var(--qa-surface)] border-[var(--qa-border)]"
          >
            {/* Row 1: Keyword + Regex Toggle + Search Button */}
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
              <div className="flex items-center gap-1.5 flex-1 min-w-0">
                <div className="relative flex-1 flex items-center min-w-0">
                  <Search className="w-4 h-4 absolute left-3.5 text-[var(--qa-text-muted)] pointer-events-none" />
                  <input
                    type="text"
                    value={keyword}
                    onChange={(e) => setKeyword(e.target.value)}
                    placeholder="关键词（空格表示同时包含，-词 表示排除，如：聚餐 -取消）"
                    className="w-full h-10 pl-10 pr-9 rounded-xl border text-sm outline-none transition-colors bg-[var(--qa-surface-2)] border-[var(--qa-border)] text-[var(--qa-text)] placeholder:text-[var(--qa-text-muted)] focus:border-[var(--qa-accent)] focus:ring-2 focus:ring-[var(--qa-accent-soft)]"
                  />
                  {keyword && (
                    <button
                      type="button"
                      onClick={() => {
                        setKeyword('');
                        void executeSearch({
                          q: '',
                          regex: regexMode,
                          members: selectedMembers,
                          from: dateFrom,
                          to: dateTo,
                          chip: activeChip,
                          extraMediaTypes: customMediaTypes,
                          extraMsgTypes: customMsgTypes,
                          sort: sortOrder,
                          targetPage: 1,
                        });
                      }}
                      className="absolute right-2.5 p-1 rounded-full text-[var(--qa-text-muted)] hover:text-[var(--qa-text)] hover:bg-[var(--qa-border)]/50"
                      aria-label="清空关键词"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                <InfoTip
                  title="关键词语法"
                  text="多个关键词用空格隔开表示同时包含；在词前加减号可排除，如「聚餐 -取消」。"
                />
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <div className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={regexMode}
                    onClick={() => {
                      const nextRegex = !regexMode;
                      setRegexMode(nextRegex);
                      if (keyword.trim()) {
                        void executeSearch({
                          q: keyword,
                          regex: nextRegex,
                          members: selectedMembers,
                          from: dateFrom,
                          to: dateTo,
                          chip: activeChip,
                          extraMediaTypes: customMediaTypes,
                          extraMsgTypes: customMsgTypes,
                          sort: sortOrder,
                          targetPage: 1,
                        });
                      }
                    }}
                    className={`h-10 px-3 rounded-xl border text-xs font-medium inline-flex items-center gap-2 transition-colors ${
                      regexMode
                        ? 'bg-[var(--qa-accent-soft)] border-[var(--qa-accent)] text-[var(--qa-accent)]'
                        : 'bg-[var(--qa-surface-2)] border-[var(--qa-border)] text-[var(--qa-text-secondary)] hover:text-[var(--qa-text)]'
                    }`}
                  >
                    <Regex className="w-4 h-4 shrink-0" />
                    <span>正则</span>
                    <span
                      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                        regexMode ? 'bg-[var(--qa-accent)]' : 'bg-[var(--qa-border)]'
                      }`}
                    >
                      <span
                        className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform ${
                          regexMode ? 'translate-x-[18px]' : 'translate-x-[2px]'
                        }`}
                      />
                    </span>
                  </button>
                  <InfoTip
                    title="正则表达式"
                    text="开启后按正则表达式匹配消息文本（忽略大小写），适合筛选特定格式如日期、编号或固定句式。"
                  />
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="h-10 px-5 rounded-xl text-sm font-medium text-white inline-flex items-center justify-center gap-1.5 transition-colors bg-[var(--qa-accent)] hover:bg-[var(--qa-accent-hover)] disabled:opacity-60"
                >
                  {loading ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Search className="w-4 h-4" />
                  )}
                  <span>搜索</span>
                </button>
              </div>
            </div>

            {/* Row 2: MemberMultiSelect + Date Range + Sort */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-2.5 items-start">
              <div className="lg:col-span-5">
                <MemberMultiSelect
                  archiveId={archiveId}
                  selected={selectedMembers}
                  onChange={handleMembersChange}
                />
              </div>

              <div className="lg:col-span-5 flex items-center gap-1.5 min-h-[38px] px-2.5 py-1 rounded-xl border bg-[var(--qa-surface-2)] border-[var(--qa-border)]">
                <Calendar className="w-4 h-4 text-[var(--qa-text-muted)] shrink-0" />
                <input
                  type="date"
                  value={dateFrom}
                  onChange={(e) => handleDateChange(e.target.value, dateTo)}
                  aria-label="开始日期"
                  className="w-full min-w-0 bg-transparent text-xs text-[var(--qa-text)] outline-none"
                />
                <span className="text-xs text-[var(--qa-text-muted)] shrink-0">至</span>
                <input
                  type="date"
                  value={dateTo}
                  onChange={(e) => handleDateChange(dateFrom, e.target.value)}
                  aria-label="结束日期"
                  className="w-full min-w-0 bg-transparent text-xs text-[var(--qa-text)] outline-none"
                />
                {(dateFrom || dateTo) && (
                  <button
                    type="button"
                    onClick={() => handleDateChange('', '')}
                    className="p-1 rounded-md text-[var(--qa-text-muted)] hover:text-[var(--qa-text)] hover:bg-[var(--qa-border)]/50 shrink-0"
                    title="清除日期范围"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="lg:col-span-2 flex items-center rounded-xl border p-0.5 bg-[var(--qa-surface-2)] border-[var(--qa-border)] h-[38px]">
                <button
                  type="button"
                  onClick={() => handleSortToggle('desc')}
                  className={`flex-1 h-full rounded-lg text-xs font-medium transition-colors inline-flex items-center justify-center gap-1 ${
                    sortOrder === 'desc'
                      ? 'bg-[var(--qa-surface)] text-[var(--qa-accent)] shadow-sm'
                      : 'text-[var(--qa-text-secondary)] hover:text-[var(--qa-text)]'
                  }`}
                >
                  <ArrowDownUp className="w-3 h-3" />
                  最新
                </button>
                <button
                  type="button"
                  onClick={() => handleSortToggle('asc')}
                  className={`flex-1 h-full rounded-lg text-xs font-medium transition-colors inline-flex items-center justify-center gap-1 ${
                    sortOrder === 'asc'
                      ? 'bg-[var(--qa-surface)] text-[var(--qa-accent)] shadow-sm'
                      : 'text-[var(--qa-text-secondary)] hover:text-[var(--qa-text)]'
                  }`}
                >
                  最早
                </button>
              </div>
            </div>

            {/* Row 3: Media / Message Type Chips */}
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {FILTER_CHIPS.map((chip) => {
                const isActive = activeChip === chip.key;
                return (
                  <button
                    key={chip.key}
                    type="button"
                    onClick={() => handleChipSelect(chip.key)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium transition-colors border ${
                      isActive
                        ? 'bg-[var(--qa-accent)] border-[var(--qa-accent)] text-white shadow-sm'
                        : 'bg-[var(--qa-surface-2)] border-[var(--qa-border)] text-[var(--qa-text-secondary)] hover:text-[var(--qa-text)] hover:border-[var(--qa-accent)]/50'
                    }`}
                  >
                    {chip.icon}
                    <span>{chip.label}</span>
                  </button>
                );
              })}
            </div>
          </form>

          {/* Error Banner */}
          {error && (
            <div className="flex items-center gap-2.5 px-4 py-3 rounded-xl border border-red-500/30 bg-red-500/10 text-red-500 text-sm">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Result Summary Header */}
          {result && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-[var(--qa-text-secondary)]">
              <div className="flex flex-wrap items-center gap-2.5">
                <span>
                  共匹配{' '}
                  <strong className="font-semibold text-[var(--qa-text)] tabular-nums">
                    {result.total.toLocaleString()}
                  </strong>{' '}
                  条消息
                </span>
                <span className="text-[var(--qa-text-muted)]">·</span>
                <span className="text-[var(--qa-text-muted)] tabular-nums">
                  耗时 {result.elapsed_ms} ms
                </span>
                {result.used_substring_fallback && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-[var(--qa-accent-soft)] text-[var(--qa-accent)]">
                    <span>已切换精确片段匹配</span>
                    <InfoTip text="常规词组未直接命中时，系统已自动按精确字符片段为你重新查找。" />
                  </span>
                )}
              </div>

              {result.total > 0 && (
                <div className="text-[var(--qa-text-muted)] tabular-nums">
                  第 {page} / {totalPages} 页 · 每页 {result.page_size} 条
                </div>
              )}
            </div>
          )}

          {/* Result List */}
          {loading && !result ? (
            <div className="flex flex-col items-center justify-center py-20 gap-3 text-[var(--qa-text-muted)]">
              <Loader2 className="w-7 h-7 animate-spin text-[var(--qa-accent)]" />
              <span className="text-sm">正在查找聊天记录...</span>
            </div>
          ) : result && result.messages.length === 0 ? (
            <div className="rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] py-16 px-6 text-center space-y-2">
              <Search className="w-9 h-9 mx-auto text-[var(--qa-text-muted)] opacity-60" />
              <div className="text-sm font-medium text-[var(--qa-text)]">
                没有找到符合条件的聊天记录
              </div>
              <p className="text-xs text-[var(--qa-text-muted)]">
                尝试放宽日期范围、减少筛选条件，或使用空格分隔关键词
              </p>
            </div>
          ) : (
            <div className={`space-y-2.5 transition-opacity ${loading ? 'opacity-65' : 'opacity-100'}`}>
              {result?.messages.map((msg) => (
                <article
                  key={msg.id}
                  className="group rounded-2xl border p-4 transition-all bg-[var(--qa-surface)] border-[var(--qa-border)] hover:border-[var(--qa-accent)]/45 hover:shadow-sm"
                >
                  <div className="flex items-start gap-3">
                    <Avatar
                      src={msg.avatar_url || avatarUrl(archiveId, msg.sender_uin)}
                      name={msg.sender_name}
                      size={38}
                      onClick={msg.sender_uin ? () => onOpenMember(msg.sender_uin) : undefined}
                      className="shrink-0 mt-0.5"
                    />

                    <div className="min-w-0 flex-1">
                      {/* Card Top Line */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <button
                            type="button"
                            onClick={() => msg.sender_uin && onOpenMember(msg.sender_uin)}
                            className="text-sm font-semibold text-[var(--qa-text)] hover:text-[var(--qa-accent)] transition-colors truncate max-w-[240px]"
                          >
                            {msg.sender_name}
                          </button>
                          {msg.msg_type && msg.msg_type !== 'text' && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-[var(--qa-surface-2)] border border-[var(--qa-border)] text-[var(--qa-text-secondary)]">
                              {MSG_TYPE_LABELS[msg.msg_type] || msg.msg_type}
                            </span>
                          )}
                          <span className="text-xs text-[var(--qa-text-muted)] tabular-nums">
                            {formatFullDateTime(msg.timestamp)}
                          </span>
                        </div>

                        <button
                          type="button"
                          onClick={() => onJumpToMessage(msg.id)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium text-white transition-colors bg-[var(--qa-accent)] hover:bg-[var(--qa-accent-hover)] shadow-sm shrink-0"
                        >
                          <span>回到当时现场</span>
                          <ArrowUpRight className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      {/* Optional Reply Preview */}
                      {msg.reply_target && (
                        <div className="mt-2 px-2.5 py-1.5 rounded-lg text-xs bg-[var(--qa-quote-bg)] text-[var(--qa-text-secondary)] border-l-2 border-[var(--qa-accent)]/60 flex items-baseline gap-1.5">
                          <CornerUpLeft className="w-3 h-3 shrink-0 text-[var(--qa-text-muted)] self-center" />
                          <span className="font-medium shrink-0">
                            {msg.reply_target.sender_name || '原消息'}:
                          </span>
                          <span className="truncate">
                            {msg.reply_target.snippet || '[引用消息]'}
                          </span>
                        </div>
                      )}

                      {/* Highlighted Plain Text */}
                      {msg.plain_text && (
                        <div className="mt-2 text-sm leading-relaxed text-[var(--qa-text)] whitespace-pre-wrap break-words">
                          {renderHighlightedText(msg.plain_text, highlightMatcher)}
                        </div>
                      )}

                      {/* Inline Mini Media Thumbnails */}
                      {renderInlineMedia(msg)}
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}

          {/* Pagination */}
          {result && result.total > result.page_size && (
            <div className="flex items-center justify-between pt-2 pb-6">
              <span className="text-xs text-[var(--qa-text-muted)] tabular-nums">
                共 {formatCount(result.total)} 条 · 第 {page} / {totalPages} 页
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={page <= 1 || loading}
                  onClick={() => handlePageChange(page - 1)}
                  className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-xl text-xs font-medium border transition-colors bg-[var(--qa-surface)] border-[var(--qa-border)] text-[var(--qa-text)] hover:border-[var(--qa-accent)] hover:text-[var(--qa-accent)] disabled:opacity-40 disabled:pointer-events-none"
                >
                  <ChevronLeft className="w-4 h-4" />
                  上一页
                </button>
                <span className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[var(--qa-surface)] border border-[var(--qa-border)] text-[var(--qa-text-secondary)] tabular-nums">
                  {page} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={page >= totalPages || loading}
                  onClick={() => handlePageChange(page + 1)}
                  className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-xl text-xs font-medium border transition-colors bg-[var(--qa-surface)] border-[var(--qa-border)] text-[var(--qa-text)] hover:border-[var(--qa-accent)] hover:text-[var(--qa-accent)] disabled:opacity-40 disabled:pointer-events-none"
                >
                  下一页
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
