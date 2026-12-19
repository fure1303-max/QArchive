import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Archive,
  ArrowLeftRight,
  BarChart3,
  Bookmark,
  Check,
  ChevronDown,
  Copy,
  Images,
  Loader2,
  MessageSquare,
  Moon,
  Plus,
  Search,
  Share2,
  Sun,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type { ArchiveSummary, NavTab } from '../../types/api';
import { formatCount, formatDateDay } from '../../utils/format';

export interface SidebarProps {
  archives: ArchiveSummary[];
  selectedArchiveId: string | null;
  onSelectArchive: (archiveId: string) => void;
  onDeleteArchive?: (archiveId: string) => Promise<void>;
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  onImportNewGroup: () => void;
  onExportCurrent?: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
}

const NAV_ITEMS: Array<{
  id: NavTab;
  label: string;
  icon: React.FC<{ className?: string }>;
  requiresArchive: boolean;
}> = [
  { id: 'timeline', label: '时间线', icon: MessageSquare, requiresArchive: true },
  { id: 'search', label: '组合搜索', icon: Search, requiresArchive: true },
  { id: 'gallery', label: '媒体画廊', icon: Images, requiresArchive: true },
  { id: 'members', label: '群友名录', icon: Users, requiresArchive: true },
  { id: 'analytics', label: '数据时光机', icon: BarChart3, requiresArchive: true },
  { id: 'bookmarks', label: '名场面收藏', icon: Bookmark, requiresArchive: true },
  { id: 'wizard', label: '导入与导出', icon: ArrowLeftRight, requiresArchive: false },
];

function formatDateSpan(firstTs: number, lastTs: number): string {
  const s = formatDateDay(firstTs);
  const e = formatDateDay(lastTs);
  if (!s && !e) return '暂无时间范围';
  if (s === e) return s;
  return `${s.slice(0, 7)} ~ ${e.slice(0, 7)}`;
}

const AUTHOR_QQ = '318578587';

export const Sidebar: React.FC<SidebarProps> = ({
  archives,
  selectedArchiveId,
  onSelectArchive,
  onDeleteArchive,
  activeTab,
  onSelectTab,
  onImportNewGroup,
  onExportCurrent,
  theme,
  onToggleTheme,
}) => {
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [copiedQQ, setCopiedQQ] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ArchiveSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const currentArchive = archives.find((a) => a.archive_id === selectedArchiveId) || null;

  useEffect(() => {
    if (!dropdownOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [dropdownOpen]);

  useEffect(() => {
    if (!aboutOpen && !deleteTarget) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (aboutOpen) setAboutOpen(false);
        if (deleteTarget && !deleting) {
          setDeleteTarget(null);
          setDeleteError(null);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [aboutOpen, deleteTarget, deleting]);

  const handleConfirmDelete = async () => {
    if (!deleteTarget || !onDeleteArchive || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await onDeleteArchive(deleteTarget.archive_id);
      setDeleteTarget(null);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : '删除失败，请稍后重试');
    } finally {
      setDeleting(false);
    }
  };

  const handleCopyQQ = async () => {
    try {
      await navigator.clipboard.writeText(AUTHOR_QQ);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = AUTHOR_QQ;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
      } finally {
        document.body.removeChild(ta);
      }
    }
    setCopiedQQ(true);
    window.setTimeout(() => setCopiedQQ(false), 1800);
  };

  return (
    <>
      <aside className="w-[236px] shrink-0 h-full flex flex-col bg-[var(--qa-surface)] border-r border-[var(--qa-border)] select-none">
        {/* Brand Header */}
        <div className="px-4 pt-4 pb-3 flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-[10px] bg-[var(--qa-accent)] flex items-center justify-center text-white shadow-sm shrink-0">
            <Archive className="w-4 h-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="text-[15px] font-semibold tracking-tight text-[var(--qa-text)] leading-tight">
                QArchive
              </span>
              <span className="px-1.5 py-[1px] rounded text-[10px] font-mono font-medium bg-[var(--qa-surface-2)] border border-[var(--qa-border)] text-[var(--qa-text-muted)] leading-tight">
                v0.1
              </span>
            </div>
            <div className="text-[11px] text-[var(--qa-text-muted)] truncate mt-0.5">
              QQ 群聊记忆档案馆
            </div>
          </div>
        </div>

        {/* Archive Switcher */}
        <div className="px-3 pb-3 relative" ref={dropdownRef}>
          <button
            type="button"
            onClick={() => setDropdownOpen((o) => !o)}
            className="w-full px-3 py-2.5 rounded-[10px] bg-[var(--qa-surface-2)] border border-[var(--qa-border)] hover:border-[var(--qa-accent)]/50 transition-colors text-left flex items-center justify-between gap-2"
          >
            <div className="min-w-0 flex-1">
              {currentArchive ? (
                <>
                  <div className="text-[13px] font-medium text-[var(--qa-text)] truncate">
                    {currentArchive.group_name}
                  </div>
                  <div className="text-[11px] text-[var(--qa-text-muted)] mt-0.5 flex items-center gap-1.5 truncate">
                    <span>{formatCount(currentArchive.total_messages)} 条</span>
                    <span>·</span>
                    <span>{formatDateSpan(currentArchive.first_ts, currentArchive.last_ts)}</span>
                  </div>
                </>
              ) : (
                <>
                  <div className="text-[13px] font-medium text-[var(--qa-text-secondary)] truncate">
                    暂无群聊档案
                  </div>
                  <div className="text-[11px] text-[var(--qa-text-muted)] mt-0.5">
                    前往导入与导出添加
                  </div>
                </>
              )}
            </div>
            <ChevronDown
              className={`w-4 h-4 shrink-0 text-[var(--qa-text-muted)] transition-transform ${
                dropdownOpen ? 'rotate-180' : ''
              }`}
            />
          </button>

          {dropdownOpen && (
            <div className="absolute left-3 right-3 top-[64px] z-30 rounded-xl bg-[var(--qa-surface)] border border-[var(--qa-border)] shadow-lg py-1.5 max-h-[340px] overflow-y-auto">
              {archives.length === 0 ? (
                <div className="px-3 py-4 text-xs text-center text-[var(--qa-text-muted)]">
                  还没有导入任何群聊档案
                </div>
              ) : (
                archives.map((arch) => {
                  const isSelected = arch.archive_id === selectedArchiveId;
                  return (
                    <div
                      key={arch.archive_id}
                      className={`group flex items-center justify-between gap-1 px-2 py-1 transition-colors ${
                        isSelected
                          ? 'bg-[var(--qa-accent-soft)]'
                          : 'hover:bg-[var(--qa-surface-2)]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onSelectArchive(arch.archive_id);
                          setDropdownOpen(false);
                        }}
                        className="min-w-0 flex-1 px-1 py-1 text-left flex items-start justify-between gap-2"
                      >
                        <div className="min-w-0 flex-1">
                          <div
                            className={`text-[13px] truncate ${
                              isSelected
                                ? 'font-semibold text-[var(--qa-accent)]'
                                : 'font-medium text-[var(--qa-text)]'
                            }`}
                          >
                            {arch.group_name}
                          </div>
                          <div className="text-[11px] text-[var(--qa-text-muted)] mt-0.5">
                            {formatCount(arch.total_messages)} 条 ·{' '}
                            {formatDateSpan(arch.first_ts, arch.last_ts)}
                          </div>
                        </div>
                        {isSelected && (
                          <Check className="w-4 h-4 shrink-0 text-[var(--qa-accent)] mt-0.5" />
                        )}
                      </button>

                      {onDeleteArchive && (
                        <button
                          type="button"
                          title={`删除「${arch.group_name}」归档`}
                          aria-label={`删除 ${arch.group_name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setDropdownOpen(false);
                            setDeleteError(null);
                            setDeleteTarget(arch);
                          }}
                          className="p-1.5 rounded-lg text-[var(--qa-text-muted)] opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-red-500 hover:bg-red-500/10 transition-all shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })
              )}

              <div className="border-t border-[var(--qa-border)] mt-1 pt-1 px-1.5 space-y-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setDropdownOpen(false);
                    onImportNewGroup();
                  }}
                  className="w-full px-2.5 py-1.5 rounded-lg text-xs font-medium text-[var(--qa-accent)] hover:bg-[var(--qa-accent-soft)] flex items-center gap-1.5 transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  导入或合并新群聊
                </button>
                {currentArchive && onExportCurrent && (
                  <button
                    type="button"
                    onClick={() => {
                      setDropdownOpen(false);
                      onExportCurrent();
                    }}
                    className="w-full px-2.5 py-1.5 rounded-lg text-xs font-medium text-[var(--qa-text-secondary)] hover:text-[var(--qa-text)] hover:bg-[var(--qa-surface-2)] flex items-center gap-1.5 transition-colors"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    导出当前归档
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Primary Navigation */}
        <nav className="flex-1 px-2.5 py-1 space-y-0.5 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const disabled = item.requiresArchive && !selectedArchiveId;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                disabled={disabled}
                onClick={() => onSelectTab(item.id)}
                className={`relative w-full flex items-center gap-2.5 px-3 py-2.5 rounded-[10px] text-[13.5px] transition-colors ${
                  active
                    ? 'bg-[var(--qa-accent-soft)] text-[var(--qa-accent)] font-medium'
                    : disabled
                      ? 'text-[var(--qa-text-muted)]/50 cursor-not-allowed'
                      : 'text-[var(--qa-text-secondary)] hover:bg-[var(--qa-surface-2)] hover:text-[var(--qa-text)]'
                }`}
              >
                {active && (
                  <span className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r-full bg-[var(--qa-accent)]" />
                )}
                <Icon className="w-[17px] h-[17px] shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Footer: Editorial Creator Signature & Theme Toggle */}
        <div className="px-3 py-2.5 border-t border-[var(--qa-border)] flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setAboutOpen(true)}
            title="关于 QArchive · 点击查看作者联系方式"
            className="group text-left px-1.5 py-1 -ml-1 rounded-lg hover:bg-[var(--qa-surface-2)] transition-colors min-w-0 flex-1"
          >
            <div className="text-[9px] font-mono font-medium uppercase tracking-[0.14em] text-[var(--qa-text-muted)]/80 leading-none">
              CRAFTED BY
            </div>
            <div className="mt-1 flex items-center gap-1.5 min-w-0">
              <span className="w-1.5 h-1.5 rounded-full bg-[#FF8A2B] shrink-0 group-hover:scale-125 transition-transform" />
              <span className="text-[11.5px] font-medium text-[var(--qa-text-secondary)] group-hover:text-[var(--qa-text)] truncate leading-none transition-colors">
                地橘子不爱吃橘子
              </span>
            </div>
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            title={theme === 'dark' ? '切换到浅色模式' : '切换到深色模式'}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[var(--qa-surface-2)] border border-[var(--qa-border)] text-[var(--qa-text-secondary)] hover:text-[var(--qa-text)] hover:border-[var(--qa-accent)]/40 transition-colors shrink-0"
          >
            {theme === 'dark' ? (
              <>
                <Sun className="w-3.5 h-3.5 text-amber-400" />
                <span>浅色</span>
              </>
            ) : (
              <>
                <Moon className="w-3.5 h-3.5 text-slate-600" />
                <span>深色</span>
              </>
            )}
          </button>
        </div>
      </aside>

      {/* About QArchive Modal */}
      {aboutOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="qa-about-title"
            onClick={() => setAboutOpen(false)}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-[380px] rounded-2xl bg-[var(--qa-surface)] border border-[var(--qa-border)] shadow-2xl overflow-hidden"
            >
              {/* Header */}
              <div className="px-5 pt-5 pb-4 flex items-start justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-xl bg-[var(--qa-accent)] flex items-center justify-center text-white shadow-sm shrink-0">
                    <Archive className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <h2
                      id="qa-about-title"
                      className="text-[15px] font-semibold text-[var(--qa-text)] leading-snug"
                    >
                      关于 QArchive
                    </h2>
                    <p className="text-xs text-[var(--qa-text-muted)] mt-0.5 truncate">
                      QArchive · QQ 群聊记忆档案馆
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setAboutOpen(false)}
                  aria-label="关闭"
                  className="p-1.5 rounded-lg text-[var(--qa-text-muted)] hover:text-[var(--qa-text)] hover:bg-[var(--qa-surface-2)] transition-colors shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Author Card */}
              <div className="px-5 pb-5 space-y-3.5">
                <div className="rounded-xl bg-[var(--qa-surface-2)] border border-[var(--qa-border)] p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-3 text-[13px]">
                    <span className="text-[var(--qa-text-muted)] shrink-0">作者</span>
                    <span className="font-medium text-[var(--qa-text)] flex items-center gap-1.5 truncate">
                      <span className="w-2 h-2 rounded-full bg-[#FF8A2B] shrink-0" />
                      地橘子不爱吃橘子
                    </span>
                  </div>

                  <div className="h-px bg-[var(--qa-border)]" />

                  <div className="flex items-center justify-between gap-3 text-[13px]">
                    <span className="text-[var(--qa-text-muted)] shrink-0">QQ</span>
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-medium text-[var(--qa-text)] tabular-nums">
                        {AUTHOR_QQ}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCopyQQ()}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors border ${
                          copiedQQ
                            ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30'
                            : 'bg-[var(--qa-surface)] text-[var(--qa-text-secondary)] hover:text-[var(--qa-accent)] border-[var(--qa-border)] hover:border-[var(--qa-accent)]/40'
                        }`}
                      >
                        {copiedQQ ? (
                          <>
                            <Check className="w-3 h-3" />
                            已复制
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            复制
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                </div>

                <p className="text-[11.5px] text-center text-[var(--qa-text-muted)]">
                  纯本地运行的 QQ 群聊归档、检索与回顾工具 · 开源免费
                </p>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* Delete Archive Confirmation Modal */}
      {deleteTarget &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="qa-delete-archive-title"
            onClick={() => {
              if (!deleting) {
                setDeleteTarget(null);
                setDeleteError(null);
              }
            }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-[400px] rounded-2xl bg-[var(--qa-surface)] border border-[var(--qa-border)] shadow-2xl overflow-hidden"
            >
              <div className="px-5 pt-5 pb-4 flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-red-500/15 text-red-500 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div className="min-w-0 flex-1">
                  <h2
                    id="qa-delete-archive-title"
                    className="text-[15px] font-semibold text-[var(--qa-text)]"
                  >
                    删除本地归档
                  </h2>
                  <p className="text-xs text-[var(--qa-text-secondary)] mt-1 leading-relaxed">
                    确定要删除「<span className="font-medium text-[var(--qa-text)]">{deleteTarget.group_name}</span>」（{formatCount(deleteTarget.total_messages)} 条消息）的本地归档吗？
                  </p>
                  <p className="text-[11.5px] text-[var(--qa-text-muted)] mt-1.5 leading-relaxed">
                    此操作仅移除 QArchive 中的归档副本与收藏，不会影响电脑上原本的 QQ 聊天记录。
                  </p>
                </div>
              </div>

              {deleteError && (
                <div className="mx-5 mb-3 px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/20 text-xs text-red-500">
                  {deleteError}
                </div>
              )}

              <div className="px-5 py-3.5 bg-[var(--qa-surface-2)] border-t border-[var(--qa-border)] flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => {
                    setDeleteTarget(null);
                    setDeleteError(null);
                  }}
                  className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-[var(--qa-text-secondary)] hover:text-[var(--qa-text)] hover:bg-[var(--qa-surface)] border border-[var(--qa-border)] transition-colors disabled:opacity-50"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => void handleConfirmDelete()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium bg-red-500 hover:bg-red-600 text-white transition-colors disabled:opacity-60"
                >
                  {deleting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {deleting ? '删除中...' : '确认删除'}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
};

export default Sidebar;
