import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Loader2, RefreshCw } from 'lucide-react';
import { api } from './api/client';
import { MediaLightbox } from './components/common/MediaLightbox';
import { Sidebar } from './components/layout/Sidebar';
import type {
  ArchiveSummary,
  GalleryPreset,
  JumpTarget,
  LightboxMedia,
  NavTab,
  SearchPreset,
  WizardSubTab,
} from './types/api';
import { AnalyticsView } from './views/analytics';
import { BookmarksView } from './views/bookmarks';
import { GalleryView } from './views/gallery';
import { MemberDossierDrawer, MembersView } from './views/members';
import { SearchView } from './views/search';
import { TimelineView } from './views/timeline';
import { ImportWizardView } from './views/wizard';

const THEME_STORAGE_KEY = 'qa-theme';
const LAST_ARCHIVE_STORAGE_KEY = 'qa-last-archive';

const RETURN_LABELS: Partial<Record<NavTab, string>> = {
  search: '返回搜索结果',
  gallery: '返回媒体画廊',
  analytics: '返回数据时光机',
  bookmarks: '返回名场面收藏',
  members: '返回群友名录',
};

function getInitialTheme(): 'light' | 'dark' {
  if (typeof window === 'undefined') return 'light';
  const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
  if (saved === 'dark' || saved === 'light') return saved;
  return document.documentElement.classList.contains('dark') ? 'dark' : 'light';
}

export const App: React.FC = () => {
  const [theme, setTheme] = useState<'light' | 'dark'>(getInitialTheme);
  const [archives, setArchives] = useState<ArchiveSummary[]>([]);
  const [loadingArchives, setLoadingArchives] = useState(true);
  const [archivesError, setArchivesError] = useState<string | null>(null);

  const [selectedArchiveId, setSelectedArchiveId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<NavTab>('timeline');

  // Keep Search & Gallery mounted per archive so returning from Timeline preserves results & scroll
  const [visitedTabs, setVisitedTabs] = useState<{ search: boolean; gallery: boolean }>({
    search: false,
    gallery: false,
  });

  // Return breadcrumb when jumping to Timeline from another module
  const [returnOrigin, setReturnOrigin] = useState<{ tab: NavTab; label: string } | null>(null);

  // Cross-module navigation presets
  const [jumpTarget, setJumpTarget] = useState<JumpTarget | null>(null);
  const [searchInitialSenderUin, setSearchInitialSenderUin] = useState<number | null>(null);
  const [searchPreset, setSearchPreset] = useState<SearchPreset | null>(null);
  const [galleryPreset, setGalleryPreset] = useState<GalleryPreset | null>(null);
  const [wizardSubTab, setWizardSubTab] = useState<WizardSubTab>('qq');
  const [wizardSubTabNonce, setWizardSubTabNonce] = useState(0);

  const [drawerMemberUin, setDrawerMemberUin] = useState<number | null>(null);
  const [lightboxMedia, setLightboxMedia] = useState<LightboxMedia | null>(null);
  const [avatarVersion, setAvatarVersion] = useState(1);

  const nonceRef = useRef(1);
  const nextNonce = () => {
    nonceRef.current += 1;
    return nonceRef.current;
  };

  // Track latest activeTab in a ref for callbacks invoked from overlays/drawers
  const activeTabRef = useRef<NavTab>(activeTab);
  activeTabRef.current = activeTab;

  // Mark Search & Gallery as visited when activated
  useEffect(() => {
    if (activeTab === 'search') {
      setVisitedTabs((prev) => (prev.search ? prev : { ...prev, search: true }));
    } else if (activeTab === 'gallery') {
      setVisitedTabs((prev) => (prev.gallery ? prev : { ...prev, gallery: true }));
    }
  }, [activeTab]);

  // Sync dark mode class and persist preference
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage errors
    }
  }, [theme]);

  const loadArchives = useCallback(async (preferredArchiveId?: string) => {
    setLoadingArchives(true);
    setArchivesError(null);
    try {
      const list = await api.listArchives();
      setArchives(list);

      if (list.length === 0) {
        setSelectedArchiveId(null);
        setActiveTab('wizard');
        return;
      }

      setSelectedArchiveId((prev) => {
        if (preferredArchiveId && list.some((a) => a.archive_id === preferredArchiveId)) {
          return preferredArchiveId;
        }
        if (prev && list.some((a) => a.archive_id === prev)) {
          return prev;
        }
        try {
          const saved = window.localStorage.getItem(LAST_ARCHIVE_STORAGE_KEY);
          if (saved && list.some((a) => a.archive_id === saved)) {
            return saved;
          }
        } catch {
          // Ignore storage errors
        }
        return list[0].archive_id;
      });
    } catch (err) {
      setArchivesError(err instanceof Error ? err.message : '无法连接到本地 QArchive 服务');
    } finally {
      setLoadingArchives(false);
    }
  }, []);

  useEffect(() => {
    void loadArchives();
  }, [loadArchives]);

  const selectedArchive = useMemo(
    () => archives.find((a) => a.archive_id === selectedArchiveId) || null,
    [archives, selectedArchiveId],
  );

  const handleSelectArchive = useCallback((archiveId: string) => {
    setSelectedArchiveId(archiveId);
    setVisitedTabs({ search: false, gallery: false });
    setReturnOrigin(null);
    setJumpTarget(null);
    setDrawerMemberUin(null);
    setSearchInitialSenderUin(null);
    setSearchPreset(null);
    setGalleryPreset(null);
    setLightboxMedia(null);
    try {
      window.localStorage.setItem(LAST_ARCHIVE_STORAGE_KEY, archiveId);
    } catch {
      // Ignore storage errors
    }
  }, []);

  const handleSelectTab = useCallback((tab: NavTab) => {
    setReturnOrigin(null);
    setJumpTarget(null);
    setActiveTab(tab);
  }, []);

  const handleToggleTheme = useCallback(() => {
    setTheme((t) => (t === 'dark' ? 'light' : 'dark'));
  }, []);

  const recordReturnOrigin = useCallback(() => {
    const originTab = activeTabRef.current;
    const label = RETURN_LABELS[originTab];
    if (originTab !== 'timeline' && label) {
      setReturnOrigin({ tab: originTab, label });
    } else if (originTab === 'timeline') {
      // Stay in timeline without overwriting existing origin
    } else {
      setReturnOrigin(null);
    }
  }, []);

  const handleJumpToMessage = useCallback(
    (msgId: number) => {
      recordReturnOrigin();
      setDrawerMemberUin(null);
      setLightboxMedia(null);
      setJumpTarget({ msgId, nonce: nextNonce() });
      setActiveTab('timeline');
    },
    [recordReturnOrigin],
  );

  const handleJumpToDate = useCallback(
    (dateDay: string) => {
      recordReturnOrigin();
      setDrawerMemberUin(null);
      setLightboxMedia(null);
      setJumpTarget({ dateDay, nonce: nextNonce() });
      setActiveTab('timeline');
    },
    [recordReturnOrigin],
  );

  const handleReturnFromTimeline = useCallback(() => {
    if (!returnOrigin) return;
    const dest = returnOrigin.tab;
    setReturnOrigin(null);
    setActiveTab(dest);
  }, [returnOrigin]);

  const handleQuickSearch = useCallback(() => {
    setReturnOrigin(null);
    setActiveTab('search');
  }, []);

  const handleQuickGallery = useCallback(() => {
    setReturnOrigin(null);
    setActiveTab('gallery');
  }, []);

  const handleOpenMember = useCallback((uin: number) => {
    if (!uin || uin <= 0) return;
    setDrawerMemberUin(uin);
  }, []);

  const handleJumpToSearch = useCallback((preset: Omit<SearchPreset, 'nonce'>) => {
    setDrawerMemberUin(null);
    setReturnOrigin(null);
    setSearchInitialSenderUin(null);
    setSearchPreset({ ...preset, nonce: nextNonce() });
    setVisitedTabs((prev) => (prev.search ? prev : { ...prev, search: true }));
    setActiveTab('search');
  }, []);

  const handleSearchByMember = useCallback(
    (uin: number) => {
      handleJumpToSearch({ senderUins: [uin] });
    },
    [handleJumpToSearch],
  );

  const handleSearchPair = useCallback(
    (uinA: number, uinB: number) => {
      handleJumpToSearch({ senderUins: [uinA, uinB] });
    },
    [handleJumpToSearch],
  );

  const handleConsumeInitialSender = useCallback(() => {
    setSearchInitialSenderUin(null);
  }, []);

  const handleConsumeSearchPreset = useCallback(() => {
    setSearchPreset(null);
  }, []);

  const handleOpenMemberGallery = useCallback((uin: number) => {
    setDrawerMemberUin(null);
    setReturnOrigin(null);
    setGalleryPreset({ senderUin: uin, nonce: nextNonce() });
    setVisitedTabs((prev) => (prev.gallery ? prev : { ...prev, gallery: true }));
    setActiveTab('gallery');
  }, []);

  const handleConsumeGalleryPreset = useCallback(() => {
    setGalleryPreset(null);
  }, []);

  const handleOpenImportQQ = useCallback(() => {
    setReturnOrigin(null);
    setWizardSubTab('qq');
    setWizardSubTabNonce(nextNonce());
    setActiveTab('wizard');
  }, []);

  const handleExportCurrent = useCallback(() => {
    setReturnOrigin(null);
    setWizardSubTab('export-pkg');
    setWizardSubTabNonce(nextNonce());
    setActiveTab('wizard');
  }, []);

  const handleAvatarsUpdated = useCallback(() => {
    setAvatarVersion((v) => v + 1);
  }, []);

  const handleArchivesChanged = useCallback(async () => {
    await loadArchives();
  }, [loadArchives]);

  const handleDeleteArchive = useCallback(
    async (archiveId: string) => {
      await api.deleteArchive(archiveId);
      if (selectedArchiveId === archiveId) {
        setVisitedTabs({ search: false, gallery: false });
        setReturnOrigin(null);
        setJumpTarget(null);
        setDrawerMemberUin(null);
        setSearchPreset(null);
        setGalleryPreset(null);
        setLightboxMedia(null);
      }
      await loadArchives();
    },
    [selectedArchiveId, loadArchives],
  );

  const handleOpenArchive = useCallback(
    (archiveId: string) => {
      setSelectedArchiveId(archiveId);
      setVisitedTabs({ search: false, gallery: false });
      setReturnOrigin(null);
      setJumpTarget(null);
      setDrawerMemberUin(null);
      setActiveTab('timeline');
      try {
        window.localStorage.setItem(LAST_ARCHIVE_STORAGE_KEY, archiveId);
      } catch {
        // Ignore storage errors
      }
      void loadArchives(archiveId);
    },
    [loadArchives],
  );

  const renderActiveSingleView = () => {
    if (activeTab === 'wizard') {
      return (
        <ImportWizardView
          archives={archives}
          activeArchiveId={selectedArchiveId}
          initialSubTab={wizardSubTab}
          subTabNonce={wizardSubTabNonce}
          onArchivesChanged={handleArchivesChanged}
          onOpenArchive={handleOpenArchive}
        />
      );
    }

    if (loadingArchives && !selectedArchive) {
      return (
        <div className="h-full flex flex-col items-center justify-center gap-3 text-[var(--qa-text-secondary)]">
          <Loader2 className="w-7 h-7 animate-spin text-[var(--qa-accent)]" />
          <p className="text-sm">正在加载本地群聊档案...</p>
        </div>
      );
    }

    if (archivesError && !selectedArchive) {
      return (
        <div className="h-full flex flex-col items-center justify-center p-6 text-center">
          <div className="max-w-md w-full rounded-2xl bg-[var(--qa-surface)] border border-[var(--qa-border)] p-6 space-y-4">
            <AlertCircle className="w-10 h-10 text-red-500 mx-auto" />
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-[var(--qa-text)]">
                无法连接到 QArchive 本地服务
              </h2>
              <p className="text-xs text-[var(--qa-text-secondary)] break-words">
                {archivesError}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadArchives()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium bg-[var(--qa-accent)] hover:bg-[var(--qa-accent-hover)] text-white transition-colors"
            >
              <RefreshCw className="w-4 h-4" />
              重新连接
            </button>
          </div>
        </div>
      );
    }

    if (!selectedArchive) {
      return (
        <ImportWizardView
          archives={archives}
          activeArchiveId={selectedArchiveId}
          initialSubTab={wizardSubTab}
          subTabNonce={wizardSubTabNonce}
          onArchivesChanged={handleArchivesChanged}
          onOpenArchive={handleOpenArchive}
        />
      );
    }

    switch (activeTab) {
      case 'timeline':
        return (
          <TimelineView
            key={selectedArchive.archive_id}
            archiveId={selectedArchive.archive_id}
            archive={selectedArchive}
            jumpTarget={jumpTarget}
            returnLabel={returnOrigin?.label ?? null}
            onReturn={returnOrigin ? handleReturnFromTimeline : undefined}
            onQuickSearch={handleQuickSearch}
            onQuickGallery={handleQuickGallery}
            onOpenMember={handleOpenMember}
            onOpenLightbox={setLightboxMedia}
            avatarVersion={avatarVersion}
          />
        );
      case 'members':
        return (
          <MembersView
            key={selectedArchive.archive_id}
            archiveId={selectedArchive.archive_id}
            onOpenMember={handleOpenMember}
            onSearchByMember={handleSearchByMember}
            onOpenMemberGallery={handleOpenMemberGallery}
            avatarVersion={avatarVersion}
            onAvatarsUpdated={handleAvatarsUpdated}
          />
        );
      case 'analytics':
        return (
          <AnalyticsView
            key={selectedArchive.archive_id}
            archiveId={selectedArchive.archive_id}
            onJumpToDate={handleJumpToDate}
            onOpenMember={handleOpenMember}
            onJumpToSearch={handleJumpToSearch}
            onOpenMemberGallery={handleOpenMemberGallery}
          />
        );
      case 'bookmarks':
        return (
          <BookmarksView
            key={selectedArchive.archive_id}
            archiveId={selectedArchive.archive_id}
            onJumpToMessage={handleJumpToMessage}
          />
        );
      case 'search':
      case 'gallery':
        return null;
      default:
        return null;
    }
  };

  const mountSearch = Boolean(selectedArchive && (visitedTabs.search || activeTab === 'search'));
  const mountGallery = Boolean(selectedArchive && (visitedTabs.gallery || activeTab === 'gallery'));

  return (
    <div className="h-screen w-screen overflow-hidden flex bg-[var(--qa-bg)] text-[var(--qa-text)]">
      <Sidebar
        archives={archives}
        selectedArchiveId={selectedArchiveId}
        onSelectArchive={handleSelectArchive}
        onDeleteArchive={handleDeleteArchive}
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        onImportNewGroup={handleOpenImportQQ}
        onExportCurrent={selectedArchive ? handleExportCurrent : undefined}
        theme={theme}
        onToggleTheme={handleToggleTheme}
      />

      <main className="flex-1 min-w-0 h-full overflow-hidden relative bg-[var(--qa-bg)]">
        {mountSearch && selectedArchive && (
          <div className={activeTab === 'search' ? 'h-full' : 'hidden'}>
            <SearchView
              key={selectedArchive.archive_id}
              archiveId={selectedArchive.archive_id}
              initialSenderUin={searchInitialSenderUin}
              onConsumeInitialSender={handleConsumeInitialSender}
              searchPreset={searchPreset}
              onConsumePreset={handleConsumeSearchPreset}
              onJumpToMessage={handleJumpToMessage}
              onOpenMember={handleOpenMember}
              onOpenLightbox={setLightboxMedia}
            />
          </div>
        )}

        {mountGallery && selectedArchive && (
          <div className={activeTab === 'gallery' ? 'h-full' : 'hidden'}>
            <GalleryView
              key={selectedArchive.archive_id}
              archiveId={selectedArchive.archive_id}
              galleryPreset={galleryPreset}
              onConsumePreset={handleConsumeGalleryPreset}
              onJumpToMessage={handleJumpToMessage}
              onOpenMember={handleOpenMember}
              onOpenLightbox={setLightboxMedia}
            />
          </div>
        )}

        {activeTab !== 'search' && activeTab !== 'gallery' && renderActiveSingleView()}
      </main>

      {selectedArchive && (
        <MemberDossierDrawer
          archiveId={selectedArchive.archive_id}
          uin={drawerMemberUin}
          onClose={() => setDrawerMemberUin(null)}
          onSelectMember={handleOpenMember}
          onSearchByMember={handleSearchByMember}
          onOpenMemberGallery={handleOpenMemberGallery}
          onSearchPair={handleSearchPair}
          onJumpToDate={handleJumpToDate}
          onOpenLightbox={setLightboxMedia}
          onAvatarsUpdated={handleAvatarsUpdated}
        />
      )}

      <MediaLightbox
        media={lightboxMedia}
        onClose={() => setLightboxMedia(null)}
        onJumpToMessage={handleJumpToMessage}
      />
    </div>
  );
};

export default App;
