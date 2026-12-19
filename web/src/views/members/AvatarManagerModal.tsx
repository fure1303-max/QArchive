import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CloudDownload,
  FolderOpen,
  ImagePlus,
  Info,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { api } from '../../api/client';
import { InfoTip } from '../../components/common/InfoTip';
import type {
  AvatarCacheStatus,
  BatchAvatarExecuteResponse,
  BatchAvatarPreviewResponse,
} from '../../types/api';

export interface AvatarManagerModalProps {
  archiveId: string;
  open: boolean;
  onClose: () => void;
  onAvatarsUpdated: () => void;
}

type ModalTab = 'cache' | 'batch';
type ConflictPolicy = 'skip' | 'overwrite';

export const AvatarManagerModal: React.FC<AvatarManagerModalProps> = ({
  archiveId,
  open,
  onClose,
  onAvatarsUpdated,
}) => {
  // Default to Tab 1: 一键获取群友头像
  const [activeTab, setActiveTab] = useState<ModalTab>('cache');

  // ── Tab 1: 一键获取群友头像 ─────────────────────────────────────────────
  const [refreshExisting, setRefreshExisting] = useState(false);
  const [cacheStatus, setCacheStatus] = useState<AvatarCacheStatus | null>(null);
  const [startingCache, setStartingCache] = useState(false);
  const [cacheError, setCacheError] = useState<string | null>(null);
  const [cacheJustCompleted, setCacheJustCompleted] = useState(false);

  // ── Tab 2: 批量导入本地头像 ─────────────────────────────────────────────
  const [folderPath, setFolderPath] = useState('');
  const [pickingFolder, setPickingFolder] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [preview, setPreview] = useState<BatchAvatarPreviewResponse | null>(null);
  const [conflictPolicy, setConflictPolicy] = useState<ConflictPolicy>('skip');
  const [executing, setExecuting] = useState(false);
  const [executeError, setExecuteError] = useState<string | null>(null);
  const [executeResult, setExecuteResult] = useState<BatchAvatarExecuteResponse | null>(null);

  const [expandNew, setExpandNew] = useState(false);
  const [expandConflicts, setExpandConflicts] = useState(true);
  const [expandUnmatched, setExpandUnmatched] = useState(false);

  const wasRunningRef = useRef(false);
  const pollTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setPreview(null);
    setScanError(null);
    setExecuteResult(null);
    setExecuteError(null);
    setCacheStatus(null);
    setCacheError(null);
    setCacheJustCompleted(false);
    wasRunningRef.current = false;
  }, [archiveId]);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const fetchCacheStatus = useCallback(async () => {
    try {
      const status = await api.getAvatarCacheStatus(archiveId);
      setCacheStatus(status);
      if (status.running) {
        wasRunningRef.current = true;
        setCacheJustCompleted(false);
      } else {
        if (wasRunningRef.current) {
          wasRunningRef.current = false;
          setCacheJustCompleted(true);
          onAvatarsUpdated();
        }
        stopPolling();
      }
    } catch (err) {
      setCacheError(err instanceof Error ? err.message : '获取任务状态失败');
      stopPolling();
    }
  }, [archiveId, onAvatarsUpdated, stopPolling]);

  const startPolling = useCallback(() => {
    stopPolling();
    pollTimerRef.current = window.setInterval(() => {
      void fetchCacheStatus();
    }, 1000);
  }, [fetchCacheStatus, stopPolling]);

  useEffect(() => {
    if (!open) {
      stopPolling();
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const status = await api.getAvatarCacheStatus(archiveId);
        if (cancelled) return;
        setCacheStatus(status);
        if (status.running) {
          wasRunningRef.current = true;
          startPolling();
        }
      } catch {
        // Ignore silent status check failures on initial open
      }
    })();
    return () => {
      cancelled = true;
      stopPolling();
    };
  }, [open, archiveId, startPolling, stopPolling]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !executing) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, executing, onClose]);

  const handleStartCache = async () => {
    setStartingCache(true);
    setCacheError(null);
    setCacheJustCompleted(false);
    try {
      const status = await api.startAvatarCache(archiveId, {
        refresh_existing_cache: refreshExisting,
      });
      setCacheStatus(status);
      if (status.running) {
        wasRunningRef.current = true;
        startPolling();
      } else {
        setCacheJustCompleted(true);
        onAvatarsUpdated();
      }
    } catch (err) {
      setCacheError(err instanceof Error ? err.message : '启动头像获取任务失败');
    } finally {
      setStartingCache(false);
    }
  };

  const handleBrowseFolder = async () => {
    if (pickingFolder || scanning || executing) return;
    setPickingFolder(true);
    setScanError(null);
    try {
      const res = await api.pickLocalPath({
        mode: 'folder',
        title: '选择包含群友头像的文件夹',
        initial_dir: folderPath.trim() || undefined,
      });
      if (!res.cancelled && res.path) {
        setFolderPath(res.path);
      }
    } catch (err) {
      setScanError(err instanceof Error ? err.message : '无法打开文件夹选择窗口');
    } finally {
      setPickingFolder(false);
    }
  };

  const handleScanPreview = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = folderPath.trim();
    if (!trimmed) {
      setScanError('请先输入本地头像文件夹路径');
      return;
    }
    setScanning(true);
    setScanError(null);
    setExecuteError(null);
    setExecuteResult(null);
    try {
      const res = await api.previewBatchAvatars(archiveId, trimmed);
      setPreview(res);
      setExpandConflicts(res.matched_conflict_count > 0);
      setExpandNew(res.matched_new_count > 0 && res.matched_conflict_count === 0);
      setExpandUnmatched(false);
    } catch (err) {
      setPreview(null);
      setScanError(err instanceof Error ? err.message : '扫描目录失败，请确认路径存在');
    } finally {
      setScanning(false);
    }
  };

  const handleExecuteImport = async () => {
    if (!preview) return;
    setExecuting(true);
    setExecuteError(null);
    try {
      const res = await api.executeBatchAvatars(archiveId, preview.folder, conflictPolicy);
      setExecuteResult(res);
      if (res.imported > 0) {
        onAvatarsUpdated();
      }
      try {
        const refreshed = await api.previewBatchAvatars(archiveId, preview.folder);
        setPreview(refreshed);
      } catch {
        // Keep last preview if re-scan fails
      }
    } catch (err) {
      setExecuteError(err instanceof Error ? err.message : '批量导入执行失败');
    } finally {
      setExecuting(false);
    }
  };

  if (!open) return null;

  const isCacheRunning = Boolean(cacheStatus?.running);
  const cachePercent =
    cacheStatus && cacheStatus.total > 0
      ? Math.min(100, Math.round((cacheStatus.done / cacheStatus.total) * 100))
      : 0;
  const totalWillImport = preview
    ? preview.matched_new_count +
      (conflictPolicy === 'overwrite' ? preview.matched_conflict_count : 0)
    : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55"
      onClick={(e) => {
        if (e.target === e.currentTarget && !executing) {
          onClose();
        }
      }}
      role="dialog"
      aria-modal="true"
      aria-label="头像管理"
    >
      <div
        className="w-full max-w-3xl max-h-[88vh] flex flex-col rounded-2xl border shadow-2xl overflow-hidden"
        style={{
          backgroundColor: 'var(--qa-surface)',
          borderColor: 'var(--qa-border)',
          color: 'var(--qa-text)',
        }}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between px-6 py-4 border-b shrink-0"
          style={{ borderColor: 'var(--qa-border)' }}
        >
          <div className="flex items-center gap-2.5">
            <div
              className="w-9 h-9 rounded-xl flex items-center justify-center"
              style={{
                backgroundColor: 'var(--qa-accent-soft)',
                color: 'var(--qa-accent)',
              }}
            >
              <ImagePlus className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold leading-tight">头像管理</h2>
              <p className="text-xs mt-0.5" style={{ color: 'var(--qa-text-secondary)' }}>
                一键获取群友 QQ 头像，或从本地文件夹批量导入自定义头像
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={executing}
            className="p-2 rounded-lg transition-opacity hover:opacity-80 disabled:opacity-40"
            style={{ color: 'var(--qa-text-secondary)' }}
            aria-label="关闭窗口"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tabs: Tab 1 = 一键获取群友头像 (default), Tab 2 = 批量导入本地头像 */}
        <div
          className="px-6 pt-3 border-b flex items-center gap-2 shrink-0"
          style={{ borderColor: 'var(--qa-border)' }}
        >
          <button
            type="button"
            onClick={() => setActiveTab('cache')}
            className="px-4 py-2.5 text-sm font-medium border-b-2 transition-colors flex items-center gap-2 -mb-px"
            style={{
              borderColor: activeTab === 'cache' ? 'var(--qa-accent)' : 'transparent',
              color: activeTab === 'cache' ? 'var(--qa-accent)' : 'var(--qa-text-secondary)',
            }}
          >
            <CloudDownload className="w-4 h-4" />
            一键获取群友头像
            {isCacheRunning && (
              <span
                className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[11px] font-medium"
                style={{
                  backgroundColor: 'var(--qa-accent-soft)',
                  color: 'var(--qa-accent)',
                }}
              >
                {cachePercent}%
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('batch')}
            className="px-4 py-2.5 text-sm font-medium border-b-2 transition-colors flex items-center gap-2 -mb-px"
            style={{
              borderColor: activeTab === 'batch' ? 'var(--qa-accent)' : 'transparent',
              color: activeTab === 'batch' ? 'var(--qa-accent)' : 'var(--qa-text-secondary)',
            }}
          >
            <FolderOpen className="w-4 h-4" />
            批量导入本地头像
          </button>
        </div>

        {/* Tab Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          {activeTab === 'cache' ? (
            /* ── Tab 1: 一键获取群友头像 ──────────────────────────────────── */
            <div className="space-y-5">
              <div
                className="rounded-xl p-4 border text-sm"
                style={{
                  backgroundColor: 'var(--qa-surface-2)',
                  borderColor: 'var(--qa-border)',
                }}
              >
                <p className="text-xs leading-relaxed" style={{ color: 'var(--qa-text-secondary)' }}>
                  自动拉取并本地保存群成员的 QQ 头像；已手动上传的自定义头像会优先保留，不会被替换。
                </p>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <label className="flex items-center gap-2.5 text-sm cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={refreshExisting}
                    onChange={(e) => setRefreshExisting(e.target.checked)}
                    disabled={isCacheRunning}
                    className="w-4 h-4 rounded accent-[#0099FF]"
                  />
                  <div>
                    <div className="font-medium">重新获取已缓存的头像</div>
                    <div className="text-xs" style={{ color: 'var(--qa-text-muted)' }}>
                      默认关闭：仅获取尚未保存的群友头像，速度更快
                    </div>
                  </div>
                </label>

                <button
                  type="button"
                  onClick={handleStartCache}
                  disabled={startingCache || isCacheRunning}
                  className="px-5 py-2.5 rounded-xl text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50 flex items-center justify-center gap-2 shrink-0"
                  style={{ backgroundColor: 'var(--qa-accent)' }}
                >
                  {isCacheRunning || startingCache ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <RefreshCw className="w-4 h-4" />
                  )}
                  {isCacheRunning ? '正在获取头像...' : '开始获取头像'}
                </button>
              </div>

              {cacheError && (
                <div className="rounded-xl p-3.5 border border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400 text-sm flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{cacheError}</span>
                </div>
              )}

              {/* Live Progress & Counters */}
              {cacheStatus && (cacheStatus.total > 0 || cacheStatus.running || cacheStatus.error) && (
                <div
                  className="rounded-xl p-4 border space-y-4"
                  style={{
                    backgroundColor: 'var(--qa-surface-2)',
                    borderColor: 'var(--qa-border)',
                  }}
                >
                  <div className="flex items-center justify-between text-sm">
                    <span className="font-medium flex items-center gap-2">
                      {cacheStatus.running ? (
                        <>
                          <Loader2
                            className="w-4 h-4 animate-spin"
                            style={{ color: 'var(--qa-accent)' }}
                          />
                          正在获取并保存群友头像...
                        </>
                      ) : (
                        <>
                          <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                          头像获取已完成
                        </>
                      )}
                    </span>
                    <span className="font-mono text-xs font-semibold">
                      {cacheStatus.done} / {cacheStatus.total} ({cachePercent}%)
                    </span>
                  </div>

                  {/* Progress Bar */}
                  <div
                    className="w-full h-2.5 rounded-full overflow-hidden"
                    style={{ backgroundColor: 'var(--qa-border)' }}
                  >
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{
                        width: `${cachePercent}%`,
                        backgroundColor: cacheStatus.running ? 'var(--qa-accent)' : '#10b981',
                      }}
                    />
                  </div>

                  {/* 4 Counters */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div
                      className="rounded-lg p-3 border"
                      style={{
                        backgroundColor: 'var(--qa-surface)',
                        borderColor: 'var(--qa-border)',
                      }}
                    >
                      <div className="text-xs" style={{ color: 'var(--qa-text-secondary)' }}>
                        已获取
                      </div>
                      <div className="text-xl font-bold mt-0.5 text-emerald-500">
                        {cacheStatus.fetched}
                      </div>
                    </div>

                    <div
                      className="rounded-lg p-3 border"
                      style={{
                        backgroundColor: 'var(--qa-surface)',
                        borderColor: 'var(--qa-border)',
                      }}
                    >
                      <div className="text-xs" style={{ color: 'var(--qa-text-secondary)' }}>
                        跳过已缓存
                      </div>
                      <div
                        className="text-xl font-bold mt-0.5"
                        style={{ color: 'var(--qa-accent)' }}
                      >
                        {cacheStatus.skipped_cached}
                      </div>
                    </div>

                    <div
                      className="rounded-lg p-3 border"
                      style={{
                        backgroundColor: 'var(--qa-surface)',
                        borderColor: 'var(--qa-border)',
                      }}
                    >
                      <div className="text-xs" style={{ color: 'var(--qa-text-secondary)' }}>
                        失败
                      </div>
                      <div
                        className={`text-xl font-bold mt-0.5 ${
                          cacheStatus.failed > 0 ? 'text-amber-500' : ''
                        }`}
                      >
                        {cacheStatus.failed}
                      </div>
                    </div>

                    <div
                      className="rounded-lg p-3 border"
                      style={{
                        backgroundColor: 'var(--qa-surface)',
                        borderColor: 'var(--qa-border)',
                      }}
                    >
                      <div className="text-xs" style={{ color: 'var(--qa-text-secondary)' }}>
                        总计
                      </div>
                      <div className="text-xl font-bold mt-0.5">{cacheStatus.total}</div>
                    </div>
                  </div>

                  {cacheStatus.error && (
                    <div className="text-xs text-red-500 flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      {cacheStatus.error}
                    </div>
                  )}

                  {cacheJustCompleted && !cacheStatus.running && (
                    <div className="text-xs text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      头像列表已自动刷新，已手动设置的自定义头像保持不变。
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            /* ── Tab 2: 批量导入本地头像 ──────────────────────────────────── */
            <>
              <form onSubmit={handleScanPreview} className="space-y-2.5">
                <div className="flex items-center gap-1.5">
                  <label className="block text-sm font-medium">本地头像文件夹路径</label>
                  <InfoTip text="把准备好的头像图片放在同一个文件夹里，文件名改为对应的「QQ号.png / .jpg / .webp」（例如 318578587.png），点击右侧「浏览」选中该文件夹即可自动匹配。" />
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={folderPath}
                    onChange={(e) => setFolderPath(e.target.value)}
                    placeholder="例如：D:\Avatars"
                    className="flex-1 min-w-0 px-3.5 py-2.5 text-sm rounded-xl border outline-none transition-colors focus:ring-2"
                    style={{
                      backgroundColor: 'var(--qa-surface-2)',
                      borderColor: 'var(--qa-border)',
                      color: 'var(--qa-text)',
                    }}
                  />
                  <button
                    type="button"
                    onClick={handleBrowseFolder}
                    disabled={pickingFolder || scanning || executing}
                    className="px-3.5 py-2.5 rounded-xl text-sm font-medium border transition-colors hover:border-[#0099FF]/50 disabled:opacity-50 flex items-center gap-1.5 shrink-0"
                    style={{
                      backgroundColor: 'var(--qa-surface-2)',
                      borderColor: 'var(--qa-border)',
                      color: 'var(--qa-text)',
                    }}
                    title="打开系统文件夹选择窗口"
                  >
                    {pickingFolder ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <FolderOpen className="w-4 h-4" />
                    )}
                    {pickingFolder ? '选择中...' : '浏览...'}
                  </button>
                  <button
                    type="submit"
                    disabled={scanning || executing || pickingFolder}
                    className="px-4 py-2.5 rounded-xl text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50 flex items-center gap-1.5 shrink-0"
                    style={{ backgroundColor: 'var(--qa-accent)' }}
                  >
                    {scanning ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Search className="w-4 h-4" />
                    )}
                    扫描预览
                  </button>
                </div>
                <p
                  className="text-xs flex items-center gap-1.5"
                  style={{ color: 'var(--qa-text-muted)' }}
                >
                  <Info className="w-3.5 h-3.5 shrink-0" />
                  将图片命名为 <code className="font-mono">&lt;QQ号&gt;.png/jpg/webp</code> 或{' '}
                  <code className="font-mono">&lt;UID&gt;.*</code>，系统会自动匹配对应群友并裁切为正方形头像。
                </p>
              </form>

              {scanError && (
                <div className="rounded-xl p-3.5 border border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400 text-sm flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{scanError}</span>
                </div>
              )}

              {preview && (
                <div className="space-y-4">
                  {/* 3 Stat Cards */}
                  <div className="grid grid-cols-3 gap-3">
                    <div
                      className="rounded-xl p-3.5 border"
                      style={{
                        backgroundColor: 'var(--qa-surface-2)',
                        borderColor: 'var(--qa-border)',
                      }}
                    >
                      <div className="text-xs" style={{ color: 'var(--qa-text-secondary)' }}>
                        新增匹配
                      </div>
                      <div
                        className="text-2xl font-bold mt-1"
                        style={{ color: 'var(--qa-accent)' }}
                      >
                        {preview.matched_new_count}
                      </div>
                      <div className="text-[11px] mt-0.5" style={{ color: 'var(--qa-text-muted)' }}>
                        尚未设置自定义头像
                      </div>
                    </div>

                    <div
                      className="rounded-xl p-3.5 border"
                      style={{
                        backgroundColor: 'var(--qa-surface-2)',
                        borderColor:
                          preview.matched_conflict_count > 0
                            ? 'rgba(245, 158, 11, 0.45)'
                            : 'var(--qa-border)',
                      }}
                    >
                      <div className="text-xs" style={{ color: 'var(--qa-text-secondary)' }}>
                        已有自定义头像
                      </div>
                      <div
                        className={`text-2xl font-bold mt-1 ${
                          preview.matched_conflict_count > 0 ? 'text-amber-500' : ''
                        }`}
                      >
                        {preview.matched_conflict_count}
                      </div>
                      <div className="text-[11px] mt-0.5" style={{ color: 'var(--qa-text-muted)' }}>
                        可选择跳过或覆盖
                      </div>
                    </div>

                    <div
                      className="rounded-xl p-3.5 border"
                      style={{
                        backgroundColor: 'var(--qa-surface-2)',
                        borderColor: 'var(--qa-border)',
                      }}
                    >
                      <div className="text-xs" style={{ color: 'var(--qa-text-secondary)' }}>
                        未匹配
                      </div>
                      <div
                        className="text-2xl font-bold mt-1"
                        style={{ color: 'var(--qa-text-secondary)' }}
                      >
                        {preview.unmatched_count}
                      </div>
                      <div className="text-[11px] mt-0.5" style={{ color: 'var(--qa-text-muted)' }}>
                        未找到对应群友
                      </div>
                    </div>
                  </div>

                  {/* Conflict Policy Radio */}
                  <div
                    className="rounded-xl p-4 border space-y-2.5"
                    style={{
                      backgroundColor: 'var(--qa-surface-2)',
                      borderColor:
                        preview.matched_conflict_count > 0
                          ? 'rgba(245, 158, 11, 0.45)'
                          : 'var(--qa-border)',
                    }}
                  >
                    <div className="text-sm font-medium flex items-center gap-2">
                      遇到已设置的头像时
                      {preview.matched_conflict_count > 0 && (
                        <span className="text-xs px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400">
                          共 {preview.matched_conflict_count} 位已有自定义头像
                        </span>
                      )}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <label
                        className="flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-colors"
                        style={{
                          backgroundColor:
                            conflictPolicy === 'skip'
                              ? 'var(--qa-accent-soft)'
                              : 'var(--qa-surface)',
                          borderColor:
                            conflictPolicy === 'skip'
                              ? 'var(--qa-accent)'
                              : 'var(--qa-border)',
                        }}
                      >
                        <input
                          type="radio"
                          name="conflict_policy"
                          value="skip"
                          checked={conflictPolicy === 'skip'}
                          onChange={() => setConflictPolicy('skip')}
                          className="mt-0.5 accent-[#0099FF]"
                        />
                        <div>
                          <div className="text-sm font-medium">跳过已设置的头像（推荐）</div>
                          <div
                            className="text-xs mt-0.5"
                            style={{ color: 'var(--qa-text-secondary)' }}
                          >
                            保留之前手动上传的头像，仅导入新增匹配项
                          </div>
                        </div>
                      </label>

                      <label
                        className="flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-colors"
                        style={{
                          backgroundColor:
                            conflictPolicy === 'overwrite'
                              ? 'rgba(245, 158, 11, 0.12)'
                              : 'var(--qa-surface)',
                          borderColor:
                            conflictPolicy === 'overwrite'
                              ? 'rgba(245, 158, 11, 0.6)'
                              : 'var(--qa-border)',
                        }}
                      >
                        <input
                          type="radio"
                          name="conflict_policy"
                          value="overwrite"
                          checked={conflictPolicy === 'overwrite'}
                          onChange={() => setConflictPolicy('overwrite')}
                          className="mt-0.5 accent-amber-500"
                        />
                        <div>
                          <div className="text-sm font-medium">覆盖已设置的头像</div>
                          <div
                            className="text-xs mt-0.5"
                            style={{ color: 'var(--qa-text-secondary)' }}
                          >
                            使用文件夹中的新图片替换已有自定义头像
                          </div>
                        </div>
                      </label>
                    </div>
                  </div>

                  {/* Expandable Preview Tables */}
                  <div className="space-y-2">
                    {/* Matched New */}
                    <div
                      className="rounded-xl border overflow-hidden"
                      style={{ borderColor: 'var(--qa-border)' }}
                    >
                      <button
                        type="button"
                        onClick={() => setExpandNew((v) => !v)}
                        className="w-full px-4 py-2.5 flex items-center justify-between text-sm font-medium transition-colors"
                        style={{ backgroundColor: 'var(--qa-surface-2)' }}
                      >
                        <span className="flex items-center gap-2">
                          {expandNew ? (
                            <ChevronDown className="w-4 h-4" />
                          ) : (
                            <ChevronRight className="w-4 h-4" />
                          )}
                          新增匹配（{preview.matched_new_count}）
                        </span>
                        <span className="text-xs" style={{ color: 'var(--qa-text-muted)' }}>
                          {preview.matched_new_count > preview.matched_new.length
                            ? `仅展示前 ${preview.matched_new.length} 条`
                            : '点击展开/收起'}
                        </span>
                      </button>
                      {expandNew && (
                        <div className="max-h-48 overflow-y-auto">
                          {preview.matched_new.length === 0 ? (
                            <div
                              className="px-4 py-3 text-xs"
                              style={{ color: 'var(--qa-text-muted)' }}
                            >
                              无新增匹配文件
                            </div>
                          ) : (
                            <table className="w-full text-xs text-left">
                              <thead
                                className="sticky top-0"
                                style={{
                                  backgroundColor: 'var(--qa-surface)',
                                  color: 'var(--qa-text-secondary)',
                                }}
                              >
                                <tr className="border-b" style={{ borderColor: 'var(--qa-border)' }}>
                                  <th className="px-4 py-2 font-medium">文件名</th>
                                  <th className="px-4 py-2 font-medium">匹配群友</th>
                                  <th className="px-4 py-2 font-medium">QQ 号</th>
                                </tr>
                              </thead>
                              <tbody>
                                {preview.matched_new.map((item) => (
                                  <tr
                                    key={`${item.uin}-${item.file_name}`}
                                    className="border-b last:border-b-0"
                                    style={{ borderColor: 'var(--qa-border)' }}
                                  >
                                    <td className="px-4 py-1.5 font-mono">{item.file_name}</td>
                                    <td className="px-4 py-1.5">{item.display_name}</td>
                                    <td
                                      className="px-4 py-1.5 font-mono"
                                      style={{ color: 'var(--qa-text-secondary)' }}
                                    >
                                      {item.uin}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Matched Conflicts */}
                    <div
                      className="rounded-xl border overflow-hidden"
                      style={{ borderColor: 'var(--qa-border)' }}
                    >
                      <button
                        type="button"
                        onClick={() => setExpandConflicts((v) => !v)}
                        className="w-full px-4 py-2.5 flex items-center justify-between text-sm font-medium transition-colors"
                        style={{ backgroundColor: 'var(--qa-surface-2)' }}
                      >
                        <span className="flex items-center gap-2">
                          {expandConflicts ? (
                            <ChevronDown className="w-4 h-4" />
                          ) : (
                            <ChevronRight className="w-4 h-4" />
                          )}
                          已有自定义头像（{preview.matched_conflict_count}）
                        </span>
                        <span className="text-xs" style={{ color: 'var(--qa-text-muted)' }}>
                          {conflictPolicy === 'skip' ? '当前策略：跳过' : '当前策略：覆盖'}
                        </span>
                      </button>
                      {expandConflicts && (
                        <div className="max-h-48 overflow-y-auto">
                          {preview.matched_conflicts.length === 0 ? (
                            <div
                              className="px-4 py-3 text-xs"
                              style={{ color: 'var(--qa-text-muted)' }}
                            >
                              无已有自定义头像的重复项
                            </div>
                          ) : (
                            <table className="w-full text-xs text-left">
                              <thead
                                className="sticky top-0"
                                style={{
                                  backgroundColor: 'var(--qa-surface)',
                                  color: 'var(--qa-text-secondary)',
                                }}
                              >
                                <tr className="border-b" style={{ borderColor: 'var(--qa-border)' }}>
                                  <th className="px-4 py-2 font-medium">文件名</th>
                                  <th className="px-4 py-2 font-medium">匹配群友</th>
                                  <th className="px-4 py-2 font-medium">QQ 号</th>
                                  <th className="px-4 py-2 font-medium">原头像来源</th>
                                </tr>
                              </thead>
                              <tbody>
                                {preview.matched_conflicts.map((item) => (
                                  <tr
                                    key={`${item.uin}-${item.file_name}`}
                                    className="border-b last:border-b-0"
                                    style={{ borderColor: 'var(--qa-border)' }}
                                  >
                                    <td className="px-4 py-1.5 font-mono">{item.file_name}</td>
                                    <td className="px-4 py-1.5">{item.display_name}</td>
                                    <td
                                      className="px-4 py-1.5 font-mono"
                                      style={{ color: 'var(--qa-text-secondary)' }}
                                    >
                                      {item.uin}
                                    </td>
                                    <td className="px-4 py-1.5">
                                      <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-400">
                                        {item.existing_custom_source === 'upload'
                                          ? '手动上传'
                                          : item.existing_custom_source === 'batch'
                                            ? '批量导入'
                                            : item.existing_custom_source || '自定义'}
                                      </span>
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Unmatched Files */}
                    <div
                      className="rounded-xl border overflow-hidden"
                      style={{ borderColor: 'var(--qa-border)' }}
                    >
                      <button
                        type="button"
                        onClick={() => setExpandUnmatched((v) => !v)}
                        className="w-full px-4 py-2.5 flex items-center justify-between text-sm font-medium transition-colors"
                        style={{ backgroundColor: 'var(--qa-surface-2)' }}
                      >
                        <span className="flex items-center gap-2">
                          {expandUnmatched ? (
                            <ChevronDown className="w-4 h-4" />
                          ) : (
                            <ChevronRight className="w-4 h-4" />
                          )}
                          未匹配文件（{preview.unmatched_count}）
                        </span>
                        <span className="text-xs" style={{ color: 'var(--qa-text-muted)' }}>
                          将被忽略
                        </span>
                      </button>
                      {expandUnmatched && (
                        <div className="max-h-40 overflow-y-auto px-4 py-2.5">
                          {preview.unmatched_files.length === 0 ? (
                            <div className="text-xs" style={{ color: 'var(--qa-text-muted)' }}>
                              全部图片文件均已匹配
                            </div>
                          ) : (
                            <div className="flex flex-wrap gap-1.5">
                              {preview.unmatched_files.map((fname) => (
                                <span
                                  key={fname}
                                  className="px-2 py-0.5 rounded-md text-xs font-mono border"
                                  style={{
                                    backgroundColor: 'var(--qa-surface-2)',
                                    borderColor: 'var(--qa-border)',
                                    color: 'var(--qa-text-secondary)',
                                  }}
                                >
                                  {fname}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Confirm Execute Button */}
                  <div className="flex items-center justify-between pt-1">
                    <div className="text-xs" style={{ color: 'var(--qa-text-secondary)' }}>
                      预计导入：
                      <strong className="ml-1" style={{ color: 'var(--qa-text)' }}>
                        {totalWillImport}
                      </strong>{' '}
                      位群友的头像
                    </div>
                    <button
                      type="button"
                      disabled={executing || totalWillImport === 0}
                      onClick={handleExecuteImport}
                      className="px-5 py-2.5 rounded-xl text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-40 flex items-center gap-2"
                      style={{ backgroundColor: 'var(--qa-accent)' }}
                    >
                      {executing ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Sparkles className="w-4 h-4" />
                      )}
                      {executing ? '正在批量导入...' : '确认批量导入'}
                    </button>
                  </div>
                </div>
              )}

              {executeError && (
                <div className="rounded-xl p-3.5 border border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400 text-sm flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{executeError}</span>
                </div>
              )}

              {executeResult && (
                <div className="rounded-xl p-4 border border-emerald-500/30 bg-emerald-500/10 space-y-2">
                  <div className="flex items-center gap-2 text-sm font-semibold text-emerald-600 dark:text-emerald-400">
                    <CheckCircle2 className="w-4 h-4" />
                    批量导入完成
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                    <div>
                      成功导入：<strong>{executeResult.imported}</strong>
                    </div>
                    <div>
                      跳过已有：<strong>{executeResult.skipped_conflicts}</strong>
                    </div>
                    <div>
                      未匹配：<strong>{executeResult.unmatched_count}</strong>
                    </div>
                    <div>
                      失败：<strong>{executeResult.failed_count}</strong>
                    </div>
                  </div>
                  {executeResult.failed.length > 0 && (
                    <div className="pt-1 space-y-1 text-xs text-red-600 dark:text-red-400">
                      {executeResult.failed.map((f, idx) => (
                        <div key={`${f.file_name}-${idx}`}>
                          {f.file_name}: {f.error}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div
          className="px-6 py-3.5 border-t flex items-center justify-end shrink-0"
          style={{
            borderColor: 'var(--qa-border)',
            backgroundColor: 'var(--qa-surface-2)',
          }}
        >
          <button
            type="button"
            onClick={onClose}
            disabled={executing}
            className="px-4 py-2 rounded-xl text-sm font-medium border transition-opacity hover:opacity-80 disabled:opacity-40"
            style={{
              backgroundColor: 'var(--qa-surface)',
              borderColor: 'var(--qa-border)',
              color: 'var(--qa-text)',
            }}
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  );
};

export default AvatarManagerModal;
