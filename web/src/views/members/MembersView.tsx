import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Image as ImageIcon,
  ImagePlus,
  MessageSquare,
  Search,
  UserCircle2,
  Users,
  X,
} from 'lucide-react';
import { api, avatarUrl } from '../../api/client';
import { Avatar } from '../../components/common/Avatar';
import type { MemberItem } from '../../types/api';
import { formatCount, formatDateDay } from '../../utils/format';
import { AvatarManagerModal } from './AvatarManagerModal';

export interface MembersViewProps {
  archiveId: string;
  onOpenMember: (uin: number) => void;
  onSearchByMember: (uin: number) => void;
  onOpenMemberGallery: (uin: number) => void;
  avatarVersion: number;
  onAvatarsUpdated: () => void;
}

type MemberSort = 'msg_count' | 'media_count' | 'last_seen' | 'first_seen';

const PAGE_SIZE = 48;

const SORT_OPTIONS: { value: MemberSort; label: string }[] = [
  { value: 'msg_count', label: '发言最多' },
  { value: 'media_count', label: '媒体最多' },
  { value: 'last_seen', label: '最近活跃' },
  { value: 'first_seen', label: '最早出现' },
];

function getAvatarBadge(
  layer: MemberItem['avatar_active_layer']
): { label: string; style: React.CSSProperties } | null {
  if (layer === 'custom') {
    return {
      label: '自定义',
      style: {
        backgroundColor: 'var(--qa-accent-soft)',
        color: 'var(--qa-accent)',
      },
    };
  }
  if (layer === 'cached') {
    return {
      label: '已缓存',
      style: {
        backgroundColor: 'rgba(16, 185, 129, 0.15)',
        color: '#10b981',
      },
    };
  }
  return null;
}

export const MembersView: React.FC<MembersViewProps> = ({
  archiveId,
  onOpenMember,
  onSearchByMember,
  onOpenMemberGallery,
  avatarVersion,
  onAvatarsUpdated,
}) => {
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [sort, setSort] = useState<MemberSort>('msg_count');
  const [page, setPage] = useState(1);

  const [members, setMembers] = useState<MemberItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [avatarModalOpen, setAvatarModalOpen] = useState(false);

  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
      setPage(1);
    }, 250);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    setPage(1);
    setSearchInput('');
    setDebouncedQuery('');
  }, [archiveId]);

  const fetchMembers = useCallback(
    async (signal?: { cancelled: boolean }) => {
      setLoading(true);
      setError(null);
      try {
        const res = await api.listMembers(archiveId, {
          q: debouncedQuery,
          sort,
          page,
          page_size: PAGE_SIZE,
        });
        if (signal?.cancelled) return;
        setMembers(res.members);
        setTotal(res.total);
      } catch (err) {
        if (signal?.cancelled) return;
        setError(err instanceof Error ? err.message : '加载群友列表失败');
      } finally {
        if (!signal?.cancelled) {
          setLoading(false);
        }
      }
    },
    [archiveId, debouncedQuery, sort, page]
  );

  useEffect(() => {
    const signal = { cancelled: false };
    void fetchMembers(signal);
    return () => {
      signal.cancelled = true;
    };
  }, [fetchMembers, avatarVersion]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const pageNumbers = useMemo(() => {
    const pages: (number | 'ellipsis')[] = [];
    if (totalPages <= 7) {
      for (let i = 1; i <= totalPages; i++) pages.push(i);
    } else {
      pages.push(1);
      if (page > 3) pages.push('ellipsis');
      const start = Math.max(2, page - 1);
      const end = Math.min(totalPages - 1, page + 1);
      for (let i = start; i <= end; i++) pages.push(i);
      if (page < totalPages - 2) pages.push('ellipsis');
      pages.push(totalPages);
    }
    return pages;
  }, [page, totalPages]);

  const goToPage = (nextPage: number) => {
    const clamped = Math.max(1, Math.min(totalPages, nextPage));
    if (clamped !== page) {
      setPage(clamped);
      scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  return (
    <div
      className="h-full flex flex-col overflow-hidden"
      style={{ backgroundColor: 'var(--qa-bg)', color: 'var(--qa-text)' }}
    >
      {/* Top Toolbar */}
      <div
        className="px-6 py-4 border-b shrink-0 space-y-3"
        style={{
          backgroundColor: 'var(--qa-surface)',
          borderColor: 'var(--qa-border)',
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div
              className="w-9 h-9 rounded-xl flex items-center justify-center"
              style={{
                backgroundColor: 'var(--qa-accent-soft)',
                color: 'var(--qa-accent)',
              }}
            >
              <Users className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-lg font-bold leading-tight">群友名录</h1>
                <span
                  className="px-2 py-0.5 rounded-full text-xs font-medium"
                  style={{
                    backgroundColor: 'var(--qa-surface-2)',
                    color: 'var(--qa-text-secondary)',
                  }}
                >
                  共 {formatCount(total)} 位
                </span>
              </div>
              <p className="text-xs mt-0.5" style={{ color: 'var(--qa-text-secondary)' }}>
                点击任意群友查看个人档案、历史群名片、24小时作息与头像设置
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setAvatarModalOpen(true)}
            className="px-4 py-2.5 rounded-xl text-sm font-medium text-white shadow-sm transition-opacity hover:opacity-90 flex items-center gap-2 shrink-0"
            style={{ backgroundColor: 'var(--qa-accent)' }}
          >
            <ImagePlus className="w-4 h-4" />
            头像管理（获取 / 导入）
          </button>
        </div>

        {/* Search + Sort Controls */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
          <div className="relative flex-1">
            <Search
              className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: 'var(--qa-text-muted)' }}
            />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="搜索 QQ号 / UID / 昵称 / 群名片 / 历史曾用名 / 自定义备注"
              className="w-full pl-10 pr-9 py-2 text-sm rounded-xl border outline-none transition-colors"
              style={{
                backgroundColor: 'var(--qa-surface-2)',
                borderColor: 'var(--qa-border)',
                color: 'var(--qa-text)',
              }}
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => setSearchInput('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md hover:opacity-75"
                style={{ color: 'var(--qa-text-muted)' }}
                aria-label="清空搜索"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <div
            className="flex items-center gap-2 px-3 py-2 rounded-xl border shrink-0"
            style={{
              backgroundColor: 'var(--qa-surface-2)',
              borderColor: 'var(--qa-border)',
            }}
          >
            <ArrowUpDown className="w-4 h-4 shrink-0" style={{ color: 'var(--qa-text-muted)' }} />
            <select
              value={sort}
              onChange={(e) => {
                setSort(e.target.value as MemberSort);
                setPage(1);
              }}
              aria-label="排序方式"
              className="text-sm bg-transparent outline-none cursor-pointer pr-1"
              style={{ color: 'var(--qa-text)' }}
            >
              {SORT_OPTIONS.map((opt) => (
                <option
                  key={opt.value}
                  value={opt.value}
                  style={{
                    backgroundColor: 'var(--qa-surface)',
                    color: 'var(--qa-text)',
                  }}
                >
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Main Content Area */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-6 py-5">
        {error ? (
          <div className="max-w-lg mx-auto my-12 rounded-2xl p-6 border border-red-500/30 bg-red-500/10 text-center space-y-3">
            <AlertCircle className="w-8 h-8 text-red-500 mx-auto" />
            <div className="text-sm text-red-600 dark:text-red-400">{error}</div>
            <button
              type="button"
              onClick={() => void fetchMembers()}
              className="px-4 py-1.5 rounded-lg text-xs font-medium text-white"
              style={{ backgroundColor: 'var(--qa-accent)' }}
            >
              重新加载
            </button>
          </div>
        ) : loading && members.length === 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3.5">
            {Array.from({ length: 12 }).map((_, i) => (
              <div
                key={i}
                className="rounded-2xl p-4 border animate-pulse space-y-3"
                style={{
                  backgroundColor: 'var(--qa-surface)',
                  borderColor: 'var(--qa-border)',
                }}
              >
                <div className="flex items-center gap-3">
                  <div
                    className="w-12 h-12 rounded-full shrink-0"
                    style={{ backgroundColor: 'var(--qa-surface-2)' }}
                  />
                  <div className="flex-1 space-y-2">
                    <div
                      className="h-4 w-2/3 rounded"
                      style={{ backgroundColor: 'var(--qa-surface-2)' }}
                    />
                    <div
                      className="h-3 w-1/2 rounded"
                      style={{ backgroundColor: 'var(--qa-surface-2)' }}
                    />
                  </div>
                </div>
                <div
                  className="h-8 rounded-lg"
                  style={{ backgroundColor: 'var(--qa-surface-2)' }}
                />
              </div>
            ))}
          </div>
        ) : members.length === 0 ? (
          <div className="max-w-md mx-auto my-16 text-center space-y-3">
            <UserCircle2
              className="w-12 h-12 mx-auto opacity-40"
              style={{ color: 'var(--qa-text-muted)' }}
            />
            <div className="text-base font-medium">未找到匹配的群友</div>
            <p className="text-xs" style={{ color: 'var(--qa-text-secondary)' }}>
              {debouncedQuery
                ? `没有匹配 “${debouncedQuery}” 的 QQ 号、昵称、群名片或历史曾用名`
                : '当前归档暂无成员记录'}
            </p>
            {debouncedQuery && (
              <button
                type="button"
                onClick={() => setSearchInput('')}
                className="px-4 py-2 rounded-xl text-xs font-medium text-white"
                style={{ backgroundColor: 'var(--qa-accent)' }}
              >
                清除搜索条件
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-5">
            {/* Responsive Member Cards Grid */}
            <div
              className={`grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3.5 transition-opacity ${
                loading ? 'opacity-60' : 'opacity-100'
              }`}
            >
              {members.map((m) => {
                const avatarBadge = getAvatarBadge(m.avatar_active_layer);
                const imgSrc = avatarUrl(archiveId, m.uin, avatarVersion);
                return (
                  <div
                    key={m.uin}
                    className="rounded-2xl p-4 border flex flex-col justify-between gap-3 transition-all hover:shadow-md hover:border-[#0099FF]/50"
                    style={{
                      backgroundColor: 'var(--qa-surface)',
                      borderColor: 'var(--qa-border)',
                    }}
                  >
                    {/* Top Row: Avatar + Identity */}
                    <div className="space-y-3">
                      <div className="flex items-start gap-3">
                        <div className="shrink-0">
                          <Avatar
                            src={imgSrc}
                            name={m.display_name}
                            size={50}
                            onClick={() => onOpenMember(m.uin)}
                            className="cursor-pointer hover:opacity-90 transition-opacity"
                          />
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => onOpenMember(m.uin)}
                              className="text-sm font-semibold truncate hover:underline text-left"
                              title={m.display_name}
                            >
                              {m.display_name}
                            </button>
                            {m.role === 3 && (
                              <span
                                className="px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0"
                                style={{
                                  backgroundColor: 'var(--qa-accent-soft)',
                                  color: 'var(--qa-accent)',
                                }}
                              >
                                管理
                              </span>
                            )}
                            {m.level > 0 && (
                              <span
                                className="px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0 border"
                                style={{
                                  borderColor: 'var(--qa-border)',
                                  color: 'var(--qa-text-muted)',
                                }}
                              >
                                Lv.{m.level}
                              </span>
                            )}
                          </div>

                          <div
                            className="text-xs font-mono mt-0.5 truncate"
                            style={{ color: 'var(--qa-text-muted)' }}
                          >
                            QQ {m.uin}
                          </div>

                          {(avatarBadge ||
                            (m.custom_alias &&
                              m.latest_nick &&
                              m.custom_alias !== m.latest_nick)) && (
                            <div className="mt-1.5 flex items-center gap-1.5 flex-wrap">
                              {avatarBadge && (
                                <span
                                  className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium"
                                  style={avatarBadge.style}
                                >
                                  {avatarBadge.label}
                                </span>
                              )}
                              {m.custom_alias &&
                                m.latest_nick &&
                                m.custom_alias !== m.latest_nick && (
                                  <span
                                    className="text-[11px] truncate max-w-[110px]"
                                    style={{ color: 'var(--qa-text-muted)' }}
                                    title={`原昵称：${m.latest_nick}`}
                                  >
                                    ({m.latest_nick})
                                  </span>
                                )}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Interactive Metrics Row (Click 发言 -> Search, Click 媒体 -> Gallery) */}
                      <div
                        className="rounded-xl p-1 grid grid-cols-2 gap-1 text-xs"
                        style={{ backgroundColor: 'var(--qa-surface-2)' }}
                      >
                        <button
                          type="button"
                          onClick={() => onSearchByMember(m.uin)}
                          className="flex items-center gap-1.5 min-w-0 px-2 py-1.5 rounded-lg transition-colors hover:bg-black/5 dark:hover:bg-white/5 text-left"
                          title="查看 TA 的发言记录"
                        >
                          <MessageSquare
                            className="w-3.5 h-3.5 shrink-0"
                            style={{ color: 'var(--qa-accent)' }}
                          />
                          <span className="font-semibold truncate">
                            {formatCount(m.msg_count)}
                          </span>
                          <span style={{ color: 'var(--qa-text-muted)' }}>发言</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenMemberGallery(m.uin)}
                          className="flex items-center gap-1.5 min-w-0 px-2 py-1.5 rounded-lg transition-colors hover:bg-black/5 dark:hover:bg-white/5 text-left"
                          title="查看 TA 发送的全部媒体"
                        >
                          <ImageIcon className="w-3.5 h-3.5 shrink-0 text-emerald-500" />
                          <span className="font-semibold truncate">
                            {formatCount(m.media_count)}
                          </span>
                          <span style={{ color: 'var(--qa-text-muted)' }}>媒体</span>
                        </button>
                      </div>

                      {/* Custom Tags (if any) */}
                      {m.custom_tags.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {m.custom_tags.slice(0, 4).map((tag) => (
                            <span
                              key={tag}
                              className="px-2 py-0.5 rounded-full text-[11px]"
                              style={{
                                backgroundColor: 'var(--qa-accent-soft)',
                                color: 'var(--qa-accent)',
                              }}
                            >
                              #{tag}
                            </span>
                          ))}
                          {m.custom_tags.length > 4 && (
                            <span
                              className="px-1.5 py-0.5 rounded-full text-[11px]"
                              style={{
                                backgroundColor: 'var(--qa-surface-2)',
                                color: 'var(--qa-text-muted)',
                              }}
                            >
                              +{m.custom_tags.length - 4}
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Footer: Last Seen + Quick Buttons */}
                    <div
                      className="pt-2.5 border-t space-y-2.5"
                      style={{ borderColor: 'var(--qa-border)' }}
                    >
                      <div
                        className="text-[11px] flex items-center gap-1.5"
                        style={{ color: 'var(--qa-text-muted)' }}
                      >
                        <Clock className="w-3 h-3 shrink-0" />
                        <span>
                          最近活跃：{m.last_seen_ts ? formatDateDay(m.last_seen_ts) : '未知'}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => onOpenMember(m.uin)}
                          className="py-1.5 px-2.5 rounded-lg text-xs font-medium border transition-colors hover:border-[#0099FF]/50"
                          style={{
                            backgroundColor: 'var(--qa-surface-2)',
                            borderColor: 'var(--qa-border)',
                            color: 'var(--qa-text)',
                          }}
                        >
                          查看档案
                        </button>
                        <button
                          type="button"
                          onClick={() => onSearchByMember(m.uin)}
                          className="py-1.5 px-2.5 rounded-lg text-xs font-medium transition-opacity hover:opacity-80"
                          style={{
                            backgroundColor: 'var(--qa-accent-soft)',
                            color: 'var(--qa-accent)',
                          }}
                        >
                          TA的发言
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Pagination Bar */}
            {totalPages > 1 && (
              <div
                className="flex flex-wrap items-center justify-between gap-3 pt-2 pb-4 border-t"
                style={{ borderColor: 'var(--qa-border)' }}
              >
                <div className="text-xs" style={{ color: 'var(--qa-text-secondary)' }}>
                  第 <strong style={{ color: 'var(--qa-text)' }}>{page}</strong> / {totalPages} 页 ·
                  共 {formatCount(total)} 位群友
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => goToPage(page - 1)}
                    className="px-2.5 py-1.5 rounded-lg text-xs border flex items-center gap-1 disabled:opacity-40 transition-colors hover:border-[#0099FF]/50"
                    style={{
                      backgroundColor: 'var(--qa-surface)',
                      borderColor: 'var(--qa-border)',
                    }}
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    上一页
                  </button>

                  {pageNumbers.map((item, idx) =>
                    item === 'ellipsis' ? (
                      <span
                        key={`e-${idx}`}
                        className="px-2 text-xs"
                        style={{ color: 'var(--qa-text-muted)' }}
                      >
                        ...
                      </span>
                    ) : (
                      <button
                        key={item}
                        type="button"
                        onClick={() => goToPage(item)}
                        className="min-w-[30px] h-[30px] px-2 rounded-lg text-xs font-medium border transition-colors"
                        style={
                          item === page
                            ? {
                                backgroundColor: 'var(--qa-accent)',
                                borderColor: 'var(--qa-accent)',
                                color: '#FFFFFF',
                              }
                            : {
                                backgroundColor: 'var(--qa-surface)',
                                borderColor: 'var(--qa-border)',
                                color: 'var(--qa-text)',
                              }
                        }
                      >
                        {item}
                      </button>
                    )
                  )}

                  <button
                    type="button"
                    disabled={page >= totalPages}
                    onClick={() => goToPage(page + 1)}
                    className="px-2.5 py-1.5 rounded-lg text-xs border flex items-center gap-1 disabled:opacity-40 transition-colors hover:border-[#0099FF]/50"
                    style={{
                      backgroundColor: 'var(--qa-surface)',
                      borderColor: 'var(--qa-border)',
                    }}
                  >
                    下一页
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Avatar Manager Modal */}
      <AvatarManagerModal
        archiveId={archiveId}
        open={avatarModalOpen}
        onClose={() => setAvatarModalOpen(false)}
        onAvatarsUpdated={onAvatarsUpdated}
      />
    </div>
  );
};

export default MembersView;
