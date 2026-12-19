import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Loader2, Search, Users, X } from 'lucide-react';
import { api } from '../../api/client';
import type { MemberItem } from '../../types/api';
import { formatCount } from '../../utils/format';
import { Avatar } from '../../components/common/Avatar';

export interface MemberMultiSelectProps {
  archiveId: string;
  selected: MemberItem[];
  onChange: (next: MemberItem[]) => void;
  single?: boolean;
  placeholder?: string;
  className?: string;
}

export const MemberMultiSelect: React.FC<MemberMultiSelectProps> = ({
  archiveId,
  selected,
  onChange,
  single = false,
  placeholder = '按发言人筛选（QQ号/群名片/曾用名/备注）',
  className = '',
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [options, setOptions] = useState<MemberItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, []);

  useEffect(() => {
    if (!open || !archiveId) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await api.listMembers(archiveId, {
          q: query.trim(),
          page_size: 20,
        });
        if (!cancelled) {
          setOptions(res.members || []);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : '加载成员失败');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, query ? 220 : 0);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [archiveId, open, query]);

  const selectedUins = new Set(selected.map((m) => m.uin));

  const toggleMember = (member: MemberItem) => {
    if (single) {
      if (selectedUins.has(member.uin)) {
        onChange([]);
      } else {
        onChange([member]);
      }
      setOpen(false);
      setQuery('');
      return;
    }

    if (selectedUins.has(member.uin)) {
      onChange(selected.filter((m) => m.uin !== member.uin));
    } else {
      onChange([...selected, member]);
    }
  };

  const removeMember = (uin: number, e: React.MouseEvent) => {
    e.stopPropagation();
    onChange(selected.filter((m) => m.uin !== uin));
  };

  const clearAll = (e: React.MouseEvent) => {
    e.stopPropagation();
    onChange([]);
    setQuery('');
  };

  const handleOpen = () => {
    setOpen(true);
    window.setTimeout(() => inputRef.current?.focus(), 10);
  };

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      <div
        role="combobox"
        aria-expanded={open}
        tabIndex={0}
        onClick={handleOpen}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            handleOpen();
          }
        }}
        className="min-h-[38px] flex flex-wrap items-center gap-1.5 px-2.5 py-1.5 rounded-xl border transition-colors cursor-pointer bg-[var(--qa-surface-2)] border-[var(--qa-border)] hover:border-[var(--qa-accent)]/60 focus-within:border-[var(--qa-accent)] focus-within:ring-2 focus-within:ring-[var(--qa-accent-soft)]"
      >
        <Users className="w-4 h-4 shrink-0 text-[var(--qa-text-muted)]" />

        {selected.map((member) => (
          <span
            key={member.uin}
            className="inline-flex items-center gap-1.5 max-w-[180px] pl-1 pr-1.5 py-0.5 rounded-full text-xs font-medium bg-[var(--qa-accent-soft)] text-[var(--qa-accent)] border border-[var(--qa-accent)]/20"
          >
            <Avatar
              src={member.avatar_url}
              name={member.display_name}
              size={18}
              className="shrink-0"
            />
            <span className="truncate">{member.display_name}</span>
            <button
              type="button"
              onClick={(e) => removeMember(member.uin, e)}
              className="p-0.5 rounded-full hover:bg-[var(--qa-accent)]/20 transition-colors shrink-0"
              aria-label={`移除 ${member.display_name}`}
            >
              <X className="w-3 h-3" />
            </button>
          </span>
        ))}

        {selected.length === 0 && (
          <span className="text-xs text-[var(--qa-text-muted)] truncate flex-1 select-none">
            {placeholder}
          </span>
        )}

        <div className="ml-auto flex items-center gap-1 pl-1 shrink-0">
          {selected.length > 0 && (
            <button
              type="button"
              onClick={clearAll}
              className="p-1 rounded-md text-[var(--qa-text-muted)] hover:text-[var(--qa-text)] hover:bg-[var(--qa-border)]/50 transition-colors"
              title="清空已选成员"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <ChevronDown
            className={`w-4 h-4 text-[var(--qa-text-muted)] transition-transform ${
              open ? 'rotate-180' : ''
            }`}
          />
        </div>
      </div>

      {open && (
        <div className="absolute left-0 right-0 z-30 mt-1.5 rounded-xl border shadow-lg overflow-hidden bg-[var(--qa-surface)] border-[var(--qa-border)] min-w-[280px]">
          <div className="p-2 border-b border-[var(--qa-border)] bg-[var(--qa-surface-2)]">
            <div className="relative flex items-center">
              <Search className="w-3.5 h-3.5 absolute left-2.5 text-[var(--qa-text-muted)] pointer-events-none" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="输入 QQ号、群名片、历史曾用名或备注..."
                className="w-full pl-8 pr-7 py-1.5 text-xs rounded-lg border outline-none bg-[var(--qa-surface)] border-[var(--qa-border)] text-[var(--qa-text)] placeholder:text-[var(--qa-text-muted)] focus:border-[var(--qa-accent)]"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  className="absolute right-2 text-[var(--qa-text-muted)] hover:text-[var(--qa-text)]"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          <div className="max-h-64 overflow-y-auto py-1">
            {loading && options.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-6 text-xs text-[var(--qa-text-muted)]">
                <Loader2 className="w-4 h-4 animate-spin text-[var(--qa-accent)]" />
                <span>正在查找群成员...</span>
              </div>
            ) : error ? (
              <div className="px-3 py-4 text-center text-xs text-red-500">{error}</div>
            ) : options.length === 0 ? (
              <div className="px-3 py-6 text-center text-xs text-[var(--qa-text-muted)]">
                未找到匹配的群成员
              </div>
            ) : (
              options.map((member) => {
                const isSelected = selectedUins.has(member.uin);
                const subLabel = [
                  String(member.uin),
                  member.latest_nick && member.latest_nick !== member.display_name
                    ? member.latest_nick
                    : '',
                ]
                  .filter(Boolean)
                  .join(' · ');

                return (
                  <button
                    key={member.uin}
                    type="button"
                    onClick={() => toggleMember(member)}
                    className={`w-full flex items-center gap-2.5 px-3 py-2 text-left transition-colors ${
                      isSelected
                        ? 'bg-[var(--qa-accent-soft)]'
                        : 'hover:bg-[var(--qa-surface-2)]'
                    }`}
                  >
                    <Avatar
                      src={member.avatar_url}
                      name={member.display_name}
                      size={28}
                      className="shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-medium text-[var(--qa-text)] truncate">
                          {member.display_name}
                        </span>
                        {member.custom_alias && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] bg-[var(--qa-accent-soft)] text-[var(--qa-accent)] shrink-0">
                            备注
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[var(--qa-text-muted)] truncate">
                        {subLabel}
                      </div>
                    </div>
                    <span className="text-[11px] text-[var(--qa-text-muted)] shrink-0 tabular-nums">
                      {formatCount(member.msg_count)} 条
                    </span>
                    <span
                      className={`w-4 h-4 rounded flex items-center justify-center shrink-0 border ${
                        isSelected
                          ? 'bg-[var(--qa-accent)] border-[var(--qa-accent)] text-white'
                          : 'border-[var(--qa-border)]'
                      }`}
                    >
                      {isSelected && <Check className="w-3 h-3" />}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};
