import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bookmark,
  FolderPlus,
  ExternalLink,
  Trash2,
  Tag,
  Calendar,
  User,
  X,
  Check,
  AlertCircle,
  RefreshCw,
  Sparkles,
  Search,
} from 'lucide-react';
import { api } from '../../api/client';
import type { BookmarkItem, CollectionItem } from '../../types/api';
import { formatFullDateTime } from '../../utils/format';

export interface BookmarksViewProps {
  archiveId: string;
  onJumpToMessage: (msgId: number) => void;
}

const PRESET_COLORS = [
  { hex: '#0099FF', name: 'QQ蓝' },
  { hex: '#10B981', name: '翡翠绿' },
  { hex: '#F59E0B', name: '琥珀黄' },
  { hex: '#F43F5E', name: '玫瑰红' },
  { hex: '#8B5CF6', name: '紫罗兰' },
  { hex: '#06B6D4', name: '湖水青' },
  { hex: '#F97316', name: '活力橙' },
  { hex: '#64748B', name: '沉稳灰' },
];

export const BookmarksView: React.FC<BookmarksViewProps> = ({
  archiveId,
  onJumpToMessage,
}) => {
  const [collections, setCollections] = useState<CollectionItem[]>([]);
  const [bookmarks, setBookmarks] = useState<BookmarkItem[]>([]);
  const [allBookmarksTotal, setAllBookmarksTotal] = useState<number | null>(null);
  const [selectedCollectionId, setSelectedCollectionId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filterText, setFilterText] = useState('');

  // Create collection modal state
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [colName, setColName] = useState('');
  const [colDesc, setColDesc] = useState('');
  const [colColor, setColColor] = useState(PRESET_COLORS[0].hex);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Delete confirmation state
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  const loadData = useCallback(
    async (collectionId: number | null) => {
      setLoading(true);
      setError(null);
      try {
        const [colsRes, bmsRes] = await Promise.all([
          api.listCollections(archiveId),
          api.listBookmarks(archiveId, collectionId ?? undefined),
        ]);
        setCollections(colsRes);
        setBookmarks(bmsRes);
        if (collectionId === null) {
          setAllBookmarksTotal(bmsRes.length);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : '加载收藏夹失败');
      } finally {
        setLoading(false);
      }
    },
    [archiveId]
  );

  // Reset collection filter when archive changes
  useEffect(() => {
    setSelectedCollectionId(null);
    setAllBookmarksTotal(null);
    setConfirmDeleteId(null);
    setFilterText('');
  }, [archiveId]);

  useEffect(() => {
    void loadData(selectedCollectionId);
  }, [loadData, selectedCollectionId]);

  const collectionMap = useMemo(() => {
    const map = new Map<number, CollectionItem>();
    for (const c of collections) {
      map.set(c.id, c);
    }
    return map;
  }, [collections]);

  const totalCountAll = useMemo(() => {
    if (selectedCollectionId === null) return bookmarks.length;
    if (allBookmarksTotal !== null) return allBookmarksTotal;
    return collections.reduce((acc, c) => acc + c.bookmark_count, 0);
  }, [selectedCollectionId, bookmarks.length, allBookmarksTotal, collections]);

  const visibleBookmarks = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return bookmarks;
    return bookmarks.filter((bm) => {
      const hay = [
        bm.title,
        bm.note,
        bm.preview_text,
        bm.sender_name_snapshot,
        bm.date_day,
        ...(bm.tags || []),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [bookmarks, filterText]);

  const handleCreateCollection = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = colName.trim();
    if (!trimmed) {
      setCreateError('请输入合集名称');
      return;
    }
    setCreating(true);
    setCreateError(null);
    try {
      const created = await api.createCollection(archiveId, {
        name: trimmed,
        description: colDesc.trim(),
        color: colColor,
      });
      setCollections((prev) => [created, ...prev]);
      setColName('');
      setColDesc('');
      setColColor(PRESET_COLORS[0].hex);
      setShowCreateModal(false);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : '创建合集失败（名称可能重复）');
    } finally {
      setCreating(false);
    }
  };

  const handleDeleteBookmark = async (bookmarkId: number) => {
    setDeletingId(bookmarkId);
    try {
      await api.deleteBookmark(archiveId, bookmarkId);
      setConfirmDeleteId(null);
      await loadData(selectedCollectionId);
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除收藏失败');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl space-y-5 p-5 sm:p-6">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="flex items-center gap-2 text-xl font-bold text-[var(--qa-text)]">
              <Bookmark className="h-5 w-5 text-[var(--qa-accent)]" />
              名场面收藏
            </h1>
            <p className="mt-0.5 text-xs text-[var(--qa-text-muted)]">
              珍藏群聊高光瞬间、爆笑语录与珍贵回忆，随时一键回到当时现场
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadData(selectedCollectionId)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--qa-border)] bg-[var(--qa-surface)] px-3 py-2 text-xs font-medium text-[var(--qa-text-secondary)] transition-colors hover:bg-[var(--qa-surface-2)] hover:text-[var(--qa-text)]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              刷新
            </button>
            <button
              type="button"
              onClick={() => {
                setCreateError(null);
                setShowCreateModal(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--qa-accent)] px-3.5 py-2 text-xs font-medium text-white shadow-sm transition-colors hover:bg-[var(--qa-accent-hover)]"
            >
              <FolderPlus className="h-4 w-4" />
              新建合集
            </button>
          </div>
        </div>

        {/* Collection Filter Bar + Local Filter */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-3.5 shadow-sm">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setSelectedCollectionId(null)}
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
                selectedCollectionId === null
                  ? 'bg-[var(--qa-accent)] text-white shadow-sm'
                  : 'bg-[var(--qa-surface-2)] text-[var(--qa-text-secondary)] hover:text-[var(--qa-text)]'
              }`}
            >
              <span>全部收藏</span>
              <span
                className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                  selectedCollectionId === null
                    ? 'bg-white/20 text-white'
                    : 'bg-[var(--qa-border)]/70 text-[var(--qa-text-muted)]'
                }`}
              >
                {selectedCollectionId === null ? bookmarks.length : totalCountAll}
              </span>
            </button>

            {collections.map((col) => {
              const active = selectedCollectionId === col.id;
              return (
                <button
                  key={col.id}
                  type="button"
                  title={col.description || col.name}
                  onClick={() => setSelectedCollectionId(col.id)}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
                    active
                      ? 'bg-[var(--qa-accent)] text-white shadow-sm'
                      : 'bg-[var(--qa-surface-2)] text-[var(--qa-text-secondary)] hover:text-[var(--qa-text)]'
                  }`}
                >
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-black/10"
                    style={{ backgroundColor: col.color || '#0099FF' }}
                  />
                  <span className="max-w-[140px] truncate">{col.name}</span>
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                      active
                        ? 'bg-white/20 text-white'
                        : 'bg-[var(--qa-border)]/70 text-[var(--qa-text-muted)]'
                    }`}
                  >
                    {col.bookmark_count}
                  </span>
                </button>
              );
            })}
          </div>

          {bookmarks.length > 0 && (
            <div className="relative min-w-[200px] flex-1 sm:max-w-[240px]">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--qa-text-muted)]" />
              <input
                type="text"
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                placeholder="筛选标题、备注或标签..."
                className="w-full rounded-xl border border-[var(--qa-border)] bg-[var(--qa-surface-2)] py-1.5 pl-8 pr-7 text-xs text-[var(--qa-text)] placeholder:text-[var(--qa-text-muted)] focus:border-[var(--qa-accent)] focus:outline-none"
              />
              {filterText && (
                <button
                  type="button"
                  onClick={() => setFilterText('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--qa-text-muted)] hover:text-[var(--qa-text)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}
        </div>

        {/* Selected Collection Description Banner */}
        {selectedCollectionId !== null && collectionMap.get(selectedCollectionId)?.description && (
          <div className="flex items-center gap-2 rounded-xl border border-[var(--qa-border)] bg-[var(--qa-surface-2)] px-4 py-2.5 text-xs text-[var(--qa-text-secondary)]">
            <span
              className="h-2.5 w-2.5 shrink-0 rounded-full"
              style={{
                backgroundColor: collectionMap.get(selectedCollectionId)?.color || '#0099FF',
              }}
            />
            <span className="font-medium text-[var(--qa-text)]">
              {collectionMap.get(selectedCollectionId)?.name}：
            </span>
            <span>{collectionMap.get(selectedCollectionId)?.description}</span>
          </div>
        )}

        {/* Error Alert */}
        {error && (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-500">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={() => void loadData(selectedCollectionId)}
              className="rounded-lg bg-rose-500/15 px-2.5 py-1 text-xs font-medium hover:bg-rose-500/25"
            >
              重试
            </button>
          </div>
        )}

        {/* Content */}
        {loading ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {[0, 1, 2, 3].map((i) => (
              <div
                key={i}
                className="h-48 animate-pulse rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)]"
              />
            ))}
          </div>
        ) : visibleBookmarks.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[var(--qa-border)] bg-[var(--qa-surface)] px-6 py-14 text-center">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--qa-accent-soft)] text-[var(--qa-accent)]">
              <Sparkles className="h-7 w-7" />
            </div>
            <h3 className="mt-4 text-base font-semibold text-[var(--qa-text)]">
              {filterText
                ? '没有匹配的收藏记录'
                : selectedCollectionId !== null
                ? '这个合集里还没有收藏'
                : '还没有任何名场面收藏'}
            </h3>
            <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-[var(--qa-text-secondary)]">
              {filterText
                ? '试试更换筛选关键词，或切换到「全部收藏」查看。'
                : '在「时间线」中将鼠标悬停在任意消息气泡上，点击收藏书签图标即可添加标题、备注、标签和合集，将高光名场面永久保存！'}
            </p>
            {selectedCollectionId !== null && (
              <button
                type="button"
                onClick={() => setSelectedCollectionId(null)}
                className="mt-4 rounded-xl border border-[var(--qa-border)] bg-[var(--qa-surface-2)] px-4 py-2 text-xs font-medium text-[var(--qa-text)] hover:border-[var(--qa-accent)]"
              >
                查看全部收藏
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {visibleBookmarks.map((bm) => {
              const col = bm.collection_id ? collectionMap.get(bm.collection_id) : undefined;
              const isConfirming = confirmDeleteId === bm.id;
              const isDeleting = deletingId === bm.id;

              return (
                <div
                  key={bm.id}
                  className="flex flex-col justify-between rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-4 shadow-sm transition-colors hover:border-[var(--qa-accent)]/50"
                >
                  <div className="space-y-3">
                    {/* Card Header: Title + Collection Tag */}
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="text-base font-semibold leading-snug text-[var(--qa-text)]">
                        {bm.title || `名场面 #${bm.id}`}
                      </h3>
                      {col && (
                        <button
                          type="button"
                          onClick={() => setSelectedCollectionId(col.id)}
                          className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[var(--qa-surface-2)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--qa-text-secondary)] hover:text-[var(--qa-text)]"
                        >
                          <span
                            className="h-2 w-2 rounded-full"
                            style={{ backgroundColor: col.color || '#0099FF' }}
                          />
                          {col.name}
                        </button>
                      )}
                    </div>

                    {/* Metadata: Sender snapshot & date */}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--qa-text-muted)]">
                      {bm.sender_name_snapshot && (
                        <span className="inline-flex items-center gap-1 text-[var(--qa-text-secondary)]">
                          <User className="h-3.5 w-3.5 text-[var(--qa-accent)]" />
                          {bm.sender_name_snapshot}
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1">
                        <Calendar className="h-3.5 w-3.5" />
                        {bm.start_ts
                          ? formatFullDateTime(bm.start_ts)
                          : bm.date_day || formatFullDateTime(bm.created_at)}
                      </span>
                      {bm.end_msg_id > bm.start_msg_id && (
                        <span className="rounded bg-[var(--qa-surface-2)] px-1.5 py-0.5 text-[10px]">
                          连续片段
                        </span>
                      )}
                    </div>

                    {/* Message Preview Box */}
                    <div className="rounded-xl border-l-[3px] border-[var(--qa-accent)] bg-[var(--qa-surface-2)] px-3 py-2.5 text-sm leading-relaxed text-[var(--qa-text)]">
                      <p className="line-clamp-3 whitespace-pre-wrap break-words">
                        {bm.preview_text || '[媒体或非文本消息]'}
                      </p>
                    </div>

                    {/* User Note */}
                    {bm.note && (
                      <p className="text-xs leading-relaxed text-[var(--qa-text-secondary)]">
                        <span className="font-medium text-[var(--qa-text-muted)]">备注：</span>
                        {bm.note}
                      </p>
                    )}

                    {/* Custom Tags */}
                    {bm.tags && bm.tags.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {bm.tags.map((tag, idx) => (
                          <span
                            key={`${tag}-${idx}`}
                            className="inline-flex items-center gap-1 rounded-md bg-[var(--qa-accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--qa-accent)]"
                          >
                            <Tag className="h-2.5 w-2.5" />
                            {tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Card Footer Actions */}
                  <div className="mt-4 flex items-center justify-between gap-2 border-t border-[var(--qa-border)] pt-3">
                    <button
                      type="button"
                      onClick={() => onJumpToMessage(bm.start_msg_id)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--qa-accent)] px-3.5 py-1.5 text-xs font-medium text-white shadow-sm transition-colors hover:bg-[var(--qa-accent-hover)]"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      回到当时现场
                    </button>

                    {isConfirming ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isDeleting}
                          onClick={() => void handleDeleteBookmark(bm.id)}
                          className="inline-flex items-center gap-1 rounded-lg bg-rose-500 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-rose-600 disabled:opacity-60"
                        >
                          <Check className="h-3.5 w-3.5" />
                          {isDeleting ? '删除中...' : '确认删除'}
                        </button>
                        <button
                          type="button"
                          disabled={isDeleting}
                          onClick={() => setConfirmDeleteId(null)}
                          className="rounded-lg border border-[var(--qa-border)] px-2.5 py-1.5 text-xs text-[var(--qa-text-secondary)] hover:bg-[var(--qa-surface-2)]"
                        >
                          取消
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(bm.id)}
                        className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs text-[var(--qa-text-muted)] transition-colors hover:bg-rose-500/10 hover:text-rose-500"
                        title="删除这条收藏"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        删除
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Create Collection Modal */}
      {showCreateModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
          onClick={() => !creating && setShowCreateModal(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-base font-bold text-[var(--qa-text)]">
                <FolderPlus className="h-4 w-4 text-[var(--qa-accent)]" />
                新建收藏合集
              </h2>
              <button
                type="button"
                disabled={creating}
                onClick={() => setShowCreateModal(false)}
                className="rounded-lg p-1 text-[var(--qa-text-muted)] hover:bg-[var(--qa-surface-2)] hover:text-[var(--qa-text)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreateCollection} className="mt-4 space-y-4">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-[var(--qa-text-secondary)]">
                  合集名称 <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  maxLength={80}
                  required
                  autoFocus
                  value={colName}
                  onChange={(e) => setColName(e.target.value)}
                  placeholder="例如：群史名场面、爆笑神回复、年度大事件"
                  className="w-full rounded-xl border border-[var(--qa-border)] bg-[var(--qa-surface-2)] px-3 py-2 text-sm text-[var(--qa-text)] placeholder:text-[var(--qa-text-muted)] focus:border-[var(--qa-accent)] focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-[var(--qa-text-secondary)]">
                  合集简介（可选）
                </label>
                <textarea
                  rows={2}
                  value={colDesc}
                  onChange={(e) => setColDesc(e.target.value)}
                  placeholder="简单记录这个合集收集的回忆主题..."
                  className="w-full resize-none rounded-xl border border-[var(--qa-border)] bg-[var(--qa-surface-2)] px-3 py-2 text-sm text-[var(--qa-text)] placeholder:text-[var(--qa-text-muted)] focus:border-[var(--qa-accent)] focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-2 block text-xs font-medium text-[var(--qa-text-secondary)]">
                  标识颜色
                </label>
                <div className="flex flex-wrap items-center gap-2.5">
                  {PRESET_COLORS.map((c) => {
                    const selected = colColor === c.hex;
                    return (
                      <button
                        key={c.hex}
                        type="button"
                        title={c.name}
                        onClick={() => setColColor(c.hex)}
                        style={{ backgroundColor: c.hex }}
                        className={`flex h-7 w-7 items-center justify-center rounded-full transition-transform ${
                          selected
                            ? 'scale-110 ring-2 ring-[var(--qa-text)] ring-offset-2 ring-offset-[var(--qa-surface)]'
                            : 'hover:scale-105'
                        }`}
                      >
                        {selected && <Check className="h-3.5 w-3.5 text-white" />}
                      </button>
                    );
                  })}
                </div>
              </div>

              {createError && (
                <div className="flex items-center gap-2 rounded-xl bg-rose-500/10 px-3 py-2 text-xs text-rose-500">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{createError}</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={creating}
                  onClick={() => setShowCreateModal(false)}
                  className="rounded-xl border border-[var(--qa-border)] px-4 py-2 text-xs font-medium text-[var(--qa-text-secondary)] hover:bg-[var(--qa-surface-2)]"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={creating || !colName.trim()}
                  className="rounded-xl bg-[var(--qa-accent)] px-4 py-2 text-xs font-medium text-white shadow-sm transition-colors hover:bg-[var(--qa-accent-hover)] disabled:opacity-60"
                >
                  {creating ? '创建中...' : '创建合集'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
