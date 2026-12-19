import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Search,
  RefreshCw,
  HardDrive,
  Database,
  ShieldCheck,
  KeyRound,
  Users,
  Layers,
  CheckCircle2,
  AlertCircle,
  ChevronDown,
  ChevronUp,
  ChevronRight,
  ArrowLeft,
  FolderOpen,
  Play,
  Loader2,
  Terminal,
  Sparkles,
  Check,
  Info,
  PackageOpen,
  PackagePlus,
  Upload,
  Download,
  Copy,
  Trash2,
  FileArchive,
} from 'lucide-react';
import { api } from '../../api/client';
import type {
  ArchiveSummary,
  DiscoverResponse,
  DiscoveredAccount,
  DiscoveredDecryptedDir,
  ExportedPackageItem,
  ImportBuildReport,
  ImportDecryptFileResult,
  ImportJob,
  PackageInspectResponse,
  ScannedGroup,
  TransferJob,
  WizardSubTab,
} from '../../types/api';
import { formatBytes, formatCount, formatDateDay, formatFullDateTime } from '../../utils/format';
import { InfoTip } from '../../components/common/InfoTip';

export interface ImportWizardViewProps {
  archives: ArchiveSummary[];
  activeArchiveId: string | null;
  initialSubTab?: WizardSubTab;
  subTabNonce?: number;
  onArchivesChanged: () => Promise<void> | void;
  onOpenArchive: (archiveId: string) => void;
}

type WizardStep = 1 | 2 | 3 | 4;

const QQ_STEPS: Array<{ num: WizardStep; title: string; subtitle: string }> = [
  { num: 1, title: '1. 发现数据源', subtitle: '识别本机 QQ 或备份' },
  { num: 2, title: '2. 读取记录', subtitle: '只读提取聊天数据' },
  { num: 3, title: '3. 选择群聊', subtitle: '勾选目标群与媒体' },
  { num: 4, title: '4. 构建/合并归档', subtitle: '生成离线记忆档案' },
];

export const ImportWizardView: React.FC<ImportWizardViewProps> = ({
  archives,
  activeArchiveId,
  initialSubTab,
  subTabNonce,
  onArchivesChanged,
  onOpenArchive,
}) => {
  const [subTab, setSubTab] = useState<WizardSubTab>(initialSubTab ?? 'qq');

  useEffect(() => {
    if (initialSubTab) {
      setSubTab(initialSubTab);
    }
  }, [initialSubTab, subTabNonce]);

  // ================= TAB 1: FROM LOCAL QQ =================
  const [step, setStep] = useState<WizardStep>(1);

  // Step 1: Discover
  const [extraRoot, setExtraRoot] = useState('');
  const [discovering, setDiscovering] = useState(false);
  const [discoverError, setDiscoverError] = useState<string | null>(null);
  const [discovered, setDiscovered] = useState<DiscoverResponse | null>(null);
  const [showManual, setShowManual] = useState(false);
  const [manualDbDir, setManualDbDir] = useState('');
  const [manualAccountLabel, setManualAccountLabel] = useState('');
  const [manualDecryptedDir, setManualDecryptedDir] = useState('');
  const [manualNtDataDir, setManualNtDataDir] = useState('');

  // Step 2: Decrypt
  const [dbDir, setDbDir] = useState('');
  const [accountLabel, setAccountLabel] = useState('');
  const [decryptJob, setDecryptJob] = useState<ImportJob | null>(null);
  const [decryptError, setDecryptError] = useState<string | null>(null);

  // Step 3: Select Groups
  const [decryptedDir, setDecryptedDir] = useState('');
  const [ntDataDir, setNtDataDir] = useState('');
  const [sourceTag, setSourceTag] = useState('default');
  const [groups, setGroups] = useState<ScannedGroup[]>([]);
  const [scanningGroups, setScanningGroups] = useState(false);
  const [scanGroupsError, setScanGroupsError] = useState<string | null>(null);
  const [groupQuery, setGroupQuery] = useState('');
  const [selectedGroupIds, setSelectedGroupIds] = useState<number[]>([]);

  // Step 4: Build
  const [buildJob, setBuildJob] = useState<ImportJob | null>(null);
  const [buildError, setBuildError] = useState<string | null>(null);
  const archivesNotifiedRef = useRef<string | null>(null);

  // ================= TAB 2: IMPORT ARCHIVE PACKAGE =================
  const [pkgPathInput, setPkgPathInput] = useState('');
  const [inspectingPkg, setInspectingPkg] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [inspectedPkg, setInspectedPkg] = useState<PackageInspectResponse | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [pkgImportJob, setPkgImportJob] = useState<TransferJob | null>(null);
  const [pkgImportError, setPkgImportError] = useState<string | null>(null);
  const pkgImportNotifiedRef = useRef<string | null>(null);

  // ================= TAB 3: EXPORT ARCHIVE PACKAGE =================
  const [exportArchiveId, setExportArchiveId] = useState<string>(
    activeArchiveId || archives[0]?.archive_id || '',
  );
  const [includeBookmarks, setIncludeBookmarks] = useState(true);
  const [includeCustomAvatars, setIncludeCustomAvatars] = useState(true);
  const [exportJob, setExportJob] = useState<TransferJob | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportsList, setExportsList] = useState<ExportedPackageItem[]>([]);
  const [loadingExports, setLoadingExports] = useState(false);
  const [exportsError, setExportsError] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const [confirmDeleteFile, setConfirmDeleteFile] = useState<string | null>(null);
  const [deletingFile, setDeletingFile] = useState<string | null>(null);

  // Native folder/file picker loading key
  const [pickingKey, setPickingKey] = useState<string | null>(null);

  const pickLocal = useCallback(
    async (
      key: string,
      opts: {
        mode: 'folder' | 'file';
        title: string;
        initialDir?: string;
        fileFilter?: string;
      },
    ): Promise<string | null> => {
      if (pickingKey) return null;
      setPickingKey(key);
      try {
        const res = await api.pickLocalPath({
          mode: opts.mode,
          title: opts.title,
          initial_dir: opts.initialDir?.trim() || undefined,
          file_filter: opts.fileFilter,
        });
        if (!res.cancelled && res.path) {
          return res.path;
        }
        return null;
      } catch {
        return null;
      } finally {
        setPickingKey(null);
      }
    },
    [pickingKey],
  );

  // Sync default export archive when activeArchiveId or archives update
  useEffect(() => {
    if (activeArchiveId && archives.some((a) => a.archive_id === activeArchiveId)) {
      setExportArchiveId((prev) => prev || activeArchiveId);
    } else if (archives.length > 0) {
      setExportArchiveId((prev) =>
        prev && archives.some((a) => a.archive_id === prev) ? prev : archives[0].archive_id,
      );
    }
  }, [activeArchiveId, archives]);

  // Separate polling timer refs per job domain so switching tabs never leaks timers
  const qqPollRef = useRef<number | null>(null);
  const pkgImportPollRef = useRef<number | null>(null);
  const exportPollRef = useRef<number | null>(null);

  const clearQqPoll = useCallback(() => {
    if (qqPollRef.current !== null) {
      window.clearInterval(qqPollRef.current);
      qqPollRef.current = null;
    }
  }, []);

  const clearPkgImportPoll = useCallback(() => {
    if (pkgImportPollRef.current !== null) {
      window.clearInterval(pkgImportPollRef.current);
      pkgImportPollRef.current = null;
    }
  }, []);

  const clearExportPoll = useCallback(() => {
    if (exportPollRef.current !== null) {
      window.clearInterval(exportPollRef.current);
      exportPollRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearQqPoll();
      clearPkgImportPoll();
      clearExportPoll();
    };
  }, [clearQqPoll, clearPkgImportPoll, clearExportPoll]);

  // ================= TAB 1 LOGIC =================
  const runDiscover = useCallback(async (customRoot?: string) => {
    setDiscovering(true);
    setDiscoverError(null);
    try {
      const res = await api.importDiscover(customRoot?.trim() || undefined);
      setDiscovered(res);
    } catch (err) {
      setDiscoverError(err instanceof Error ? err.message : '扫描本机 QQ 数据失败');
    } finally {
      setDiscovering(false);
    }
  }, []);

  useEffect(() => {
    void runDiscover();
  }, [runDiscover]);

  const loadGroups = useCallback(async (dirPath: string) => {
    if (!dirPath.trim()) return;
    setScanningGroups(true);
    setScanGroupsError(null);
    try {
      const list = await api.importScanGroups(dirPath.trim());
      const sorted = [...list].sort((a, b) => b.msg_count - a.msg_count);
      setGroups(sorted);
      setSelectedGroupIds([]);
    } catch (err) {
      setGroups([]);
      setScanGroupsError(err instanceof Error ? err.message : '读取群聊列表失败');
    } finally {
      setScanningGroups(false);
    }
  }, []);

  const pollDecryptJob = useCallback(
    (jobId: string) => {
      clearQqPoll();
      qqPollRef.current = window.setInterval(async () => {
        try {
          const latest = await api.importGetJob(jobId);
          setDecryptJob(latest);
          if (latest.status === 'done') {
            clearQqPoll();
            const decryptedPath = latest.result?.decrypted_dir;
            if (decryptedPath) {
              setDecryptedDir(decryptedPath);
              window.setTimeout(() => {
                setStep(3);
                void loadGroups(decryptedPath);
              }, 550);
            }
          } else if (latest.status === 'failed') {
            clearQqPoll();
            setDecryptError(latest.error || '读取失败，请确认本机 PC 版 QQ 已登录运行');
          }
        } catch (err) {
          clearQqPoll();
          setDecryptError(err instanceof Error ? err.message : '查询进度失败');
        }
      }, 800);
    },
    [clearQqPoll, loadGroups],
  );

  const startDecrypt = useCallback(
    async (targetDbDir: string, targetLabel: string) => {
      clearQqPoll();
      setDecryptError(null);
      setDecryptJob(null);
      try {
        const job = await api.importDecrypt({
          db_dir: targetDbDir.trim(),
          account_label: targetLabel.trim(),
        });
        setDecryptJob(job);
        if (job.status === 'done') {
          const decryptedPath = job.result?.decrypted_dir;
          if (decryptedPath) {
            setDecryptedDir(decryptedPath);
            setStep(3);
            void loadGroups(decryptedPath);
          }
        } else if (job.status === 'failed') {
          setDecryptError(job.error || '读取数据失败');
        } else {
          pollDecryptJob(job.job_id);
        }
      } catch (err) {
        setDecryptError(err instanceof Error ? err.message : '启动读取任务失败');
      }
    },
    [clearQqPoll, loadGroups, pollDecryptJob],
  );

  const pollBuildJob = useCallback(
    (jobId: string) => {
      clearQqPoll();
      qqPollRef.current = window.setInterval(async () => {
        try {
          const latest = await api.importGetJob(jobId);
          setBuildJob(latest);
          if (latest.status === 'done') {
            clearQqPoll();
            if (archivesNotifiedRef.current !== jobId) {
              archivesNotifiedRef.current = jobId;
              await onArchivesChanged();
            }
          } else if (latest.status === 'failed') {
            clearQqPoll();
            setBuildError(latest.error || '归档构建失败');
          }
        } catch (err) {
          clearQqPoll();
          setBuildError(err instanceof Error ? err.message : '查询构建进度失败');
        }
      }, 800);
    },
    [clearQqPoll, onArchivesChanged],
  );

  const startBuild = useCallback(async () => {
    if (!decryptedDir.trim() || selectedGroupIds.length === 0) return;
    clearQqPoll();
    setBuildError(null);
    setBuildJob(null);
    setStep(4);
    try {
      const job = await api.importBuild({
        decrypted_dir: decryptedDir.trim(),
        group_ids: selectedGroupIds,
        nt_data_dir: ntDataDir.trim(),
        source_tag: sourceTag.trim() || 'default',
      });
      setBuildJob(job);
      if (job.status === 'done') {
        if (archivesNotifiedRef.current !== job.job_id) {
          archivesNotifiedRef.current = job.job_id;
          await onArchivesChanged();
        }
      } else if (job.status === 'failed') {
        setBuildError(job.error || '归档构建失败');
      } else {
        pollBuildJob(job.job_id);
      }
    } catch (err) {
      setBuildError(err instanceof Error ? err.message : '启动归档构建任务失败');
    }
  }, [clearQqPoll, decryptedDir, ntDataDir, onArchivesChanged, pollBuildJob, selectedGroupIds, sourceTag]);

  const handleSelectAccount = (acc: DiscoveredAccount) => {
    setDbDir(acc.nt_db_dir);
    setAccountLabel(acc.qq_number);
    setNtDataDir(acc.nt_data_dir || '');
    setStep(2);
    void startDecrypt(acc.nt_db_dir, acc.qq_number);
  };

  const handleUseDecryptedDir = (dir: DiscoveredDecryptedDir) => {
    setDecryptedDir(dir.path);
    const matched = discovered?.ntqq_accounts.find(
      (a) => a.qq_number && (a.qq_number === dir.name || dir.name.includes(a.qq_number)),
    );
    if (matched?.nt_data_dir) {
      setNtDataDir(matched.nt_data_dir);
    }
    setStep(3);
    void loadGroups(dir.path);
  };

  const handleManualDecrypt = () => {
    if (!manualDbDir.trim()) return;
    setDbDir(manualDbDir.trim());
    setAccountLabel(manualAccountLabel.trim());
    if (manualNtDataDir.trim()) setNtDataDir(manualNtDataDir.trim());
    setStep(2);
    void startDecrypt(manualDbDir.trim(), manualAccountLabel.trim());
  };

  const handleManualUseDecrypted = () => {
    if (!manualDecryptedDir.trim()) return;
    setDecryptedDir(manualDecryptedDir.trim());
    if (manualNtDataDir.trim()) setNtDataDir(manualNtDataDir.trim());
    setStep(3);
    void loadGroups(manualDecryptedDir.trim());
  };

  const filteredGroups = useMemo(() => {
    const q = groupQuery.trim().toLowerCase();
    if (!q) return groups;
    return groups.filter(
      (g) => g.group_name.toLowerCase().includes(q) || String(g.group_id).includes(q),
    );
  }, [groups, groupQuery]);

  const toggleGroupSelection = (gid: number) => {
    setSelectedGroupIds((prev) =>
      prev.includes(gid) ? prev.filter((id) => id !== gid) : [...prev, gid],
    );
  };

  const selectAllFiltered = () => {
    const ids = new Set(selectedGroupIds);
    for (const g of filteredGroups) ids.add(g.group_id);
    setSelectedGroupIds(Array.from(ids));
  };

  const clearSelection = () => setSelectedGroupIds([]);

  const isQqJobRunning =
    (step === 2 && (decryptJob?.status === 'queued' || decryptJob?.status === 'running')) ||
    (step === 4 && (buildJob?.status === 'queued' || buildJob?.status === 'running'));

  const buildReports = useMemo<ImportBuildReport[]>(() => {
    return buildJob?.result?.reports ?? [];
  }, [buildJob]);

  const decryptFiles = useMemo<ImportDecryptFileResult[]>(() => {
    return decryptJob?.result?.files ?? [];
  }, [decryptJob]);

  // ================= TAB 2 LOGIC: IMPORT ARCHIVE PACKAGE =================
  const handleInspectPath = async (overridePath?: string) => {
    const raw = overridePath ?? pkgPathInput;
    const cleaned = raw.trim().replace(/^["']|["']$/g, '');
    if (!cleaned) return;
    setInspectingPkg(true);
    setInspectError(null);
    setInspectedPkg(null);
    setPkgImportJob(null);
    setPkgImportError(null);
    try {
      const info = await api.inspectArchivePackage(cleaned);
      setInspectedPkg(info);
    } catch (err) {
      setInspectError(err instanceof Error ? err.message : '无法读取该归档包，请检查路径是否正确');
    } finally {
      setInspectingPkg(false);
    }
  };

  const handleUploadInspectFile = async (file: File) => {
    setInspectingPkg(true);
    setInspectError(null);
    setInspectedPkg(null);
    setPkgImportJob(null);
    setPkgImportError(null);
    try {
      const info = await api.uploadInspectArchivePackage(file);
      setInspectedPkg(info);
      setPkgPathInput(info.package_path);
    } catch (err) {
      setInspectError(err instanceof Error ? err.message : '上传并读取归档包失败');
    } finally {
      setInspectingPkg(false);
    }
  };

  const pollPkgImportJob = useCallback(
    (jobId: string) => {
      clearPkgImportPoll();
      pkgImportPollRef.current = window.setInterval(async () => {
        try {
          const latest = await api.getTransferJob(jobId);
          setPkgImportJob(latest);
          if (latest.status === 'done') {
            clearPkgImportPoll();
            if (pkgImportNotifiedRef.current !== jobId) {
              pkgImportNotifiedRef.current = jobId;
              await onArchivesChanged();
            }
          } else if (latest.status === 'failed') {
            clearPkgImportPoll();
            setPkgImportError(latest.error || '导入归档包失败');
          }
        } catch (err) {
          clearPkgImportPoll();
          setPkgImportError(err instanceof Error ? err.message : '查询导入进度失败');
        }
      }, 800);
    },
    [clearPkgImportPoll, onArchivesChanged],
  );

  const handleExecutePackageImport = async () => {
    if (!inspectedPkg) return;
    clearPkgImportPoll();
    setPkgImportError(null);
    setPkgImportJob(null);
    try {
      const job = await api.executeArchivePackageImport({
        package_path: inspectedPkg.package_path,
      });
      setPkgImportJob(job);
      if (job.status === 'done') {
        if (pkgImportNotifiedRef.current !== job.job_id) {
          pkgImportNotifiedRef.current = job.job_id;
          await onArchivesChanged();
        }
      } else if (job.status === 'failed') {
        setPkgImportError(job.error || '导入归档包失败');
      } else {
        pollPkgImportJob(job.job_id);
      }
    } catch (err) {
      setPkgImportError(err instanceof Error ? err.message : '启动导入任务失败');
    }
  };

  const isPkgImporting =
    pkgImportJob?.status === 'queued' || pkgImportJob?.status === 'running';

  // ================= TAB 3 LOGIC: EXPORT ARCHIVE PACKAGE =================
  const loadExportsList = useCallback(async () => {
    setLoadingExports(true);
    setExportsError(null);
    try {
      const items = await api.listExports();
      setExportsList(items);
    } catch (err) {
      setExportsError(err instanceof Error ? err.message : '加载已导出列表失败');
    } finally {
      setLoadingExports(false);
    }
  }, []);

  useEffect(() => {
    if (subTab === 'export-pkg') {
      void loadExportsList();
    }
  }, [subTab, loadExportsList]);

  const pollExportJob = useCallback(
    (jobId: string) => {
      clearExportPoll();
      exportPollRef.current = window.setInterval(async () => {
        try {
          const latest = await api.getTransferJob(jobId);
          setExportJob(latest);
          if (latest.status === 'done') {
            clearExportPoll();
            void loadExportsList();
          } else if (latest.status === 'failed') {
            clearExportPoll();
            setExportError(latest.error || '导出归档包失败');
          }
        } catch (err) {
          clearExportPoll();
          setExportError(err instanceof Error ? err.message : '查询导出进度失败');
        }
      }, 800);
    },
    [clearExportPoll, loadExportsList],
  );

  const handleStartExport = async () => {
    if (!exportArchiveId) return;
    clearExportPoll();
    setExportError(null);
    setExportJob(null);
    try {
      const job = await api.startArchiveExport(exportArchiveId, {
        include_bookmarks: includeBookmarks,
        include_custom_avatars: includeCustomAvatars,
      });
      setExportJob(job);
      if (job.status === 'done') {
        void loadExportsList();
      } else if (job.status === 'failed') {
        setExportError(job.error || '导出归档包失败');
      } else {
        pollExportJob(job.job_id);
      }
    } catch (err) {
      setExportError(err instanceof Error ? err.message : '启动打包导出任务失败');
    }
  };

  const handleCopyPath = async (filePath: string) => {
    try {
      await navigator.clipboard.writeText(filePath);
      setCopiedPath(filePath);
      window.setTimeout(() => setCopiedPath((prev) => (prev === filePath ? null : prev)), 2000);
    } catch {
      // Fallback for restricted clipboard contexts
      const el = document.createElement('textarea');
      el.value = filePath;
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      document.body.removeChild(el);
      setCopiedPath(filePath);
      window.setTimeout(() => setCopiedPath((prev) => (prev === filePath ? null : prev)), 2000);
    }
  };

  const handleDeleteExport = async (fileName: string) => {
    setDeletingFile(fileName);
    try {
      await api.deleteExport(fileName);
      setConfirmDeleteFile(null);
      await loadExportsList();
    } catch (err) {
      setExportsError(err instanceof Error ? err.message : '删除导出文件失败');
    } finally {
      setDeletingFile(null);
    }
  };

  const isExporting = exportJob?.status === 'queued' || exportJob?.status === 'running';

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-5xl space-y-5 p-5 sm:p-6">
        {/* Page Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="flex items-center gap-2 text-xl font-bold text-[var(--qa-text)]">
              <ArrowLeftRight className="h-5 w-5 text-[var(--qa-accent)]" />
              导入与导出中心
            </h1>
            <p className="mt-0.5 text-xs text-[var(--qa-text-muted)]">
              从本机 QQ 导入群聊，或打包分享归档包给好友、在多台电脑之间无损同步与合并
            </p>
          </div>
          <div className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-3 py-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
            <ShieldCheck className="h-3.5 w-3.5" />
            本地安全处理 · 不改动原 QQ 文件
          </div>
        </div>

        {/* Top-Level 3 Clean Tabs */}
        <div className="grid grid-cols-1 gap-2 rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-1.5 shadow-sm sm:grid-cols-3">
          <button
            type="button"
            onClick={() => setSubTab('qq')}
            className={`flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition-all ${
              subTab === 'qq'
                ? 'bg-[var(--qa-accent)] text-white shadow-sm'
                : 'text-[var(--qa-text-secondary)] hover:bg-[var(--qa-surface-2)] hover:text-[var(--qa-text)]'
            }`}
          >
            <HardDrive className="h-4 w-4" />
            从本机 QQ 导入
          </button>

          <button
            type="button"
            onClick={() => setSubTab('import-pkg')}
            className={`flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition-all ${
              subTab === 'import-pkg'
                ? 'bg-[var(--qa-accent)] text-white shadow-sm'
                : 'text-[var(--qa-text-secondary)] hover:bg-[var(--qa-surface-2)] hover:text-[var(--qa-text)]'
            }`}
          >
            <PackageOpen className="h-4 w-4" />
            导入他人归档包
          </button>

          <button
            type="button"
            onClick={() => setSubTab('export-pkg')}
            className={`flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition-all ${
              subTab === 'export-pkg'
                ? 'bg-[var(--qa-accent)] text-white shadow-sm'
                : 'text-[var(--qa-text-secondary)] hover:bg-[var(--qa-surface-2)] hover:text-[var(--qa-text)]'
            }`}
          >
            <PackagePlus className="h-4 w-4" />
            导出分享归档包
          </button>
        </div>

        {/* ==================================================================== */}
        {/* TAB 1: FROM LOCAL QQ (4-STEP WIZARD)                                 */}
        {/* ==================================================================== */}
        {subTab === 'qq' && (
          <div className="space-y-5">
            {/* 4-Step Visual Stepper */}
            <div className="rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-4 shadow-sm">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {QQ_STEPS.map((s) => {
                  const isCurrent = step === s.num;
                  const isCompleted = step > s.num;
                  const canJumpBack =
                    s.num < step && !isQqJobRunning && !(s.num === 2 && !dbDir);

                  return (
                    <button
                      key={s.num}
                      type="button"
                      disabled={!canJumpBack}
                      onClick={() => {
                        if (canJumpBack) {
                          clearQqPoll();
                          setStep(s.num);
                        }
                      }}
                      className={`flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-all ${
                        isCurrent
                          ? 'border-[var(--qa-accent)] bg-[var(--qa-accent-soft)]'
                          : isCompleted
                          ? 'border-emerald-500/30 bg-emerald-500/5 hover:border-emerald-500/60'
                          : 'border-[var(--qa-border)] bg-[var(--qa-surface-2)]/60 opacity-70'
                      } ${canJumpBack ? 'cursor-pointer' : 'cursor-default'}`}
                    >
                      <span
                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                          isCurrent
                            ? 'bg-[var(--qa-accent)] text-white'
                            : isCompleted
                            ? 'bg-emerald-500 text-white'
                            : 'bg-[var(--qa-border)] text-[var(--qa-text-secondary)]'
                        }`}
                      >
                        {isCompleted ? <Check className="h-4 w-4" /> : s.num}
                      </span>
                      <div className="min-w-0">
                        <div
                          className={`truncate text-xs font-semibold ${
                            isCurrent ? 'text-[var(--qa-accent)]' : 'text-[var(--qa-text)]'
                          }`}
                        >
                          {s.title}
                        </div>
                        <div className="truncate text-[11px] text-[var(--qa-text-muted)]">
                          {s.subtitle}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* STEP 1: DISCOVER */}
            {step === 1 && (
              <div className="space-y-5">
                {/* Custom Root Scan Bar */}
                <div className="rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-4 shadow-sm">
                  <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
                    <div className="relative flex-1">
                      <FolderOpen className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--qa-text-muted)]" />
                      <input
                        type="text"
                        value={extraRoot}
                        onChange={(e) => setExtraRoot(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void runDiscover(extraRoot);
                        }}
                        placeholder="可选：额外扫描目录（如 D:\Tencent Files 或自定义 QQ 文件位置）"
                        className="w-full rounded-xl border border-[var(--qa-border)] bg-[var(--qa-surface-2)] py-2 pl-9 pr-3 text-sm text-[var(--qa-text)] placeholder:text-[var(--qa-text-muted)] focus:border-[var(--qa-accent)] focus:outline-none"
                      />
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        disabled={pickingKey !== null || discovering}
                        onClick={async () => {
                          const selected = await pickLocal('extraRoot', {
                            mode: 'folder',
                            title: '选择 QQ 聊天数据文件夹 (Tencent Files 或 QQ 号目录)',
                            initialDir: extraRoot,
                          });
                          if (selected) {
                            setExtraRoot(selected);
                            void runDiscover(selected);
                          }
                        }}
                        className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl border border-[var(--qa-border)] bg-[var(--qa-surface-2)] px-3.5 py-2 text-sm font-medium text-[var(--qa-text)] transition-colors hover:border-[var(--qa-accent)]/60 hover:text-[var(--qa-accent)] disabled:opacity-60"
                      >
                        {pickingKey === 'extraRoot' ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <FolderOpen className="h-4 w-4" />
                        )}
                        浏览...
                      </button>
                      <button
                        type="button"
                        disabled={discovering}
                        onClick={() => void runDiscover(extraRoot)}
                        className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[var(--qa-accent)] px-4 py-2 text-sm font-medium text-white shadow-sm transition-colors hover:bg-[var(--qa-accent-hover)] disabled:opacity-60"
                      >
                        <RefreshCw className={`h-4 w-4 ${discovering ? 'animate-spin' : ''}`} />
                        {discovering ? '扫描中...' : '重新扫描'}
                      </button>
                    </div>
                  </div>
                  {discoverError && (
                    <div className="mt-3 flex items-center gap-2 rounded-xl bg-rose-500/10 px-3 py-2 text-xs text-rose-500">
                      <AlertCircle className="h-4 w-4 shrink-0" />
                      <span>{discoverError}</span>
                    </div>
                  )}
                </div>

                {/* Section A: Already Decrypted Directories */}
                <div className="rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-5 shadow-sm">
                  <div className="mb-3.5 flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-500">
                        <Database className="h-4 w-4" />
                      </div>
                      <div>
                        <h2 className="text-sm font-semibold text-[var(--qa-text)]">
                          本地已准备好的聊天库
                        </h2>
                        <p className="text-xs text-[var(--qa-text-muted)]">
                          已提取过的数据可直接选群构建归档，无需再次运行 QQ
                        </p>
                      </div>
                    </div>
                    <span className="rounded-full bg-[var(--qa-surface-2)] px-2.5 py-0.5 text-xs font-medium text-[var(--qa-text-secondary)]">
                      {discovered?.decrypted_dirs.length ?? 0} 个
                    </span>
                  </div>

                  {discovering && !discovered ? (
                    <div className="h-24 animate-pulse rounded-xl bg-[var(--qa-surface-2)]" />
                  ) : !discovered || discovered.decrypted_dirs.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-[var(--qa-border)] bg-[var(--qa-surface-2)]/50 px-4 py-6 text-center text-xs text-[var(--qa-text-muted)]">
                      暂未发现已提取的数据目录，请从下方选择本机 PC QQ 账号开始导入，或展开手动指定路径。
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      {discovered.decrypted_dirs.map((dir) => (
                        <div
                          key={dir.path}
                          className="flex flex-col justify-between gap-3 rounded-xl border border-[var(--qa-border)] bg-[var(--qa-surface-2)]/60 p-4 transition-colors hover:border-emerald-500/50"
                        >
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold text-[var(--qa-text)]">{dir.name}</span>
                              <div className="flex items-center gap-1.5">
                                {dir.has_key_map && (
                                  <span className="rounded-md bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                                    可快速复用
                                  </span>
                                )}
                                <span className="rounded-md bg-[var(--qa-surface)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--qa-text-secondary)]">
                                  {formatBytes(dir.nt_msg_size_bytes)}
                                </span>
                              </div>
                            </div>
                            <p className="break-all font-mono text-[11px] text-[var(--qa-text-muted)]">
                              {dir.path}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleUseDecryptedDir(dir)}
                            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-medium text-white shadow-sm transition-colors hover:bg-emerald-700"
                          >
                            直接使用此聊天库（跳过读取）
                            <ChevronRight className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Section B: Discovered PC QQ Accounts */}
                <div className="rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-5 shadow-sm">
                  <div className="mb-3.5 flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--qa-accent-soft)] text-[var(--qa-accent)]">
                        <HardDrive className="h-4 w-4" />
                      </div>
                      <div>
                        <h2 className="flex items-center gap-1.5 text-sm font-semibold text-[var(--qa-text)]">
                          发现的本机 PC 版 QQ 账号
                          <InfoTip text="程序会自动查找本机常用的 QQ 数据目录；如果你之前改过 QQ 文件保存位置，点击上方「浏览」选中对应文件夹即可。" />
                        </h2>
                        <p className="text-xs text-[var(--qa-text-muted)]">
                          自动识别电脑上登录过的 QQ 聊天记录与媒体目录
                        </p>
                      </div>
                    </div>
                    <span className="rounded-full bg-[var(--qa-surface-2)] px-2.5 py-0.5 text-xs font-medium text-[var(--qa-text-secondary)]">
                      {discovered?.ntqq_accounts.length ?? 0} 个
                    </span>
                  </div>

                  {discovering && !discovered ? (
                    <div className="h-24 animate-pulse rounded-xl bg-[var(--qa-surface-2)]" />
                  ) : !discovered || discovered.ntqq_accounts.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-[var(--qa-border)] bg-[var(--qa-surface-2)]/50 px-4 py-6 text-center text-xs text-[var(--qa-text-muted)]">
                      未在默认位置自动发现 PC 版 QQ 账号。如果您更改过 QQ 文件保存位置，请在上方填入目录并点击「重新扫描」。
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-3">
                      {discovered.ntqq_accounts.map((acc) => (
                        <div
                          key={acc.nt_db_dir}
                          className="flex flex-col justify-between gap-3 rounded-xl border border-[var(--qa-border)] bg-[var(--qa-surface-2)]/60 p-4 sm:flex-row sm:items-center"
                        >
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-bold text-[var(--qa-text)]">
                                QQ {acc.qq_number || '未知账号'}
                              </span>
                              <span className="rounded-md bg-[var(--qa-accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--qa-accent)]">
                                聊天记录 · {formatBytes(acc.nt_msg_size_bytes)}
                              </span>
                            </div>
                            <div className="space-y-0.5 font-mono text-[11px] text-[var(--qa-text-muted)]">
                              <div className="truncate" title={acc.nt_db_dir}>
                                <span className="text-[var(--qa-text-secondary)]">记录目录:</span>{' '}
                                {acc.nt_db_dir}
                              </div>
                              <div className="truncate" title={acc.nt_data_dir || '未检测到'}>
                                <span className="text-[var(--qa-text-secondary)]">媒体目录:</span>{' '}
                                {acc.nt_data_dir || '未检测到本地媒体目录'}
                              </div>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleSelectAccount(acc)}
                            className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[var(--qa-accent)] px-4 py-2 text-xs font-medium text-white shadow-sm transition-colors hover:bg-[var(--qa-accent-hover)]"
                          >
                            <KeyRound className="h-3.5 w-3.5" />
                            选择并读取此账号
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Section C: Manual Path Collapsible */}
                <div className="rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] shadow-sm">
                  <button
                    type="button"
                    onClick={() => setShowManual((v) => !v)}
                    className="flex w-full items-center justify-between px-5 py-3.5 text-left"
                  >
                    <div className="flex items-center gap-2 text-sm font-semibold text-[var(--qa-text)]">
                      <FolderOpen className="h-4 w-4 text-[var(--qa-text-secondary)]" />
                      手动指定路径（高级选项）
                    </div>
                    {showManual ? (
                      <ChevronUp className="h-4 w-4 text-[var(--qa-text-muted)]" />
                    ) : (
                      <ChevronDown className="h-4 w-4 text-[var(--qa-text-muted)]" />
                    )}
                  </button>

                  {showManual && (
                    <div className="space-y-4 border-t border-[var(--qa-border)] p-5">
                      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                        <div className="space-y-3 rounded-xl border border-[var(--qa-border)] bg-[var(--qa-surface-2)]/50 p-4">
                          <h3 className="text-xs font-semibold text-[var(--qa-text)]">
                            方式一：指定 QQ 原始聊天记录目录
                          </h3>
                          <div className="flex items-center gap-2">
                            <input
                              type="text"
                              value={manualDbDir}
                              onChange={(e) => setManualDbDir(e.target.value)}
                              placeholder="QQ 数据目录完整路径（nt_db）"
                              className="min-w-0 flex-1 rounded-lg border border-[var(--qa-border)] bg-[var(--qa-surface)] px-3 py-2 text-xs text-[var(--qa-text)] placeholder:text-[var(--qa-text-muted)] focus:border-[var(--qa-accent)] focus:outline-none"
                            />
                            <button
                              type="button"
                              disabled={pickingKey !== null}
                              onClick={async () => {
                                const selected = await pickLocal('manualDbDir', {
                                  mode: 'folder',
                                  title: '选择 QQ 原始聊天记录目录',
                                  initialDir: manualDbDir,
                                });
                                if (selected) setManualDbDir(selected);
                              }}
                              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--qa-border)] bg-[var(--qa-surface)] px-2.5 py-2 text-xs font-medium text-[var(--qa-text-secondary)] hover:border-[var(--qa-accent)]/60 hover:text-[var(--qa-accent)] disabled:opacity-60"
                            >
                              {pickingKey === 'manualDbDir' ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <FolderOpen className="h-3.5 w-3.5" />
                              )}
                              浏览...
                            </button>
                          </div>
                          <input
                            type="text"
                            value={manualAccountLabel}
                            onChange={(e) => setManualAccountLabel(e.target.value)}
                            placeholder="账号备注名（可选，如 QQ 号）"
                            className="w-full rounded-lg border border-[var(--qa-border)] bg-[var(--qa-surface)] px-3 py-2 text-xs text-[var(--qa-text)] placeholder:text-[var(--qa-text-muted)] focus:border-[var(--qa-accent)] focus:outline-none"
                          />
                          <button
                            type="button"
                            disabled={!manualDbDir.trim()}
                            onClick={handleManualDecrypt}
                            className="w-full rounded-xl bg-[var(--qa-accent)] px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-[var(--qa-accent-hover)] disabled:opacity-50"
                          >
                            前往读取聊天记录
                          </button>
                        </div>

                        <div className="space-y-3 rounded-xl border border-[var(--qa-border)] bg-[var(--qa-surface-2)]/50 p-4">
                          <h3 className="text-xs font-semibold text-[var(--qa-text)]">
                            方式二：指定已提取好的数据目录（直接选群）
                          </h3>
                          <div className="flex items-center gap-2">
                            <input
                              type="text"
                              value={manualDecryptedDir}
                              onChange={(e) => setManualDecryptedDir(e.target.value)}
                              placeholder="已提取聊天库的文件夹路径"
                              className="min-w-0 flex-1 rounded-lg border border-[var(--qa-border)] bg-[var(--qa-surface)] px-3 py-2 text-xs text-[var(--qa-text)] placeholder:text-[var(--qa-text-muted)] focus:border-[var(--qa-accent)] focus:outline-none"
                            />
                            <button
                              type="button"
                              disabled={pickingKey !== null}
                              onClick={async () => {
                                const selected = await pickLocal('manualDecryptedDir', {
                                  mode: 'folder',
                                  title: '选择已提取好的聊天库文件夹',
                                  initialDir: manualDecryptedDir,
                                });
                                if (selected) setManualDecryptedDir(selected);
                              }}
                              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--qa-border)] bg-[var(--qa-surface)] px-2.5 py-2 text-xs font-medium text-[var(--qa-text-secondary)] hover:border-[var(--qa-accent)]/60 hover:text-[var(--qa-accent)] disabled:opacity-60"
                            >
                              {pickingKey === 'manualDecryptedDir' ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <FolderOpen className="h-3.5 w-3.5" />
                              )}
                              浏览...
                            </button>
                          </div>
                          <div className="flex items-center gap-2">
                            <input
                              type="text"
                              value={manualNtDataDir}
                              onChange={(e) => setManualNtDataDir(e.target.value)}
                              placeholder="可选：对应账号的媒体文件夹路径"
                              className="min-w-0 flex-1 rounded-lg border border-[var(--qa-border)] bg-[var(--qa-surface)] px-3 py-2 text-xs text-[var(--qa-text)] placeholder:text-[var(--qa-text-muted)] focus:border-[var(--qa-accent)] focus:outline-none"
                            />
                            <button
                              type="button"
                              disabled={pickingKey !== null}
                              onClick={async () => {
                                const selected = await pickLocal('manualNtDataDir', {
                                  mode: 'folder',
                                  title: '选择聊天媒体文件夹',
                                  initialDir: manualNtDataDir,
                                });
                                if (selected) setManualNtDataDir(selected);
                              }}
                              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--qa-border)] bg-[var(--qa-surface)] px-2.5 py-2 text-xs font-medium text-[var(--qa-text-secondary)] hover:border-[var(--qa-accent)]/60 hover:text-[var(--qa-accent)] disabled:opacity-60"
                            >
                              {pickingKey === 'manualNtDataDir' ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <FolderOpen className="h-3.5 w-3.5" />
                              )}
                              浏览...
                            </button>
                          </div>
                          <button
                            type="button"
                            disabled={!manualDecryptedDir.trim()}
                            onClick={handleManualUseDecrypted}
                            className="w-full rounded-xl bg-emerald-600 px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-emerald-700 disabled:opacity-50"
                          >
                            直接扫描该目录群聊
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* STEP 2: READ / EXTRACT */}
            {step === 2 && (
              <div className="space-y-4">
                <div className="flex items-start gap-3 rounded-2xl border border-[var(--qa-accent)]/30 bg-[var(--qa-accent-soft)] px-4 py-3.5 text-sm text-[var(--qa-text)]">
                  <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--qa-accent)]" />
                  <p className="text-xs leading-relaxed">
                    请先在电脑上登录并保持 PC 版 QQ 运行，程序仅读取数据，不会改动原 QQ 文件。
                  </p>
                </div>

                <div className="space-y-4 rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-5 shadow-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="flex items-center gap-1.5 text-base font-semibold text-[var(--qa-text)]">
                        正在读取账号 {accountLabel || '自定义目录'} 的聊天记录
                        <InfoTip text="导入前请先在电脑上登录并保持 PC 版 QQ 打开，导入完成后即可正常关闭；全程仅读取，不会改动原聊天记录。" />
                      </h2>
                      <p className="mt-0.5 break-all font-mono text-xs text-[var(--qa-text-muted)]">
                        来源路径：{dbDir}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={isQqJobRunning}
                      onClick={() => {
                        clearQqPoll();
                        setStep(1);
                      }}
                      className="inline-flex items-center gap-1 rounded-xl border border-[var(--qa-border)] px-3 py-1.5 text-xs font-medium text-[var(--qa-text-secondary)] hover:bg-[var(--qa-surface-2)] disabled:opacity-50"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" />
                      返回上一步
                    </button>
                  </div>

                  {decryptJob && (
                    <div className="space-y-2.5 rounded-xl border border-[var(--qa-border)] bg-[var(--qa-surface-2)] p-4">
                      <div className="flex items-center justify-between text-xs">
                        <span className="flex items-center gap-2 font-medium text-[var(--qa-text)]">
                          {decryptJob.status === 'done' ? (
                            <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                          ) : decryptJob.status === 'failed' ? (
                            <AlertCircle className="h-4 w-4 text-rose-500" />
                          ) : (
                            <Loader2 className="h-4 w-4 animate-spin text-[var(--qa-accent)]" />
                          )}
                          {decryptJob.stage || '准备读取中...'}
                        </span>
                        <span className="font-semibold text-[var(--qa-accent)]">
                          {Math.min(100, Math.round(decryptJob.percent || 0))}%
                        </span>
                      </div>
                      <div className="h-2.5 w-full overflow-hidden rounded-full bg-[var(--qa-border)]">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${
                            decryptJob.status === 'failed'
                              ? 'bg-rose-500'
                              : decryptJob.status === 'done'
                              ? 'bg-emerald-500'
                              : 'bg-[var(--qa-accent)]'
                          }`}
                          style={{
                            width: `${Math.min(100, Math.max(4, decryptJob.percent || 0))}%`,
                          }}
                        />
                      </div>
                      {decryptFiles.length > 0 && (
                        <div className="mt-2 space-y-1 border-t border-[var(--qa-border)] pt-2">
                          {decryptFiles.map((f) => (
                            <div
                              key={f.db_name}
                              className="flex items-center justify-between text-xs text-[var(--qa-text-secondary)]"
                            >
                              <span className="font-mono">{f.db_name}</span>
                              <span className={f.ok ? 'text-emerald-500' : 'text-rose-500'}>
                                {f.ok
                                  ? `已完成 (${f.elapsed_sec}s)`
                                  : f.error || '读取失败'}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {decryptError && (
                    <div className="space-y-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4">
                      <div className="flex items-start gap-2 text-xs text-rose-500">
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                        <span className="break-words">{decryptError}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void startDecrypt(dbDir, accountLabel)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--qa-accent)] px-4 py-2 text-xs font-medium text-white hover:bg-[var(--qa-accent-hover)]"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          重新读取
                        </button>
                      </div>
                    </div>
                  )}

                  {!decryptJob && !decryptError && (
                    <button
                      type="button"
                      onClick={() => void startDecrypt(dbDir, accountLabel)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--qa-accent)] px-4 py-2 text-sm font-medium text-white hover:bg-[var(--qa-accent-hover)]"
                    >
                      <Play className="h-4 w-4" />
                      开始读取记录
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* STEP 3: SELECT GROUPS */}
            {step === 3 && (
              <div className="space-y-4">
                <div className="space-y-4 rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-5 shadow-sm">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="flex items-center gap-2 text-base font-semibold text-[var(--qa-text)]">
                        <Users className="h-4 w-4 text-[var(--qa-accent)]" />
                        选择要构建或合并的群聊
                      </h2>
                      <p className="mt-0.5 break-all font-mono text-[11px] text-[var(--qa-text-muted)]">
                        数据源：{decryptedDir}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setStep(1)}
                        className="inline-flex items-center gap-1 rounded-xl border border-[var(--qa-border)] px-3 py-1.5 text-xs font-medium text-[var(--qa-text-secondary)] hover:bg-[var(--qa-surface-2)]"
                      >
                        <ArrowLeft className="h-3.5 w-3.5" />
                        更换数据源
                      </button>
                      <button
                        type="button"
                        disabled={scanningGroups}
                        onClick={() => void loadGroups(decryptedDir)}
                        className="inline-flex items-center gap-1 rounded-xl border border-[var(--qa-border)] px-3 py-1.5 text-xs font-medium text-[var(--qa-text-secondary)] hover:bg-[var(--qa-surface-2)]"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${scanningGroups ? 'animate-spin' : ''}`} />
                        重新扫描
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2.5">
                    <div className="relative min-w-[220px] flex-1">
                      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--qa-text-muted)]" />
                      <input
                        type="text"
                        value={groupQuery}
                        onChange={(e) => setGroupQuery(e.target.value)}
                        placeholder="按群名称或群号搜索..."
                        className="w-full rounded-xl border border-[var(--qa-border)] bg-[var(--qa-surface-2)] py-2 pl-9 pr-3 text-sm text-[var(--qa-text)] placeholder:text-[var(--qa-text-muted)] focus:border-[var(--qa-accent)] focus:outline-none"
                      />
                    </div>
                    <div className="flex items-center gap-2 text-xs">
                      <span className="text-[var(--qa-text-muted)]">
                        已选 <strong className="text-[var(--qa-accent)]">{selectedGroupIds.length}</strong> /{' '}
                        {groups.length} 个群
                      </span>
                      <button
                        type="button"
                        onClick={selectAllFiltered}
                        className="rounded-lg border border-[var(--qa-border)] px-2.5 py-1.5 text-[var(--qa-text-secondary)] hover:bg-[var(--qa-surface-2)]"
                      >
                        全选当前
                      </button>
                      {selectedGroupIds.length > 0 && (
                        <button
                          type="button"
                          onClick={clearSelection}
                          className="rounded-lg border border-[var(--qa-border)] px-2.5 py-1.5 text-[var(--qa-text-secondary)] hover:bg-[var(--qa-surface-2)]"
                        >
                          清空
                        </button>
                      )}
                    </div>
                  </div>

                  {scanningGroups ? (
                    <div className="flex items-center justify-center gap-2 py-12 text-sm text-[var(--qa-text-muted)]">
                      <Loader2 className="h-4 w-4 animate-spin text-[var(--qa-accent)]" />
                      正在扫描群聊消息记录...
                    </div>
                  ) : scanGroupsError ? (
                    <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-500">
                      <AlertCircle className="h-4 w-4 shrink-0" />
                      <span>{scanGroupsError}</span>
                    </div>
                  ) : filteredGroups.length === 0 ? (
                    <div className="py-10 text-center text-sm text-[var(--qa-text-muted)]">
                      {groups.length === 0 ? '该数据目录中未检测到群聊记录' : '没有匹配的群聊'}
                    </div>
                  ) : (
                    <div className="max-h-[380px] divide-y divide-[var(--qa-border)] overflow-y-auto rounded-xl border border-[var(--qa-border)]">
                      {filteredGroups.map((g) => {
                        const checked = selectedGroupIds.includes(g.group_id);
                        const timeSpan =
                          g.first_ts > 0 && g.last_ts > 0
                            ? `${formatDateDay(g.first_ts)} ~ ${formatDateDay(g.last_ts)}`
                            : '时间范围未知';

                        return (
                          <label
                            key={g.group_id}
                            className={`flex cursor-pointer items-center gap-3 px-4 py-3 transition-colors ${
                              checked
                                ? 'bg-[var(--qa-accent-soft)]'
                                : 'hover:bg-[var(--qa-surface-2)]'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleGroupSelection(g.group_id)}
                              className="h-4 w-4 rounded border-[var(--qa-border)] accent-[var(--qa-accent)]"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="truncate text-sm font-semibold text-[var(--qa-text)]">
                                  {g.group_name}
                                </span>
                                <span className="rounded bg-[var(--qa-surface-2)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--qa-text-muted)]">
                                  {g.group_id}
                                </span>
                                {g.already_archived ? (
                                  <span className="rounded-full bg-blue-500/15 px-2 py-0.5 text-[11px] font-medium text-blue-600 dark:text-blue-400">
                                    合并追加 · 已有 {g.existing_total_messages.toLocaleString()} 条
                                  </span>
                                ) : (
                                  <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                                    新建归档
                                  </span>
                                )}
                              </div>
                              <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-0.5 text-xs text-[var(--qa-text-muted)]">
                                <span>
                                  消息{' '}
                                  <strong className="text-[var(--qa-text)]">
                                    {g.msg_count.toLocaleString()}
                                  </strong>{' '}
                                  条
                                </span>
                                <span>活跃成员 {g.sender_count} 人</span>
                                <span>{timeSpan}</span>
                              </div>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-4 rounded-xl border border-[var(--qa-border)] bg-[var(--qa-surface-2)]/60 p-4 md:grid-cols-2">
                    <div>
                      <label className="mb-1 flex items-center gap-1.5 text-xs font-medium text-[var(--qa-text-secondary)]">
                        聊天媒体目录（可选）
                        <InfoTip text="用来同步聊天里的图片、表情包、视频和语音文件；留空也可以只导入纯文字聊天记录。" />
                      </label>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={ntDataDir}
                          onChange={(e) => setNtDataDir(e.target.value)}
                          placeholder="留空则仅导入文字与基础信息"
                          className="min-w-0 flex-1 rounded-lg border border-[var(--qa-border)] bg-[var(--qa-surface)] px-3 py-2 font-mono text-xs text-[var(--qa-text)] placeholder:text-[var(--qa-text-muted)] focus:border-[var(--qa-accent)] focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={pickingKey !== null}
                          onClick={async () => {
                            const selected = await pickLocal('step3NtDataDir', {
                              mode: 'folder',
                              title: '选择聊天媒体文件目录',
                              initialDir: ntDataDir,
                            });
                            if (selected) setNtDataDir(selected);
                          }}
                          className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--qa-border)] bg-[var(--qa-surface)] px-2.5 py-2 text-xs font-medium text-[var(--qa-text-secondary)] hover:border-[var(--qa-accent)]/60 hover:text-[var(--qa-accent)] disabled:opacity-60"
                        >
                          {pickingKey === 'step3NtDataDir' ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <FolderOpen className="h-3.5 w-3.5" />
                          )}
                          浏览...
                        </button>
                      </div>
                    </div>
                    <div>
                      <label className="mb-1 flex items-center gap-1.5 text-xs font-medium text-[var(--qa-text-secondary)]">
                        来源标签（可选）
                        <InfoTip text="用来标记这批记录来自哪台设备（例如「我的电脑」「朋友手机」），多次合并同一个群时更容易区分。" />
                      </label>
                      <input
                        type="text"
                        value={sourceTag}
                        onChange={(e) => setSourceTag(e.target.value)}
                        placeholder="例如：我的电脑 / 备用机"
                        className="w-full rounded-lg border border-[var(--qa-border)] bg-[var(--qa-surface)] px-3 py-2 text-xs text-[var(--qa-text)] placeholder:text-[var(--qa-text-muted)] focus:border-[var(--qa-accent)] focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <p className="text-xs text-[var(--qa-text-muted)]">
                      已存在的归档会自动去重合并，并补充缺失的图片与语音。
                    </p>
                    <button
                      type="button"
                      disabled={selectedGroupIds.length === 0}
                      onClick={() => void startBuild()}
                      className="inline-flex items-center gap-2 rounded-xl bg-[var(--qa-accent)] px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-[var(--qa-accent-hover)] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Layers className="h-4 w-4" />
                      开始构建 / 合并归档 ({selectedGroupIds.length})
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* STEP 4: BUILD PROGRESS & RESULTS */}
            {step === 4 && (
              <div className="space-y-4">
                <div className="space-y-4 rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-5 shadow-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {buildJob?.status === 'done' ? (
                        <CheckCircle2 className="h-5 w-5 text-emerald-500" />
                      ) : buildJob?.status === 'failed' || buildError ? (
                        <AlertCircle className="h-5 w-5 text-rose-500" />
                      ) : (
                        <Loader2 className="h-5 w-5 animate-spin text-[var(--qa-accent)]" />
                      )}
                      <h2 className="text-base font-semibold text-[var(--qa-text)]">
                        {buildJob?.status === 'done'
                          ? '归档构建完成！'
                          : buildJob?.status === 'failed' || buildError
                          ? '归档构建中断'
                          : '正在构建 / 合并群聊归档...'}
                      </h2>
                    </div>
                    {buildJob && (
                      <span className="text-sm font-bold text-[var(--qa-accent)]">
                        {Math.min(100, Math.round(buildJob.percent || 0))}%
                      </span>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-xs text-[var(--qa-text-secondary)]">
                      {buildJob?.stage || '正在准备归档任务...'}
                    </div>
                    <div className="h-2.5 w-full overflow-hidden rounded-full bg-[var(--qa-surface-2)]">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${
                          buildJob?.status === 'failed' || buildError
                            ? 'bg-rose-500'
                            : buildJob?.status === 'done'
                            ? 'bg-emerald-500'
                            : 'bg-[var(--qa-accent)]'
                        }`}
                        style={{
                          width: `${Math.min(100, Math.max(4, buildJob?.percent || 0))}%`,
                        }}
                      />
                    </div>
                  </div>

                  {buildJob && buildJob.logs && buildJob.logs.length > 0 && (
                    <div className="rounded-xl border border-[var(--qa-border)] bg-[var(--qa-surface-2)] p-3">
                      <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-[var(--qa-text-secondary)]">
                        <Terminal className="h-3.5 w-3.5" />
                        处理记录
                      </div>
                      <div className="max-h-36 space-y-1 overflow-y-auto font-mono text-[11px] text-[var(--qa-text-muted)]">
                        {buildJob.logs.map((line, idx) => (
                          <div key={idx}>{line}</div>
                        ))}
                      </div>
                    </div>
                  )}

                  {buildError && (
                    <div className="space-y-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4">
                      <div className="flex items-start gap-2 text-xs text-rose-500">
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                        <span>{buildError}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void startBuild()}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--qa-accent)] px-4 py-2 text-xs font-medium text-white hover:bg-[var(--qa-accent-hover)]"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          重试构建
                        </button>
                        <button
                          type="button"
                          onClick={() => setStep(3)}
                          className="rounded-xl border border-[var(--qa-border)] px-4 py-2 text-xs font-medium text-[var(--qa-text-secondary)] hover:bg-[var(--qa-surface-2)]"
                        >
                          返回选择群聊
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {buildJob?.status === 'done' && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[var(--qa-text)]">
                        <Sparkles className="h-4 w-4 text-[var(--qa-accent)]" />
                        归档报告 ({buildReports.length} 个群聊)
                      </h3>
                      <button
                        type="button"
                        onClick={() => setStep(3)}
                        className="text-xs font-medium text-[var(--qa-accent)] hover:underline"
                      >
                        继续导入其他群聊
                      </button>
                    </div>

                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                      {buildReports.map((rep) => (
                        <div
                          key={rep.group_id}
                          className="flex flex-col justify-between gap-4 rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-5 shadow-sm"
                        >
                          <div>
                            <div className="flex items-center justify-between gap-2">
                              <h4 className="truncate text-base font-bold text-[var(--qa-text)]">
                                {rep.group_name}
                              </h4>
                              <span className="shrink-0 rounded-md bg-[var(--qa-surface-2)] px-2 py-0.5 font-mono text-xs text-[var(--qa-text-muted)]">
                                {rep.group_id}
                              </span>
                            </div>

                            <div className="mt-3 grid grid-cols-3 gap-2">
                              <div className="rounded-xl bg-[var(--qa-surface-2)] p-2.5 text-center">
                                <div className="text-[11px] text-[var(--qa-text-muted)]">新增消息</div>
                                <div className="mt-0.5 text-sm font-bold text-[var(--qa-accent)]">
                                  +{formatCount(rep.inserted_messages)}
                                </div>
                              </div>
                              <div className="rounded-xl bg-[var(--qa-surface-2)] p-2.5 text-center">
                                <div className="text-[11px] text-[var(--qa-text-muted)]">
                                  媒体同步/去重
                                </div>
                                <div className="mt-0.5 text-sm font-bold text-[var(--qa-text)]">
                                  {formatCount(rep.media_copied)} / {formatCount(rep.media_deduped)}
                                </div>
                              </div>
                              <div className="rounded-xl bg-[var(--qa-surface-2)] p-2.5 text-center">
                                <div className="text-[11px] text-[var(--qa-text-muted)]">耗时</div>
                                <div className="mt-0.5 text-sm font-bold text-[var(--qa-text)]">
                                  {rep.elapsed_sec.toFixed(1)}s
                                </div>
                              </div>
                            </div>

                            <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--qa-text-muted)]">
                              <span>扫描 {rep.scanned_rows.toLocaleString()} 条</span>
                              <span>跳过重复 {rep.skipped_duplicates.toLocaleString()}</span>
                              <span>成员 {rep.members_count} 人</span>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => onOpenArchive(String(rep.group_id))}
                            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--qa-accent)] px-4 py-2.5 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-[var(--qa-accent-hover)]"
                          >
                            立即浏览该群归档
                            <ChevronRight className="h-4 w-4" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* ==================================================================== */}
        {/* TAB 2: IMPORT ARCHIVE PACKAGE (.qarchive.zip)                        */}
        {/* ==================================================================== */}
        {subTab === 'import-pkg' && (
          <div className="space-y-5">
            {/* Source Selection Card: Upload OR Local Path */}
            <div className="rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-5 shadow-sm space-y-5">
              <div>
                <h2 className="flex items-center gap-2 text-base font-semibold text-[var(--qa-text)]">
                  <PackageOpen className="h-4 w-4 text-[var(--qa-accent)]" />
                  导入他人的归档包 (.qarchive.zip)
                  <InfoTip text="接收朋友导出的完整群聊归档包，或从另一台电脑迁移归档。如果本地已有同名群，会自动去重并补充缺失消息与媒体。" />
                </h2>
                <p className="mt-1 text-xs text-[var(--qa-text-muted)]">
                  支持拖拽上传归档包，或直接粘贴本机文件路径秒级读取
                </p>
              </div>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {/* Method A: Drag & Drop / File Picker */}
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDraggingFile(true);
                  }}
                  onDragLeave={() => setIsDraggingFile(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDraggingFile(false);
                    const file = e.dataTransfer.files?.[0];
                    if (file) void handleUploadInspectFile(file);
                  }}
                  onClick={() => !inspectingPkg && fileInputRef.current?.click()}
                  className={`flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed p-6 text-center transition-colors ${
                    isDraggingFile
                      ? 'border-[var(--qa-accent)] bg-[var(--qa-accent-soft)]'
                      : 'border-[var(--qa-border)] bg-[var(--qa-surface-2)]/50 hover:border-[var(--qa-accent)]/60'
                  }`}
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".zip,.qarchive.zip"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void handleUploadInspectFile(file);
                      e.target.value = '';
                    }}
                  />
                  <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--qa-accent-soft)] text-[var(--qa-accent)]">
                    {inspectingPkg ? (
                      <Loader2 className="h-5 w-5 animate-spin" />
                    ) : (
                      <Upload className="h-5 w-5" />
                    )}
                  </div>
                  <p className="mt-3 text-sm font-semibold text-[var(--qa-text)]">
                    点击选择或拖拽 `.qarchive.zip` 到此处
                  </p>
                  <p className="mt-1 text-xs text-[var(--qa-text-muted)]">
                    适合中小型归档包直接导入
                  </p>
                </div>

                {/* Method B: Direct Local File Path */}
                <div className="flex flex-col justify-between rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface-2)]/50 p-5 space-y-3">
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-1.5 text-sm font-semibold text-[var(--qa-text)]">
                      <FolderOpen className="h-4 w-4 text-[var(--qa-accent)]" />
                      选择本机归档包文件
                      <InfoTip text="几百 MB 以内的归档包可以直接拖进来上传；超过 1GB 的大包建议点击「浏览」直接选择本机文件，读取更快且不占额外内存。" />
                    </div>
                    <p className="text-xs leading-relaxed text-[var(--qa-text-muted)]">
                      超大归档包（如数 GB 以上）建议点击「浏览」直接选择本机文件，秒级读取。
                    </p>
                  </div>

                  <div className="space-y-2.5">
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={pkgPathInput}
                        onChange={(e) => setPkgPathInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void handleInspectPath();
                        }}
                        placeholder="例如：D:\Downloads\100001_群聊.qarchive.zip"
                        className="min-w-0 flex-1 rounded-xl border border-[var(--qa-border)] bg-[var(--qa-surface)] px-3 py-2 font-mono text-xs text-[var(--qa-text)] placeholder:text-[var(--qa-text-muted)] focus:border-[var(--qa-accent)] focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={pickingKey !== null || inspectingPkg}
                        onClick={async () => {
                          const selected = await pickLocal('pkgFile', {
                            mode: 'file',
                            title: '选择 QArchive 归档包 (.qarchive.zip)',
                            fileFilter: 'qarchive',
                          });
                          if (selected) {
                            setPkgPathInput(selected);
                            void handleInspectPath(selected);
                          }
                        }}
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-[var(--qa-border)] bg-[var(--qa-surface)] px-3.5 py-2 text-xs font-semibold text-[var(--qa-text)] transition-colors hover:border-[var(--qa-accent)]/60 hover:text-[var(--qa-accent)] disabled:opacity-60"
                      >
                        {pickingKey === 'pkgFile' ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <FileArchive className="h-3.5 w-3.5" />
                        )}
                        浏览...
                      </button>
                    </div>
                    <button
                      type="button"
                      disabled={inspectingPkg || !pkgPathInput.trim()}
                      onClick={() => void handleInspectPath()}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--qa-accent)] px-4 py-2 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-[var(--qa-accent-hover)] disabled:opacity-50"
                    >
                      {inspectingPkg ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Search className="h-3.5 w-3.5" />
                      )}
                      {inspectingPkg ? '正在解析归档包...' : '读取归档信息'}
                    </button>
                  </div>
                </div>
              </div>

              {inspectError && (
                <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-500">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{inspectError}</span>
                </div>
              )}
            </div>

            {/* Inspected Package Preview Card */}
            {inspectedPkg && (
              <div className="rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-5 shadow-sm space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <FileArchive className="h-5 w-5 text-[var(--qa-accent)]" />
                      <h3 className="text-base font-bold text-[var(--qa-text)]">
                        {inspectedPkg.group_name}
                      </h3>
                      <span className="rounded-md bg-[var(--qa-surface-2)] px-2 py-0.5 font-mono text-xs text-[var(--qa-text-muted)]">
                        群号 {inspectedPkg.group_id || inspectedPkg.archive_id}
                      </span>
                    </div>
                    <p className="break-all font-mono text-[11px] text-[var(--qa-text-muted)]">
                      {inspectedPkg.file_name} · {formatBytes(inspectedPkg.size_bytes)}
                    </p>
                  </div>

                  {/* Mode Badge */}
                  <div className="flex items-center gap-1.5">
                    {inspectedPkg.mode === 'merge' ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-blue-500/15 px-3 py-1 text-xs font-semibold text-blue-600 dark:text-blue-400">
                        智能去重合并 · 本地已有{' '}
                        {inspectedPkg.existing_total_messages.toLocaleString()} 条
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-3 py-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                        新建群归档
                      </span>
                    )}
                    <InfoTip text="本机还没有该群时会自动新建；如果本机已有该群，会自动跳过重复消息、补齐缺失图片，并保留你原来的备注与自定义头像。" />
                  </div>
                </div>

                {/* Package Stats Grid */}
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-xl bg-[var(--qa-surface-2)] p-3">
                    <div className="text-[11px] text-[var(--qa-text-muted)]">消息总数</div>
                    <div className="mt-0.5 text-base font-bold text-[var(--qa-text)]">
                      {inspectedPkg.total_messages.toLocaleString()}
                    </div>
                  </div>
                  <div className="rounded-xl bg-[var(--qa-surface-2)] p-3">
                    <div className="text-[11px] text-[var(--qa-text-muted)]">群成员数</div>
                    <div className="mt-0.5 text-base font-bold text-[var(--qa-text)]">
                      {inspectedPkg.members_count.toLocaleString()} 人
                    </div>
                  </div>
                  <div className="rounded-xl bg-[var(--qa-surface-2)] p-3">
                    <div className="text-[11px] text-[var(--qa-text-muted)]">媒体文件</div>
                    <div className="mt-0.5 text-base font-bold text-[var(--qa-text)]">
                      {inspectedPkg.media_count.toLocaleString()} 个
                    </div>
                  </div>
                  <div className="rounded-xl bg-[var(--qa-surface-2)] p-3">
                    <div className="text-[11px] text-[var(--qa-text-muted)]">时间跨度</div>
                    <div className="mt-0.5 text-xs font-semibold text-[var(--qa-text)]">
                      {inspectedPkg.first_ts > 0 && inspectedPkg.last_ts > 0
                        ? `${formatDateDay(inspectedPkg.first_ts)} ~ ${formatDateDay(inspectedPkg.last_ts)}`
                        : '未知'}
                    </div>
                  </div>
                </div>

                {/* Start Import Action */}
                {!pkgImportJob && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => void handleExecutePackageImport()}
                      className="inline-flex items-center gap-2 rounded-xl bg-[var(--qa-accent)] px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-[var(--qa-accent-hover)]"
                    >
                      <Play className="h-4 w-4" />
                      {inspectedPkg.mode === 'merge' ? '开始智能去重合并' : '开始导入'}
                    </button>
                  </div>
                )}

                {/* Live Import Progress */}
                {pkgImportJob && (
                  <div className="space-y-3 rounded-xl border border-[var(--qa-border)] bg-[var(--qa-surface-2)] p-4">
                    <div className="flex items-center justify-between text-xs">
                      <span className="flex items-center gap-2 font-semibold text-[var(--qa-text)]">
                        {pkgImportJob.status === 'done' ? (
                          <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                        ) : pkgImportJob.status === 'failed' ? (
                          <AlertCircle className="h-4 w-4 text-rose-500" />
                        ) : (
                          <Loader2 className="h-4 w-4 animate-spin text-[var(--qa-accent)]" />
                        )}
                        {pkgImportJob.stage || '正在导入归档包...'}
                      </span>
                      <span className="font-bold text-[var(--qa-accent)]">
                        {Math.min(100, Math.round(pkgImportJob.percent || 0))}%
                      </span>
                    </div>
                    <div className="h-2.5 w-full overflow-hidden rounded-full bg-[var(--qa-border)]">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${
                          pkgImportJob.status === 'failed'
                            ? 'bg-rose-500'
                            : pkgImportJob.status === 'done'
                            ? 'bg-emerald-500'
                            : 'bg-[var(--qa-accent)]'
                        }`}
                        style={{
                          width: `${Math.min(100, Math.max(4, pkgImportJob.percent || 0))}%`,
                        }}
                      />
                    </div>

                    {pkgImportJob.logs && pkgImportJob.logs.length > 0 && (
                      <div className="max-h-28 space-y-1 overflow-y-auto rounded-lg bg-[var(--qa-surface)] p-2.5 font-mono text-[11px] text-[var(--qa-text-muted)]">
                        {pkgImportJob.logs.map((line, i) => (
                          <div key={i}>{line}</div>
                        ))}
                      </div>
                    )}

                    {pkgImportJob.status === 'done' && (
                      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                        <div className="text-xs text-emerald-600 dark:text-emerald-400">
                          {pkgImportJob.result?.mode === 'merge'
                            ? `合并完成：新增 ${(pkgImportJob.result.inserted_messages ?? 0).toLocaleString()} 条消息，跳过 ${(pkgImportJob.result.skipped_duplicates ?? 0).toLocaleString()} 条重复`
                            : '新归档已就绪，可以立即浏览！'}
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            onOpenArchive(
                              String(pkgImportJob.result?.archive_id || inspectedPkg.archive_id),
                            )
                          }
                          className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--qa-accent)] px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-[var(--qa-accent-hover)]"
                        >
                          立即浏览该归档
                          <ChevronRight className="h-4 w-4" />
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {pkgImportError && !isPkgImporting && (
                  <div className="flex items-center justify-between gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-500">
                    <div className="flex items-center gap-2">
                      <AlertCircle className="h-4 w-4 shrink-0" />
                      <span>{pkgImportError}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleExecutePackageImport()}
                      className="rounded-lg bg-rose-500/15 px-3 py-1 font-medium hover:bg-rose-500/25"
                    >
                      重试
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* ==================================================================== */}
        {/* TAB 3: EXPORT & SHARE ARCHIVE PACKAGE                                */}
        {/* ==================================================================== */}
        {subTab === 'export-pkg' && (
          <div className="space-y-5">
            {/* Create Export Package Card */}
            <div className="rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-5 shadow-sm space-y-4">
              <div>
                <h2 className="flex items-center gap-2 text-base font-semibold text-[var(--qa-text)]">
                  <PackagePlus className="h-4 w-4 text-[var(--qa-accent)]" />
                  打包导出群聊归档
                  <InfoTip text="将选定群聊的全部消息、媒体与成员信息打包成单个 .qarchive.zip 文件，方便发给朋友或在另一台电脑上导入合并。" />
                </h2>
                <p className="mt-1 text-xs text-[var(--qa-text-muted)]">
                  打包过程不影响正常浏览，导出的归档包可直接分享给好友或用于跨电脑迁移
                </p>
              </div>

              {archives.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--qa-border)] bg-[var(--qa-surface-2)]/50 px-4 py-8 text-center text-xs text-[var(--qa-text-muted)]">
                  当前还没有可导出的本地群聊归档，请先在「从本机 QQ 导入」中创建一个归档。
                </div>
              ) : (
                <div className="space-y-4">
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-[var(--qa-text-secondary)]">
                      选择要导出的群聊归档
                    </label>
                    <select
                      value={exportArchiveId}
                      disabled={isExporting}
                      onChange={(e) => setExportArchiveId(e.target.value)}
                      className="w-full rounded-xl border border-[var(--qa-border)] bg-[var(--qa-surface-2)] px-3.5 py-2.5 text-sm font-medium text-[var(--qa-text)] focus:border-[var(--qa-accent)] focus:outline-none"
                    >
                      {archives.map((arch) => (
                        <option key={arch.archive_id} value={arch.archive_id}>
                          {arch.group_name}（{arch.total_messages.toLocaleString()} 条消息 ·{' '}
                          {arch.members_count} 位成员）
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Export Options */}
                  <div className="flex flex-wrap items-center gap-5 rounded-xl border border-[var(--qa-border)] bg-[var(--qa-surface-2)]/50 px-4 py-3">
                    <div className="inline-flex items-center gap-1.5">
                      <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-[var(--qa-text)]">
                        <input
                          type="checkbox"
                          checked={includeBookmarks}
                          disabled={isExporting}
                          onChange={(e) => setIncludeBookmarks(e.target.checked)}
                          className="h-4 w-4 rounded accent-[var(--qa-accent)]"
                        />
                        包含名场面收藏与合集
                      </label>
                      <InfoTip text="勾选后会把你在这个群里收藏的名场面与合集一并打包，对方导入后也能直接看到。" />
                    </div>
                    <div className="inline-flex items-center gap-1.5">
                      <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-[var(--qa-text)]">
                        <input
                          type="checkbox"
                          checked={includeCustomAvatars}
                          disabled={isExporting}
                          onChange={(e) => setIncludeCustomAvatars(e.target.checked)}
                          className="h-4 w-4 rounded accent-[var(--qa-accent)]"
                        />
                        包含手动上传的自定义头像
                      </label>
                      <InfoTip text="勾选后会带上你手动替群友上传的头像；如果只想分享原始记录，可以取消勾选。" />
                    </div>
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={isExporting || !exportArchiveId}
                      onClick={() => void handleStartExport()}
                      className="inline-flex items-center gap-2 rounded-xl bg-[var(--qa-accent)] px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-[var(--qa-accent-hover)] disabled:opacity-50"
                    >
                      {isExporting ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <PackagePlus className="h-4 w-4" />
                      )}
                      {isExporting ? '正在打包导出...' : '打包导出归档'}
                    </button>
                  </div>

                  {/* Live Export Progress */}
                  {exportJob && (
                    <div className="space-y-2 rounded-xl border border-[var(--qa-border)] bg-[var(--qa-surface-2)] p-4">
                      <div className="flex items-center justify-between text-xs">
                        <span className="flex items-center gap-2 font-semibold text-[var(--qa-text)]">
                          {exportJob.status === 'done' ? (
                            <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                          ) : exportJob.status === 'failed' ? (
                            <AlertCircle className="h-4 w-4 text-rose-500" />
                          ) : (
                            <Loader2 className="h-4 w-4 animate-spin text-[var(--qa-accent)]" />
                          )}
                          {exportJob.stage || '正在打包归档...'}
                        </span>
                        <span className="font-bold text-[var(--qa-accent)]">
                          {Math.min(100, Math.round(exportJob.percent || 0))}%
                        </span>
                      </div>
                      <div className="h-2.5 w-full overflow-hidden rounded-full bg-[var(--qa-border)]">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${
                            exportJob.status === 'failed'
                              ? 'bg-rose-500'
                              : exportJob.status === 'done'
                              ? 'bg-emerald-500'
                              : 'bg-[var(--qa-accent)]'
                          }`}
                          style={{
                            width: `${Math.min(100, Math.max(4, exportJob.percent || 0))}%`,
                          }}
                        />
                      </div>
                      {exportJob.status === 'done' && exportJob.result?.file_name && (
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                          <span className="text-emerald-600 dark:text-emerald-400">
                            打包成功：{exportJob.result.file_name} (
                            {formatBytes(exportJob.result.size_bytes ?? 0)})
                          </span>
                          <a
                            href={api.exportDownloadUrl(exportJob.result.file_name)}
                            download={exportJob.result.file_name}
                            className="inline-flex items-center gap-1 rounded-lg bg-[var(--qa-accent)] px-3 py-1 font-medium text-white hover:bg-[var(--qa-accent-hover)]"
                          >
                            <Download className="h-3.5 w-3.5" />
                            立即下载
                          </a>
                        </div>
                      )}
                    </div>
                  )}

                  {exportError && (
                    <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-500">
                      <AlertCircle className="h-4 w-4 shrink-0" />
                      <span>{exportError}</span>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Existing Exported Packages List */}
            <div className="rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-5 shadow-sm space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--qa-accent-soft)] text-[var(--qa-accent)]">
                    <FileArchive className="h-4 w-4" />
                  </div>
                  <div>
                    <h3 className="text-sm font-semibold text-[var(--qa-text)]">已导出的归档包</h3>
                    <p className="text-xs text-[var(--qa-text-muted)]">
                      保存在本地 exports 目录，可直接拷贝或下载发给好友
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={loadingExports}
                  onClick={() => void loadExportsList()}
                  className="inline-flex items-center gap-1 rounded-xl border border-[var(--qa-border)] px-3 py-1.5 text-xs font-medium text-[var(--qa-text-secondary)] hover:bg-[var(--qa-surface-2)]"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingExports ? 'animate-spin' : ''}`} />
                  刷新列表
                </button>
              </div>

              {exportsError && (
                <div className="flex items-center gap-2 rounded-xl bg-rose-500/10 px-3 py-2 text-xs text-rose-500">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{exportsError}</span>
                </div>
              )}

              {loadingExports && exportsList.length === 0 ? (
                <div className="h-24 animate-pulse rounded-xl bg-[var(--qa-surface-2)]" />
              ) : exportsList.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--qa-border)] bg-[var(--qa-surface-2)]/50 px-4 py-8 text-center text-xs text-[var(--qa-text-muted)]">
                  暂无已导出的归档包，点击上方「打包导出归档」即可生成。
                </div>
              ) : (
                <div className="divide-y divide-[var(--qa-border)] rounded-xl border border-[var(--qa-border)]">
                  {exportsList.map((item) => {
                    const isConfirming = confirmDeleteFile === item.file_name;
                    const isDeleting = deletingFile === item.file_name;
                    const isCopied = copiedPath === item.file_path;

                    return (
                      <div
                        key={item.file_name}
                        className="flex flex-col justify-between gap-3 p-4 sm:flex-row sm:items-center"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate text-sm font-semibold text-[var(--qa-text)]">
                              {item.group_name || item.archive_id}
                            </span>
                            <span className="rounded-md bg-[var(--qa-accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--qa-accent)]">
                              {formatBytes(item.size_bytes)}
                            </span>
                            {item.total_messages > 0 && (
                              <span className="text-xs text-[var(--qa-text-muted)]">
                                {item.total_messages.toLocaleString()} 条消息
                              </span>
                            )}
                          </div>
                          <div className="truncate font-mono text-[11px] text-[var(--qa-text-muted)]" title={item.file_path}>
                            {item.file_name}
                          </div>
                          {item.created_at > 0 && (
                            <div className="text-[11px] text-[var(--qa-text-muted)]">
                              导出时间：{formatFullDateTime(item.created_at)}
                            </div>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <a
                            href={api.exportDownloadUrl(item.file_name)}
                            download={item.file_name}
                            className="inline-flex items-center gap-1 rounded-xl bg-[var(--qa-accent)] px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-[var(--qa-accent-hover)]"
                          >
                            <Download className="h-3.5 w-3.5" />
                            下载到本地
                          </a>

                          <button
                            type="button"
                            onClick={() => void handleCopyPath(item.file_path)}
                            className="inline-flex items-center gap-1 rounded-xl border border-[var(--qa-border)] bg-[var(--qa-surface-2)] px-3 py-1.5 text-xs font-medium text-[var(--qa-text-secondary)] hover:text-[var(--qa-text)]"
                          >
                            {isCopied ? (
                              <>
                                <Check className="h-3.5 w-3.5 text-emerald-500" />
                                已复制路径
                              </>
                            ) : (
                              <>
                                <Copy className="h-3.5 w-3.5" />
                                复制本机路径
                              </>
                            )}
                          </button>

                          {isConfirming ? (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                disabled={isDeleting}
                                onClick={() => void handleDeleteExport(item.file_name)}
                                className="rounded-lg bg-rose-500 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-rose-600 disabled:opacity-60"
                              >
                                {isDeleting ? '删除中...' : '确认删除'}
                              </button>
                              <button
                                type="button"
                                disabled={isDeleting}
                                onClick={() => setConfirmDeleteFile(null)}
                                className="rounded-lg border border-[var(--qa-border)] px-2 py-1.5 text-xs text-[var(--qa-text-secondary)]"
                              >
                                取消
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteFile(item.file_name)}
                              className="inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs text-[var(--qa-text-muted)] hover:bg-rose-500/10 hover:text-rose-500"
                              title="删除该导出文件"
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
          </div>
        )}
      </div>
    </div>
  );
};
