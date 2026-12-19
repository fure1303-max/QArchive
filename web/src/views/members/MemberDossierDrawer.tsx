import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Calendar,
  Camera,
  Check,
  Clock,
  Copy,
  Flame,
  History,
  Image as ImageIcon,
  Loader2,
  MessageSquare,
  Moon,
  Plus,
  Save,
  Search,
  Sparkles,
  Tag,
  Trash2,
  Trophy,
  Users,
  X,
} from 'lucide-react';
import { api, avatarUrl } from '../../api/client';
import { Avatar } from '../../components/common/Avatar';
import { InfoTip } from '../../components/common/InfoTip';
import type { LightboxMedia, MemberProfile } from '../../types/api';
import { formatCount, formatDateDay } from '../../utils/format';

export interface MemberDossierDrawerProps {
  archiveId: string;
  uin: number | null;
  onClose: () => void;
  onSelectMember: (uin: number) => void;
  onSearchByMember: (uin: number) => void;
  onOpenMemberGallery: (uin: number) => void;
  onSearchPair: (uinA: number, uinB: number) => void;
  onJumpToDate: (dateDay: string) => void;
  onOpenLightbox: (media: LightboxMedia) => void;
  onAvatarsUpdated: () => void;
}

function getAvatarStatusMeta(profile: MemberProfile): {
  label: string;
  sublabel: string;
  badgeStyle: React.CSSProperties;
} {
  if (profile.avatar_active_layer === 'custom') {
    const srcLabel =
      profile.custom_avatar_source === 'upload'
        ? '来自手动上传'
        : profile.custom_avatar_source === 'batch'
          ? '来自本地批量导入'
          : '自定义头像';
    return {
      label: '自定义',
      sublabel: srcLabel,
      badgeStyle: {
        backgroundColor: 'var(--qa-accent-soft)',
        color: 'var(--qa-accent)',
      },
    };
  }
  if (profile.avatar_active_layer === 'cached') {
    return {
      label: '已缓存',
      sublabel: '已保存本地 QQ 头像',
      badgeStyle: {
        backgroundColor: 'rgba(16, 185, 129, 0.15)',
        color: '#10b981',
      },
    };
  }
  return {
    label: '默认',
    sublabel: '尚未设置头像，可上传或一键获取',
    badgeStyle: {
      backgroundColor: 'var(--qa-surface-2)',
      color: 'var(--qa-text-secondary)',
    },
  };
}

export const MemberDossierDrawer: React.FC<MemberDossierDrawerProps> = ({
  archiveId,
  uin,
  onClose,
  onSelectMember,
  onSearchByMember,
  onOpenMemberGallery,
  onSearchPair,
  onJumpToDate,
  onOpenLightbox,
  onAvatarsUpdated,
}) => {
  const [profile, setProfile] = useState<MemberProfile | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [localAvatarVer, setLocalAvatarVer] = useState(0);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarMsg, setAvatarMsg] = useState<string | null>(null);
  const [avatarErr, setAvatarErr] = useState<string | null>(null);
  const [confirmClearCustom, setConfirmClearCustom] = useState(false);

  const [aliasInput, setAliasInput] = useState('');
  const [tagsList, setTagsList] = useState<string[]>([]);
  const [tagDraft, setTagDraft] = useState('');
  const [savingMeta, setSavingMeta] = useState(false);
  const [metaSavedTip, setMetaSavedTip] = useState(false);
  const [metaErr, setMetaErr] = useState<string | null>(null);

  const [hoveredHour, setHoveredHour] = useState<number | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const syncFormFromProfile = useCallback((p: MemberProfile) => {
    setAliasInput(p.custom_alias || '');
    setTagsList(Array.isArray(p.custom_tags) ? p.custom_tags : []);
    setTagDraft('');
    setMetaSavedTip(false);
    setMetaErr(null);
  }, []);

  const loadProfile = useCallback(
    async (targetUin: number, signal?: { cancelled: boolean }) => {
      setLoading(true);
      setError(null);
      try {
        const data = await api.getMemberProfile(archiveId, targetUin);
        if (signal?.cancelled) return;
        setProfile(data);
        syncFormFromProfile(data);
      } catch (err) {
        if (signal?.cancelled) return;
        setProfile(null);
        setError(err instanceof Error ? err.message : '加载群友档案失败');
      } finally {
        if (!signal?.cancelled) {
          setLoading(false);
        }
      }
    },
    [archiveId, syncFormFromProfile]
  );

  useEffect(() => {
    if (uin === null) {
      setProfile(null);
      setError(null);
      return;
    }
    const signal = { cancelled: false };
    setAvatarMsg(null);
    setAvatarErr(null);
    setConfirmClearCustom(false);
    setHoveredHour(null);
    scrollContainerRef.current?.scrollTo({ top: 0 });
    void loadProfile(uin, signal);
    return () => {
      signal.cancelled = true;
    };
  }, [archiveId, uin, loadProfile]);

  useEffect(() => {
    if (uin === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [uin, onClose]);

  const handleCopy = (key: string, text: string) => {
    if (!text) return;
    void navigator.clipboard?.writeText(text).then(() => {
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((curr) => (curr === key ? null : curr));
      }, 1500);
    });
  };

  // ── Avatar Handlers ─────────────────────────────────────────────────────
  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || uin === null) return;

    setAvatarBusy(true);
    setAvatarErr(null);
    setAvatarMsg(null);
    setConfirmClearCustom(false);
    try {
      await api.uploadAvatar(archiveId, uin, file);
      const updated = await api.getMemberProfile(archiveId, uin);
      setProfile(updated);
      setLocalAvatarVer((v) => v + 1);
      setAvatarMsg('已更新自定义头像');
      onAvatarsUpdated();
    } catch (err) {
      setAvatarErr(err instanceof Error ? err.message : '头像上传失败');
    } finally {
      setAvatarBusy(false);
    }
  };

  const handleToggleOverride = async () => {
    if (!profile || uin === null || avatarBusy) return;
    const nextEnabled = !profile.avatar_override_enabled;
    setAvatarBusy(true);
    setAvatarErr(null);
    setAvatarMsg(null);
    try {
      const updated = await api.toggleAvatarOverride(archiveId, uin, nextEnabled);
      setProfile(updated);
      setLocalAvatarVer((v) => v + 1);
      setAvatarMsg(nextEnabled ? '已开启优先显示自定义头像' : '已改用自动获取的头像');
      onAvatarsUpdated();
    } catch (err) {
      setAvatarErr(err instanceof Error ? err.message : '切换头像显示失败');
    } finally {
      setAvatarBusy(false);
    }
  };

  const handleDeleteCustom = async () => {
    if (!profile || uin === null || avatarBusy) return;
    setAvatarBusy(true);
    setAvatarErr(null);
    setAvatarMsg(null);
    setConfirmClearCustom(false);
    try {
      const updated = await api.deleteCustomAvatar(archiveId, uin);
      setProfile(updated);
      setLocalAvatarVer((v) => v + 1);
      setAvatarMsg('已清除自定义头像');
      onAvatarsUpdated();
    } catch (err) {
      setAvatarErr(err instanceof Error ? err.message : '清除自定义头像失败');
    } finally {
      setAvatarBusy(false);
    }
  };

  // ── Custom Alias & Tags Editor ──────────────────────────────────────────
  const commitTagDraft = (raw: string) => {
    const parts = raw
      .split(/[,，\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) {
      setTagDraft('');
      return;
    }
    setTagsList((prev) => {
      const next = [...prev];
      for (const p of parts) {
        if (!next.includes(p)) {
          next.push(p);
        }
      }
      return next;
    });
    setTagDraft('');
    setMetaSavedTip(false);
  };

  const handleTagInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',' || e.key === '，') {
      e.preventDefault();
      commitTagDraft(tagDraft);
    } else if (e.key === 'Backspace' && !tagDraft && tagsList.length > 0) {
      setTagsList((prev) => prev.slice(0, -1));
      setMetaSavedTip(false);
    }
  };

  const removeTag = (tag: string) => {
    setTagsList((prev) => prev.filter((t) => t !== tag));
    setMetaSavedTip(false);
  };

  const isMetaDirty = useMemo(() => {
    if (!profile) return false;
    const origAlias = profile.custom_alias || '';
    const origTags = profile.custom_tags || [];
    if (aliasInput.trim() !== origAlias.trim()) return true;
    if (tagDraft.trim().length > 0) return true;
    if (tagsList.length !== origTags.length) return true;
    return tagsList.some((t, i) => t !== origTags[i]);
  }, [profile, aliasInput, tagsList, tagDraft]);

  const handleSaveMeta = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile || uin === null || savingMeta) return;

    const finalTags = [...tagsList];
    if (tagDraft.trim()) {
      for (const part of tagDraft.split(/[,，\n]+/)) {
        const clean = part.trim();
        if (clean && !finalTags.includes(clean)) {
          finalTags.push(clean);
        }
      }
    }

    setSavingMeta(true);
    setMetaErr(null);
    setMetaSavedTip(false);
    try {
      const updated = await api.updateMemberMeta(archiveId, uin, {
        custom_alias: aliasInput.trim(),
        custom_tags: finalTags,
      });
      setProfile(updated);
      syncFormFromProfile(updated);
      setMetaSavedTip(true);
      onAvatarsUpdated();
      window.setTimeout(() => setMetaSavedTip(false), 2500);
    } catch (err) {
      setMetaErr(err instanceof Error ? err.message : '保存备注与标签失败');
    } finally {
      setSavingMeta(false);
    }
  };

  // ── 24h Activity Metrics ────────────────────────────────────────────────
  const hourlyStats = useMemo(() => {
    const arr =
      profile && Array.isArray(profile.hourly_activity) && profile.hourly_activity.length === 24
        ? profile.hourly_activity
        : new Array<number>(24).fill(0);
    const maxVal = Math.max(...arr, 1);
    const total = arr.reduce((acc, v) => acc + v, 0);
    let peakHour = 0;
    let peakVal = -1;
    arr.forEach((v, idx) => {
      if (v > peakVal) {
        peakVal = v;
        peakHour = idx;
      }
    });
    return { arr, maxVal, total, peakHour, peakVal };
  }, [profile]);

  if (uin === null) return null;

  const avatarMeta = profile ? getAvatarStatusMeta(profile) : null;
  const resolvedAvatarSrc = profile
    ? `${profile.avatar_url}${profile.avatar_url.includes('?') ? '&' : '?'}lv=${localAvatarVer}`
    : avatarUrl(archiveId, uin, localAvatarVer);

  const recentMedia = profile?.recent_media ?? [];

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-black/40"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
      role="dialog"
      aria-modal="true"
      aria-label="群友档案"
    >
      <div
        className="w-full max-w-[476px] h-full flex flex-col border-l shadow-2xl"
        style={{
          backgroundColor: 'var(--qa-surface)',
          borderColor: 'var(--qa-border)',
          color: 'var(--qa-text)',
        }}
      >
        {/* Sticky Drawer Header */}
        <div
          className="px-5 py-3.5 border-b flex items-center justify-between shrink-0"
          style={{ borderColor: 'var(--qa-border)' }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-base font-semibold truncate">群友档案</span>
            {profile && (
              <span
                className="px-2 py-0.5 rounded-full text-xs font-medium shrink-0 inline-flex items-center gap-1"
                style={{
                  backgroundColor: 'var(--qa-accent-soft)',
                  color: 'var(--qa-accent)',
                }}
              >
                <Trophy className="w-3 h-3" />
                第 #{profile.rank} 名
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg transition-opacity hover:opacity-80"
            style={{ color: 'var(--qa-text-secondary)' }}
            aria-label="关闭档案抽屉"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div ref={scrollContainerRef} className="flex-1 overflow-y-auto px-5 py-5 space-y-5">
          {loading && !profile ? (
            <div className="py-16 flex flex-col items-center justify-center gap-3">
              <Loader2
                className="w-7 h-7 animate-spin"
                style={{ color: 'var(--qa-accent)' }}
              />
              <span className="text-sm" style={{ color: 'var(--qa-text-secondary)' }}>
                正在加载群友档案...
              </span>
            </div>
          ) : error ? (
            <div className="rounded-xl p-4 border border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400 space-y-3">
              <div className="flex items-start gap-2.5 text-sm">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
              <button
                type="button"
                onClick={() => void loadProfile(uin)}
                className="px-3 py-1.5 rounded-lg text-xs font-medium border border-red-500/30 hover:bg-red-500/10"
              >
                重试
              </button>
            </div>
          ) : profile ? (
            <>
              {/* Identity + Avatar Controls */}
              <section
                className="rounded-2xl p-4 border space-y-4"
                style={{
                  backgroundColor: 'var(--qa-surface-2)',
                  borderColor: 'var(--qa-border)',
                }}
              >
                <div className="flex items-start gap-4">
                  {/* Large 76px Avatar with hover camera overlay */}
                  <div className="relative shrink-0 group">
                    <button
                      type="button"
                      disabled={avatarBusy}
                      onClick={() => fileInputRef.current?.click()}
                      className="relative rounded-full block focus:outline-none focus:ring-2"
                      title="点击上传自定义头像"
                    >
                      <Avatar
                        src={resolvedAvatarSrc}
                        name={profile.display_name}
                        size={76}
                        className="ring-2 ring-black/5 dark:ring-white/10"
                      />
                      <div className="absolute inset-0 rounded-full bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity flex flex-col items-center justify-center text-white text-[11px] font-medium gap-0.5">
                        {avatarBusy ? (
                          <Loader2 className="w-5 h-5 animate-spin" />
                        ) : (
                          <>
                            <Camera className="w-4 h-4" />
                            <span>更换头像</span>
                          </>
                        )}
                      </div>
                    </button>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={handleFileSelected}
                    />
                  </div>

                  {/* Identity Info */}
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="text-lg font-bold leading-snug truncate">
                        {profile.display_name}
                      </h3>
                      {profile.role === 3 && (
                        <span
                          className="px-1.5 py-0.5 rounded text-[11px] font-medium"
                          style={{
                            backgroundColor: 'var(--qa-accent-soft)',
                            color: 'var(--qa-accent)',
                          }}
                        >
                          管理
                        </span>
                      )}
                      {profile.level > 0 && (
                        <span
                          className="px-1.5 py-0.5 rounded text-[11px] font-medium border"
                          style={{
                            borderColor: 'var(--qa-border)',
                            color: 'var(--qa-text-secondary)',
                          }}
                        >
                          Lv.{profile.level}
                        </span>
                      )}
                    </div>

                    {(profile.latest_card || profile.latest_nick) && (
                      <div
                        className="text-xs truncate"
                        style={{ color: 'var(--qa-text-secondary)' }}
                      >
                        {profile.latest_card && <span>群名片：{profile.latest_card}</span>}
                        {profile.latest_card &&
                          profile.latest_nick &&
                          profile.latest_card !== profile.latest_nick && <span> · </span>}
                        {profile.latest_nick &&
                          profile.latest_nick !== profile.latest_card && (
                            <span>昵称：{profile.latest_nick}</span>
                          )}
                      </div>
                    )}

                    {/* QQ & UID copy chips */}
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <button
                        type="button"
                        onClick={() => handleCopy('uin', String(profile.uin))}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono border transition-opacity hover:opacity-80"
                        style={{
                          backgroundColor: 'var(--qa-surface)',
                          borderColor: 'var(--qa-border)',
                          color: 'var(--qa-text-secondary)',
                        }}
                        title="点击复制 QQ 号"
                      >
                        <span>QQ {profile.uin}</span>
                        {copiedKey === 'uin' ? (
                          <Check className="w-3 h-3 text-emerald-500" />
                        ) : (
                          <Copy className="w-3 h-3 opacity-60" />
                        )}
                      </button>

                      {profile.uid && (
                        <button
                          type="button"
                          onClick={() => handleCopy('uid', profile.uid)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono border transition-opacity hover:opacity-80 max-w-[190px]"
                          style={{
                            backgroundColor: 'var(--qa-surface)',
                            borderColor: 'var(--qa-border)',
                            color: 'var(--qa-text-muted)',
                          }}
                          title={`点击复制 UID：${profile.uid}`}
                        >
                          <span className="truncate">UID {profile.uid}</span>
                          {copiedKey === 'uid' ? (
                            <Check className="w-3 h-3 text-emerald-500 shrink-0" />
                          ) : (
                            <Copy className="w-3 h-3 opacity-60 shrink-0" />
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Clean Avatar Controls */}
                <div
                  className="rounded-xl p-3 border space-y-2.5"
                  style={{
                    backgroundColor: 'var(--qa-surface)',
                    borderColor: 'var(--qa-border)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2 min-w-0">
                      {avatarMeta && (
                        <span
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium shrink-0"
                          style={avatarMeta.badgeStyle}
                        >
                          <Sparkles className="w-3 h-3" />
                          {avatarMeta.label}
                        </span>
                      )}
                      {avatarMeta && (
                        <span
                          className="text-xs truncate"
                          style={{ color: 'var(--qa-text-muted)' }}
                        >
                          {avatarMeta.sublabel}
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={avatarBusy}
                      onClick={() => fileInputRef.current?.click()}
                      className="text-xs font-medium px-2.5 py-1 rounded-lg border transition-opacity hover:opacity-80 disabled:opacity-50 inline-flex items-center gap-1 shrink-0"
                      style={{
                        borderColor: 'var(--qa-border)',
                        color: 'var(--qa-accent)',
                      }}
                    >
                      <Camera className="w-3.5 h-3.5" />
                      {profile.has_custom_avatar ? '更换图片' : '上传头像'}
                    </button>
                  </div>

                  {/* Override Toggle + Clear Custom */}
                  {profile.has_custom_avatar && (
                    <div
                      className="pt-2.5 border-t space-y-2.5"
                      style={{ borderColor: 'var(--qa-border)' }}
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="text-xs font-medium">优先显示自定义头像</span>
                          <InfoTip text="关闭后将改用自动获取的 QQ 头像，不会删除你手动上传的图片。" />
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={profile.avatar_override_enabled}
                          disabled={avatarBusy}
                          onClick={handleToggleOverride}
                          className="relative inline-flex h-5 w-9 shrink-0 items-center cursor-pointer rounded-full transition-colors disabled:opacity-50"
                          style={{
                            backgroundColor: profile.avatar_override_enabled
                              ? 'var(--qa-accent)'
                              : 'var(--qa-border)',
                          }}
                        >
                          <span
                            className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform ${
                              profile.avatar_override_enabled
                                ? 'translate-x-[18px]'
                                : 'translate-x-[2px]'
                            }`}
                          />
                        </button>
                      </div>

                      {!confirmClearCustom ? (
                        <button
                          type="button"
                          disabled={avatarBusy}
                          onClick={() => setConfirmClearCustom(true)}
                          className="inline-flex items-center gap-1.5 text-xs text-red-500 hover:underline disabled:opacity-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          清除自定义头像
                        </button>
                      ) : (
                        <div className="rounded-lg p-2.5 border border-red-500/30 bg-red-500/10 space-y-2">
                          <div className="text-xs text-red-600 dark:text-red-400">
                            确认清除手动上传的头像？清除后将自动使用已缓存或默认头像。
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={avatarBusy}
                              onClick={handleDeleteCustom}
                              className="px-2.5 py-1 rounded-md text-xs font-medium bg-red-500 text-white hover:bg-red-600 disabled:opacity-50"
                            >
                              确认清除
                            </button>
                            <button
                              type="button"
                              disabled={avatarBusy}
                              onClick={() => setConfirmClearCustom(false)}
                              className="px-2.5 py-1 rounded-md text-xs border"
                              style={{
                                borderColor: 'var(--qa-border)',
                                color: 'var(--qa-text-secondary)',
                              }}
                            >
                              取消
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {avatarMsg && (
                    <div className="text-xs text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                      <Check className="w-3.5 h-3.5 shrink-0" />
                      <span>{avatarMsg}</span>
                    </div>
                  )}
                  {avatarErr && (
                    <div className="text-xs text-red-500 flex items-center gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>{avatarErr}</span>
                    </div>
                  )}
                </div>

                {/* Primary CTA: View All Messages */}
                <button
                  type="button"
                  onClick={() => {
                    onSearchByMember(profile.uin);
                    onClose();
                  }}
                  className="w-full py-2.5 px-4 rounded-xl text-sm font-medium text-white transition-opacity hover:opacity-90 flex items-center justify-center gap-2"
                  style={{ backgroundColor: 'var(--qa-accent)' }}
                >
                  <Search className="w-4 h-4" />
                  查看 TA 的全部发言
                </button>
              </section>

              {/* Enriched Key Stats Grid */}
              <section className="space-y-2.5">
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      onSearchByMember(profile.uin);
                      onClose();
                    }}
                    className="rounded-xl p-3 border text-left transition-colors hover:border-[#0099FF]/50 group"
                    style={{
                      backgroundColor: 'var(--qa-surface-2)',
                      borderColor: 'var(--qa-border)',
                    }}
                  >
                    <div
                      className="text-xs flex items-center justify-between gap-1"
                      style={{ color: 'var(--qa-text-secondary)' }}
                    >
                      <span className="flex items-center gap-1.5">
                        <MessageSquare
                          className="w-3.5 h-3.5"
                          style={{ color: 'var(--qa-accent)' }}
                        />
                        发言总数
                      </span>
                      <ArrowRight className="w-3 h-3 opacity-0 group-hover:opacity-70 transition-opacity" />
                    </div>
                    <div className="text-lg font-bold mt-1">{formatCount(profile.msg_count)}</div>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      onOpenMemberGallery(profile.uin);
                      onClose();
                    }}
                    className="rounded-xl p-3 border text-left transition-colors hover:border-[#0099FF]/50 group"
                    style={{
                      backgroundColor: 'var(--qa-surface-2)',
                      borderColor: 'var(--qa-border)',
                    }}
                  >
                    <div
                      className="text-xs flex items-center justify-between gap-1"
                      style={{ color: 'var(--qa-text-secondary)' }}
                    >
                      <span className="flex items-center gap-1.5">
                        <ImageIcon className="w-3.5 h-3.5 text-emerald-500" />
                        媒体总数
                      </span>
                      <ArrowRight className="w-3 h-3 opacity-0 group-hover:opacity-70 transition-opacity" />
                    </div>
                    <div className="text-lg font-bold mt-1">{formatCount(profile.media_count)}</div>
                  </button>

                  <div
                    className="rounded-xl p-3 border"
                    style={{
                      backgroundColor: 'var(--qa-surface-2)',
                      borderColor: 'var(--qa-border)',
                    }}
                  >
                    <div
                      className="text-xs flex items-center gap-1.5"
                      style={{ color: 'var(--qa-text-secondary)' }}
                    >
                      <Calendar className="w-3.5 h-3.5 text-amber-500" />
                      活跃天数
                    </div>
                    <div className="text-lg font-bold mt-1">
                      {formatCount(profile.active_days ?? 0)}
                      <span
                        className="text-xs font-normal ml-1"
                        style={{ color: 'var(--qa-text-muted)' }}
                      >
                        天
                      </span>
                    </div>
                  </div>

                  <div
                    className="rounded-xl p-3 border"
                    style={{
                      backgroundColor: 'var(--qa-surface-2)',
                      borderColor: 'var(--qa-border)',
                    }}
                  >
                    <div
                      className="text-xs flex items-center gap-1"
                      style={{ color: 'var(--qa-text-secondary)' }}
                    >
                      <Moon className="w-3.5 h-3.5 text-violet-500 shrink-0" />
                      <span>夜猫子指数</span>
                      <InfoTip text="统计凌晨 00:00–05:00 时段发言占该成员总发言的比例。" />
                    </div>
                    <div className="flex items-baseline gap-1.5 mt-1">
                      <span className="text-lg font-bold">
                        {typeof profile.night_ratio === 'number'
                          ? `${profile.night_ratio}%`
                          : '0%'}
                      </span>
                      {typeof profile.night_msg_count === 'number' &&
                        profile.night_msg_count > 0 && (
                          <span
                            className="text-[11px] truncate"
                            style={{ color: 'var(--qa-text-muted)' }}
                          >
                            ({formatCount(profile.night_msg_count)} 条)
                          </span>
                        )}
                    </div>
                  </div>
                </div>

                {/* Date Span + Clickable Peak Day */}
                <div
                  className="rounded-xl p-3 border space-y-2 text-xs"
                  style={{
                    backgroundColor: 'var(--qa-surface-2)',
                    borderColor: 'var(--qa-border)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className="flex items-center gap-1.5 shrink-0"
                      style={{ color: 'var(--qa-text-secondary)' }}
                    >
                      <Calendar className="w-3.5 h-3.5" />
                      活跃时间跨度
                    </span>
                    <span className="font-mono font-medium">
                      {profile.first_seen_ts ? formatDateDay(profile.first_seen_ts) : '--'}
                      {' ~ '}
                      {profile.last_seen_ts ? formatDateDay(profile.last_seen_ts) : '--'}
                    </span>
                  </div>

                  {profile.peak_day && (
                    <div
                      className="pt-2 border-t flex items-center justify-between gap-2"
                      style={{ borderColor: 'var(--qa-border)' }}
                    >
                      <span
                        className="flex items-center gap-1.5 shrink-0"
                        style={{ color: 'var(--qa-text-secondary)' }}
                      >
                        <Flame className="w-3.5 h-3.5 text-orange-500" />
                        最高峰日
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          if (profile.peak_day) {
                            onJumpToDate(profile.peak_day.date_day);
                            onClose();
                          }
                        }}
                        className="inline-flex items-center gap-1.5 font-mono font-medium hover:underline"
                        style={{ color: 'var(--qa-accent)' }}
                        title="点击穿越到当天聊天记录"
                      >
                        <span>
                          {profile.peak_day.date_day} · {formatCount(profile.peak_day.msg_count)} 条
                        </span>
                        <ArrowRight className="w-3 h-3" />
                      </button>
                    </div>
                  )}
                </div>
              </section>

              {/* Recent Media 3x3 Wall */}
              {(recentMedia.length > 0 || profile.media_count > 0) && (
                <section
                  className="rounded-2xl p-4 border space-y-3"
                  style={{
                    backgroundColor: 'var(--qa-surface-2)',
                    borderColor: 'var(--qa-border)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-sm font-semibold flex items-center gap-1.5">
                      <ImageIcon className="w-4 h-4 text-emerald-500" />
                      TA 发的图片与表情
                    </h4>
                    <button
                      type="button"
                      onClick={() => {
                        onOpenMemberGallery(profile.uin);
                        onClose();
                      }}
                      className="text-xs font-medium inline-flex items-center gap-1 hover:underline"
                      style={{ color: 'var(--qa-accent)' }}
                    >
                      查看全部媒体 →
                    </button>
                  </div>

                  {recentMedia.length > 0 ? (
                    <div className="grid grid-cols-3 gap-2">
                      {recentMedia.slice(0, 9).map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() =>
                            onOpenLightbox({
                              url: item.url,
                              thumbUrl: item.thumb_url,
                              mediaType:
                                item.media_type === 'emoji'
                                  ? 'emoji'
                                  : item.media_type === 'video'
                                    ? 'video'
                                    : 'image',
                              fileName: item.file_name,
                              senderName: item.sender_name || profile.display_name,
                              timestamp: item.timestamp,
                              msgId: item.msg_id,
                            })
                          }
                          className="relative aspect-square rounded-xl overflow-hidden border group transition-transform hover:scale-[1.02]"
                          style={{
                            backgroundColor: 'var(--qa-surface)',
                            borderColor: 'var(--qa-border)',
                          }}
                          title={`${item.date_day} · 点击查看大图`}
                        >
                          <img
                            src={item.thumb_url || item.url}
                            alt={item.file_name || '群聊图片'}
                            loading="lazy"
                            className="w-full h-full object-cover"
                          />
                          {item.media_type === 'emoji' && (
                            <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded text-[10px] bg-black/60 text-white">
                              表情
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="text-xs py-1" style={{ color: 'var(--qa-text-muted)' }}>
                      暂无图片预览，可点击上方查看全部媒体
                    </div>
                  )}
                </section>
              )}

              {/* Inline Custom Alias & Tags Editor */}
              <section
                className="rounded-2xl p-4 border space-y-3"
                style={{
                  backgroundColor: 'var(--qa-surface-2)',
                  borderColor: 'var(--qa-border)',
                }}
              >
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-semibold flex items-center gap-1.5">
                    <Tag className="w-4 h-4" style={{ color: 'var(--qa-accent)' }} />
                    自定义备注与标签
                  </h4>
                  {metaSavedTip && (
                    <span className="text-xs text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                      <Check className="w-3.5 h-3.5" />
                      已保存
                    </span>
                  )}
                </div>

                <form onSubmit={handleSaveMeta} className="space-y-3">
                  <div>
                    <label
                      className="block text-xs mb-1"
                      style={{ color: 'var(--qa-text-secondary)' }}
                    >
                      自定义备注名（留空则显示群名片/昵称）
                    </label>
                    <input
                      type="text"
                      value={aliasInput}
                      onChange={(e) => {
                        setAliasInput(e.target.value);
                        setMetaSavedTip(false);
                      }}
                      placeholder="输入专属备注名..."
                      className="w-full px-3 py-2 text-sm rounded-xl border outline-none"
                      style={{
                        backgroundColor: 'var(--qa-surface)',
                        borderColor: 'var(--qa-border)',
                        color: 'var(--qa-text)',
                      }}
                    />
                  </div>

                  <div>
                    <label
                      className="block text-xs mb-1"
                      style={{ color: 'var(--qa-text-secondary)' }}
                    >
                      自定义标签（输入后按 Enter 或逗号添加）
                    </label>
                    <div
                      className="min-h-[40px] p-2 rounded-xl border flex flex-wrap items-center gap-1.5"
                      style={{
                        backgroundColor: 'var(--qa-surface)',
                        borderColor: 'var(--qa-border)',
                      }}
                    >
                      {tagsList.map((tag) => (
                        <span
                          key={tag}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium"
                          style={{
                            backgroundColor: 'var(--qa-accent-soft)',
                            color: 'var(--qa-accent)',
                          }}
                        >
                          {tag}
                          <button
                            type="button"
                            onClick={() => removeTag(tag)}
                            className="hover:opacity-70"
                            aria-label={`移除标签 ${tag}`}
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      ))}
                      <input
                        type="text"
                        value={tagDraft}
                        onChange={(e) => setTagDraft(e.target.value)}
                        onKeyDown={handleTagInputKeyDown}
                        onBlur={() => {
                          if (tagDraft.trim()) commitTagDraft(tagDraft);
                        }}
                        placeholder={
                          tagsList.length === 0 ? '例如：表情包大王, 深夜党' : '添加标签...'
                        }
                        className="flex-1 min-w-[100px] text-xs bg-transparent outline-none py-0.5"
                        style={{ color: 'var(--qa-text)' }}
                      />
                      {tagDraft.trim() && (
                        <button
                          type="button"
                          onClick={() => commitTagDraft(tagDraft)}
                          className="p-0.5 rounded hover:opacity-80"
                          style={{ color: 'var(--qa-accent)' }}
                          title="添加标签"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  {metaErr && (
                    <div className="text-xs text-red-500 flex items-center gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>{metaErr}</span>
                    </div>
                  )}

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={savingMeta || !isMetaDirty}
                      className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-40 inline-flex items-center gap-1.5"
                      style={{ backgroundColor: 'var(--qa-accent)' }}
                    >
                      {savingMeta ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Save className="w-3.5 h-3.5" />
                      )}
                      保存备注与标签
                    </button>
                  </div>
                </form>
              </section>

              {/* 24-Hour Activity Rhythm */}
              <section
                className="rounded-2xl p-4 border space-y-3"
                style={{
                  backgroundColor: 'var(--qa-surface-2)',
                  borderColor: 'var(--qa-border)',
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-sm font-semibold flex items-center gap-1.5">
                    <Clock className="w-4 h-4" style={{ color: 'var(--qa-accent)' }} />
                    <span>24小时活跃作息</span>
                    <InfoTip text="按北京时间统计该成员在一天内各小时段的累计发言分布。" />
                  </h4>
                  <span className="text-xs" style={{ color: 'var(--qa-text-secondary)' }}>
                    {hourlyStats.total > 0
                      ? `最活跃：${String(hourlyStats.peakHour).padStart(2, '0')}:00`
                      : '暂无发言记录'}
                  </span>
                </div>

                {/* Tooltip readout bar */}
                <div
                  className="text-xs h-5 flex items-center justify-between px-2 rounded-md"
                  style={{
                    backgroundColor: 'var(--qa-surface)',
                    color: 'var(--qa-text-secondary)',
                  }}
                >
                  {hoveredHour !== null ? (
                    <>
                      <span className="font-mono font-medium" style={{ color: 'var(--qa-text)' }}>
                        {String(hoveredHour).padStart(2, '0')}:00 -{' '}
                        {String(hoveredHour).padStart(2, '0')}:59
                      </span>
                      <span>
                        <strong style={{ color: 'var(--qa-accent)' }}>
                          {formatCount(hourlyStats.arr[hoveredHour])}
                        </strong>{' '}
                        条发言（
                        {hourlyStats.total > 0
                          ? ((hourlyStats.arr[hoveredHour] / hourlyStats.total) * 100).toFixed(1)
                          : '0.0'}
                        %）
                      </span>
                    </>
                  ) : (
                    <span style={{ color: 'var(--qa-text-muted)' }}>
                      将鼠标移至柱状图查看各时段发言数（北京时间）
                    </span>
                  )}
                </div>

                <svg
                  viewBox="0 0 384 110"
                  className="w-full h-28 select-none"
                  onMouseLeave={() => setHoveredHour(null)}
                  role="img"
                  aria-label="24小时发言活跃分布柱状图"
                >
                  <line
                    x1="4"
                    y1="88"
                    x2="380"
                    y2="88"
                    stroke="var(--qa-border)"
                    strokeWidth="1"
                  />
                  {hourlyStats.arr.map((count, hour) => {
                    const barWidth = 11;
                    const gap = 5;
                    const x = 4 + hour * (barWidth + gap);
                    const maxBarHeight = 76;
                    const h =
                      count > 0 ? Math.max(3, (count / hourlyStats.maxVal) * maxBarHeight) : 2;
                    const y = 88 - h;
                    const isHovered = hoveredHour === hour;
                    const isPeak = count > 0 && hour === hourlyStats.peakHour;
                    const isNight = hour >= 0 && hour <= 4;
                    return (
                      <g
                        key={hour}
                        onMouseEnter={() => setHoveredHour(hour)}
                        className="cursor-pointer"
                      >
                        <rect x={x - 2} y="6" width={barWidth + 4} height="86" fill="transparent" />
                        <rect
                          x={x}
                          y={y}
                          width={barWidth}
                          height={h}
                          rx="3"
                          fill={
                            count === 0
                              ? 'var(--qa-border)'
                              : isNight
                                ? '#8B5CF6'
                                : 'var(--qa-accent)'
                          }
                          opacity={count === 0 ? 0.5 : isHovered ? 1 : isPeak ? 0.92 : 0.55}
                        />
                        {(hour === 0 || hour === 6 || hour === 12 || hour === 18 || hour === 23) && (
                          <text
                            x={x + barWidth / 2}
                            y="103"
                            textAnchor="middle"
                            fontSize="9.5"
                            fill="var(--qa-text-muted)"
                          >
                            {String(hour).padStart(2, '0')}h
                          </text>
                        )}
                      </g>
                    );
                  })}
                </svg>
              </section>

              {/* Historical Aliases Timeline */}
              <section
                className="rounded-2xl p-4 border space-y-3"
                style={{
                  backgroundColor: 'var(--qa-surface-2)',
                  borderColor: 'var(--qa-border)',
                }}
              >
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-semibold flex items-center gap-1.5">
                    <History className="w-4 h-4" style={{ color: 'var(--qa-accent)' }} />
                    <span>历史群名片</span>
                    <InfoTip text="根据历史发言记录自动整理该成员使用过的群名片与昵称，按使用次数排序。" />
                  </h4>
                  <span className="text-xs" style={{ color: 'var(--qa-text-muted)' }}>
                    共 {profile.aliases.length} 个
                  </span>
                </div>

                {profile.aliases.length === 0 ? (
                  <div className="text-xs py-2" style={{ color: 'var(--qa-text-muted)' }}>
                    暂无历史名片变化记录
                  </div>
                ) : (
                  <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                    {profile.aliases.map((a, idx) => (
                      <div
                        key={`${a.alias_name}-${idx}`}
                        className="flex items-start gap-2.5 text-xs"
                      >
                        <div className="flex flex-col items-center pt-1.5 shrink-0">
                          <span
                            className="w-2 h-2 rounded-full"
                            style={{ backgroundColor: 'var(--qa-accent)' }}
                          />
                          {idx < profile.aliases.length - 1 && (
                            <span
                              className="w-px h-6 mt-1"
                              style={{ backgroundColor: 'var(--qa-border)' }}
                            />
                          )}
                        </div>
                        <div
                          className="flex-1 min-w-0 rounded-lg px-3 py-2 border"
                          style={{
                            backgroundColor: 'var(--qa-surface)',
                            borderColor: 'var(--qa-border)',
                          }}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium truncate" title={a.alias_name}>
                              {a.alias_name}
                            </span>
                            <span
                              className="shrink-0 font-mono text-[11px] px-1.5 py-0.5 rounded"
                              style={{
                                backgroundColor: 'var(--qa-accent-soft)',
                                color: 'var(--qa-accent)',
                              }}
                            >
                              {formatCount(a.use_count)} 次
                            </span>
                          </div>
                          <div
                            className="text-[11px] font-mono mt-1"
                            style={{ color: 'var(--qa-text-muted)' }}
                          >
                            {a.first_ts ? formatDateDay(a.first_ts) : '--'}
                            {' ~ '}
                            {a.last_ts ? formatDateDay(a.last_ts) : '--'}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Top 10 Reply Interaction Partners */}
              <section
                className="rounded-2xl p-4 border space-y-3"
                style={{
                  backgroundColor: 'var(--qa-surface-2)',
                  borderColor: 'var(--qa-border)',
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-sm font-semibold flex items-center gap-1.5">
                    <Users className="w-4 h-4" style={{ color: 'var(--qa-accent)' }} />
                    <span>最常互动</span>
                    <InfoTip text="双向统计：包含 TA 回复对方，以及对方回复 TA 的所有引用回复总次数。" />
                  </h4>
                  <span className="text-xs" style={{ color: 'var(--qa-text-muted)' }}>
                    点击好友可切换档案
                  </span>
                </div>

                {profile.top_partners.length === 0 ? (
                  <div className="text-xs py-2" style={{ color: 'var(--qa-text-muted)' }}>
                    暂无引用回复互动记录
                  </div>
                ) : (
                  <div className="space-y-2">
                    {profile.top_partners.map((partner, idx) => {
                      const topMax = profile.top_partners[0]?.interactions || 1;
                      const pct = Math.max(8, Math.round((partner.interactions / topMax) * 100));
                      const hasBidirectional =
                        typeof partner.sent_replies === 'number' ||
                        typeof partner.received_replies === 'number';
                      return (
                        <div
                          key={partner.uin}
                          className="p-2.5 rounded-xl border flex items-center gap-2.5 transition-colors hover:border-[#0099FF]/50"
                          style={{
                            backgroundColor: 'var(--qa-surface)',
                            borderColor: 'var(--qa-border)',
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => onSelectMember(partner.uin)}
                            className="flex-1 min-w-0 flex items-center gap-2.5 text-left"
                            title={`查看 ${partner.display_name} 的档案`}
                          >
                            <span
                              className="w-5 text-center text-xs font-mono font-semibold shrink-0"
                              style={{
                                color: idx < 3 ? 'var(--qa-accent)' : 'var(--qa-text-muted)',
                              }}
                            >
                              {idx + 1}
                            </span>
                            <Avatar
                              src={partner.avatar_url || avatarUrl(archiveId, partner.uin)}
                              name={partner.display_name}
                              size={34}
                            />
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-sm font-medium truncate">
                                  {partner.display_name}
                                </span>
                                <span
                                  className="text-xs font-mono font-medium shrink-0"
                                  style={{ color: 'var(--qa-text-secondary)' }}
                                >
                                  {formatCount(partner.interactions)} 次
                                </span>
                              </div>
                              {hasBidirectional && (
                                <div
                                  className="text-[11px] mt-0.5 truncate"
                                  style={{ color: 'var(--qa-text-muted)' }}
                                >
                                  TA回复 {formatCount(partner.sent_replies ?? 0)} · 对方回复{' '}
                                  {formatCount(partner.received_replies ?? 0)}
                                </div>
                              )}
                              <div
                                className="w-full h-1 rounded-full mt-1.5 overflow-hidden"
                                style={{ backgroundColor: 'var(--qa-surface-2)' }}
                              >
                                <div
                                  className="h-full rounded-full"
                                  style={{
                                    width: `${pct}%`,
                                    backgroundColor: 'var(--qa-accent)',
                                    opacity: 0.75,
                                  }}
                                />
                              </div>
                            </div>
                          </button>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSearchPair(profile.uin, partner.uin);
                              onClose();
                            }}
                            className="px-2.5 py-1.5 rounded-lg text-xs font-medium shrink-0 transition-opacity hover:opacity-80"
                            style={{
                              backgroundColor: 'var(--qa-accent-soft)',
                              color: 'var(--qa-accent)',
                            }}
                            title={`搜索 ${profile.display_name} 与 ${partner.display_name} 的互动聊天`}
                          >
                            看互动
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
};

export default MemberDossierDrawer;
