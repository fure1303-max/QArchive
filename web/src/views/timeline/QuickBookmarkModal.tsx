import React, { useEffect, useState } from 'react';
import { Bookmark, FolderPlus, Loader2, Plus, X } from 'lucide-react';
import { api } from '../../api/client';
import type { ChatMessage, CollectionItem } from '../../types/api';
import { formatFullDateTime } from '../../utils/format';

export interface QuickBookmarkModalProps {
  archiveId: string;
  message: ChatMessage;
  onClose: () => void;
  onSaved?: () => void;
}

const PRESET_COLORS = [
  '#0099FF',
  '#10B981',
  '#F59E0B',
  '#EF4444',
  '#8B5CF6',
  '#EC4899',
];

const MSG_TYPE_LABEL: Record<string, string> = {
  image: '[图片]',
  emoji: '[表情]',
  voice: '[语音]',
  video: '[视频]',
  file: '[文件]',
  forward: '[合并转发]',
  wallet: '[QQ红包]',
  ark: '[分享卡片]',
};

export const QuickBookmarkModal: React.FC<QuickBookmarkModalProps> = ({
  archiveId,
  message,
  onClose,
  onSaved,
}) => {
  const [collections, setCollections] = useState<CollectionItem[]>([]);
  const [loadingCollections, setLoadingCollections] = useState(true);
  const [collectionId, setCollectionId] = useState<number | null>(null);

  const defaultTitle = (message.plain_text || '').trim().slice(0, 48) ||
    `${message.sender_name} 的消息`;
  const [title, setTitle] = useState(defaultTitle);
  const [note, setNote] = useState('');
  const [tagsInput, setTagsInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Inline create collection state
  const [showNewCol, setShowNewCol] = useState(false);
  const [newColName, setNewColName] = useState('');
  const [newColColor, setNewColColor] = useState(PRESET_COLORS[0]);
  const [creatingCol, setCreatingCol] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoadingCollections(true);
    api
      .listCollections(archiveId)
      .then((list) => {
        if (cancelled) return;
        const items = Array.isArray(list) ? list : [];
        setCollections(items);
        if (items.length > 0) {
          setCollectionId(items[0].id);
        }
      })
      .catch(() => {
        if (!cancelled) setCollections([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingCollections(false);
      });
    return () => {
      cancelled = true;
    };
  }, [archiveId]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleCreateCollection = async () => {
    const name = newColName.trim();
    if (!name || creatingCol) return;
    setCreatingCol(true);
    setError(null);
    try {
      const created = await api.createCollection(archiveId, {
        name,
        color: newColColor,
      });
      setCollections((prev) => [created, ...prev]);
      setCollectionId(created.id);
      setNewColName('');
      setShowNewCol(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建合集失败');
    } finally {
      setCreatingCol(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const tags = tagsInput
        .split(/[,，\s]+/)
        .map((t) => t.trim())
        .filter(Boolean);
      await api.createBookmark(archiveId, {
        start_msg_id: message.id,
        end_msg_id: message.id,
        collection_id: collectionId,
        title: title.trim() || defaultTitle,
        note: note.trim(),
        tags,
      });
      onSaved?.();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存收藏失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-[2px] p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[440px] rounded-[14px] border border-[var(--qa-border)] bg-[var(--qa-surface)] text-[var(--qa-text)] shadow-xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--qa-border)]">
          <div className="flex items-center gap-2 font-semibold text-[15px]">
            <Bookmark className="w-4 h-4 text-[var(--qa-accent)]" />
            <span>收藏到名场面</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-[var(--qa-text-muted)] hover:text-[var(--qa-text)] hover:bg-[var(--qa-surface-2)] transition-colors"
            aria-label="关闭"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Message preview */}
        <div className="px-5 pt-4">
          <div className="rounded-[10px] bg-[var(--qa-surface-2)] border border-[var(--qa-border)] px-3 py-2.5 text-[12.5px]">
            <div className="flex items-center justify-between gap-2 text-[11.5px] text-[var(--qa-text-muted)] mb-1">
              <span className="font-medium text-[var(--qa-text-secondary)] truncate">
                {message.sender_name}
              </span>
              <span className="shrink-0">{formatFullDateTime(message.timestamp)}</span>
            </div>
            <p className="text-[var(--qa-text)] line-clamp-2 break-words whitespace-pre-wrap">
              {message.plain_text || MSG_TYPE_LABEL[message.msg_type] || '[聊天消息]'}
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="px-5 py-4 space-y-3.5">
          {/* Title */}
          <div>
            <label className="block text-[12px] font-medium text-[var(--qa-text-secondary)] mb-1">
              标题
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="给这条名场面起个标题"
              className="w-full rounded-[8px] border border-[var(--qa-border)] bg-[var(--qa-surface-2)] px-3 py-2 text-[13px] text-[var(--qa-text)] outline-none focus:border-[var(--qa-accent)] transition-colors"
            />
          </div>

          {/* Collection selector */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-[12px] font-medium text-[var(--qa-text-secondary)]">
                所属合集
              </label>
              <button
                type="button"
                onClick={() => setShowNewCol((v) => !v)}
                className="inline-flex items-center gap-1 text-[11.5px] text-[var(--qa-accent)] hover:underline"
              >
                <FolderPlus className="w-3.5 h-3.5" />
                <span>{showNewCol ? '取消新建' : '新建合集'}</span>
              </button>
            </div>

            {showNewCol ? (
              <div className="rounded-[8px] border border-[var(--qa-border)] bg-[var(--qa-surface-2)] p-2.5 space-y-2">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={newColName}
                    onChange={(e) => setNewColName(e.target.value)}
                    placeholder="合集名称（如：群史名场面）"
                    className="flex-1 rounded-[6px] border border-[var(--qa-border)] bg-[var(--qa-surface)] px-2.5 py-1.5 text-[12.5px] text-[var(--qa-text)] outline-none focus:border-[var(--qa-accent)]"
                  />
                  <button
                    type="button"
                    disabled={!newColName.trim() || creatingCol}
                    onClick={handleCreateCollection}
                    className="inline-flex items-center gap-1 rounded-[6px] bg-[var(--qa-accent)] hover:bg-[var(--qa-accent-hover)] disabled:opacity-50 px-2.5 py-1.5 text-[12px] font-medium text-white transition-colors"
                  >
                    {creatingCol ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Plus className="w-3.5 h-3.5" />
                    )}
                    <span>创建</span>
                  </button>
                </div>
                <div className="flex items-center gap-1.5">
                  {PRESET_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setNewColColor(c)}
                      className={[
                        'w-5 h-5 rounded-full transition-transform',
                        newColColor === c ? 'ring-2 ring-offset-2 ring-[var(--qa-accent)] scale-110' : '',
                      ].join(' ')}
                      style={{ backgroundColor: c }}
                      aria-label={`颜色 ${c}`}
                    />
                  ))}
                </div>
              </div>
            ) : loadingCollections ? (
              <div className="flex items-center gap-2 text-[12px] text-[var(--qa-text-muted)] py-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>加载合集...</span>
              </div>
            ) : (
              <select
                value={collectionId ?? ''}
                onChange={(e) =>
                  setCollectionId(e.target.value ? Number(e.target.value) : null)
                }
                className="w-full rounded-[8px] border border-[var(--qa-border)] bg-[var(--qa-surface-2)] px-3 py-2 text-[13px] text-[var(--qa-text)] outline-none focus:border-[var(--qa-accent)]"
              >
                <option value="">未分类收藏</option>
                {collections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.bookmark_count})
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* Note */}
          <div>
            <label className="block text-[12px] font-medium text-[var(--qa-text-secondary)] mb-1">
              备注（可选）
            </label>
            <textarea
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="写下当时的背景或吐槽..."
              className="w-full rounded-[8px] border border-[var(--qa-border)] bg-[var(--qa-surface-2)] px-3 py-2 text-[13px] text-[var(--qa-text)] outline-none focus:border-[var(--qa-accent)] resize-none"
            />
          </div>

          {/* Tags */}
          <div>
            <label className="block text-[12px] font-medium text-[var(--qa-text-secondary)] mb-1">
              标签（空格或逗号分隔）
            </label>
            <input
              type="text"
              value={tagsInput}
              onChange={(e) => setTagsInput(e.target.value)}
              placeholder="例如：典中典 抽象 语录"
              className="w-full rounded-[8px] border border-[var(--qa-border)] bg-[var(--qa-surface-2)] px-3 py-2 text-[13px] text-[var(--qa-text)] outline-none focus:border-[var(--qa-accent)]"
            />
          </div>

          {error && (
            <div className="text-[12px] text-red-500 bg-red-500/10 rounded-[8px] px-3 py-2">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="rounded-[8px] border border-[var(--qa-border)] px-3.5 py-1.5 text-[13px] text-[var(--qa-text-secondary)] hover:bg-[var(--qa-surface-2)] transition-colors"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-[8px] bg-[var(--qa-accent)] hover:bg-[var(--qa-accent-hover)] disabled:opacity-50 px-4 py-1.5 text-[13px] font-medium text-white transition-colors"
            >
              {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>保存收藏</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
