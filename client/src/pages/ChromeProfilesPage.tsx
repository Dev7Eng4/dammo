import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  clearChromeProfileMuseRest,
  setChromeProfileMuseRest,
  deleteChromeProfile,
  fetchChromeProfiles,
  openChromeProfile,
  updateChromeProfileLlms,
} from '../api/chromeProfiles';
import { PageHeader, PageShell } from '../components/layout';
import { AddChromeProfileModal } from '../components/chrome-profiles/AddChromeProfileModal';
import { ChromeProfilesTable } from '../components/chrome-profiles/ChromeProfilesTable';
import { ChromeProfilesToolbar } from '../components/chrome-profiles/ChromeProfilesToolbar';
import { DeleteChromeProfileConfirmModal } from '../components/chrome-profiles/DeleteChromeProfileConfirmModal';
import { EditChromeProfileModal } from '../components/chrome-profiles/EditChromeProfileModal';
import { useToast } from '../components/ui';
import { useAbortableEffect } from '../hooks';
import type { ChromeProfile, ChromeProfileLlmField, MuseMediaKind } from '../types/chromeProfile';
import { Globe } from 'lucide-react';

export function ChromeProfilesPage() {
  const { t } = useTranslation('browser');
  const { toast } = useToast();
  const [profiles, setProfiles] = useState<ChromeProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showAddModal, setShowAddModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  /** Ticked in the checkbox column. */
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  /** Names shown in the confirm popup, fixed when it opens so they don't change while it closes. */
  const [confirmNames, setConfirmNames] = useState<string[] | null>(null);
  const [deleting, setDeleting] = useState(false);
  /** Latest LLM save request per profile, so stale responses don't overwrite newer picks. */
  const llmRequestSeq = useRef(new Map<string, number>());

  const selectedProfile = profiles.find((profile) => profile.id === selectedId) ?? null;
  // Clicking a row ticks it, so Delete removes the ticked profiles.
  const deleteTargets = profiles.filter((profile) => checkedIds.has(profile.id));

  /** Row click (the table ticks / unticks it too): the row clicked last is the one Rename / Open use. */
  function handleRowClick(id: string) {
    // `checkedIds` is still the value before this click's toggle.
    const unticking = checkedIds.has(id);
    setSelectedId((current) => (unticking ? (current === id ? null : current) : id));
  }

  function toggleChecked(id: string) {
    setCheckedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAllChecked() {
    const clearing = checkedIds.size === profiles.length;
    setCheckedIds(clearing ? new Set() : new Set(profiles.map((profile) => profile.id)));
    if (clearing) setSelectedId(null);
  }

  useAbortableEffect(
    async (signal) => {
      setLoading(true);
      setError(null);

      try {
        const data = await fetchChromeProfiles({ signal });
        setProfiles(data.items);
        setSelectedId((current) =>
          current && data.items.some((profile) => profile.id === current) ? current : null,
        );
        setCheckedIds((current) => new Set(data.items.filter((profile) => current.has(profile.id)).map((p) => p.id)));
      } catch (err) {
        if (signal.aborted) return;
        setProfiles([]);
        setError(err instanceof Error ? err.message : t('chrome.toast.loadError'));
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    },
    [refreshKey],
  );

  function handleRefresh() {
    setRefreshKey((key) => key + 1);
  }

  function handleAddSuccess() {
    toast.success(t('chrome.toast.created'));
    handleRefresh();
  }

  function handleEditSuccess() {
    toast.success(t('chrome.toast.renamed'));
    handleRefresh();
  }

  async function handleLlmChange(id: string, field: ChromeProfileLlmField, value: string[]) {
    const target = profiles.find((profile) => profile.id === id);
    if (!target) return;

    const applyItem = (item: ChromeProfile) =>
      setProfiles((current) => current.map((profile) => (profile.id === id ? item : profile)));
    const seq = (llmRequestSeq.current.get(id) ?? 0) + 1;
    llmRequestSeq.current.set(id, seq);
    const isLatest = () => llmRequestSeq.current.get(id) === seq;

    // Optimistic update; roll back on failure.
    applyItem({ ...target, [field]: value } as ChromeProfile);

    try {
      const { item } = await updateChromeProfileLlms(id, { [field]: value });
      if (isLatest()) applyItem(item);
    } catch (err) {
      if (isLatest()) applyItem(target);
      toast.error(err instanceof Error ? err.message : t('chrome.toast.llmError'));
    }
  }

  async function handleClearMuseRest(id: string, media: MuseMediaKind) {
    try {
      const { item } = await clearChromeProfileMuseRest(id, media);
      setProfiles((current) => current.map((profile) => (profile.id === id ? item : profile)));
      toast.success(t('chrome.toast.museRestCleared'));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('chrome.toast.museRestError'));
    }
  }

  async function handleSetMuseRest(id: string, media: MuseMediaKind, hours: number) {
    try {
      const { item } = await setChromeProfileMuseRest(id, media, hours);
      setProfiles((current) => current.map((profile) => (profile.id === id ? item : profile)));
      const until = item.museRest?.[media]?.until;
      toast.success(t('chrome.toast.museRestSet', { time: until ? new Date(until).toLocaleString() : '' }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('chrome.toast.museRestSetError'));
    }
  }

  async function handleConfirmDelete() {
    if (deleteTargets.length === 0 || deleting) return;
    const targets = deleteTargets;
    setDeleting(true);
    const deletedIds = new Set<string>();
    let firstError: string | undefined;
    // One at a time: each delete may close a browser and remove a large folder.
    for (const target of targets) {
      try {
        await deleteChromeProfile(target.id);
        deletedIds.add(target.id);
      } catch (err) {
        firstError ??= `${target.name}: ${err instanceof Error ? err.message : t('chrome.toast.deleteError')}`;
      }
    }
    setProfiles((current) => current.filter((profile) => !deletedIds.has(profile.id)));
    setSelectedId((current) => (current && deletedIds.has(current) ? null : current));
    setCheckedIds((current) => new Set([...current].filter((id) => !deletedIds.has(id))));
    setDeleting(false);
    setConfirmNames(null);

    if (deletedIds.size === 1 && targets.length === 1) {
      toast.success(t('chrome.toast.deleted', { name: targets[0]!.name }));
    } else if (deletedIds.size > 0) {
      toast.success(t('chrome.toast.deletedMany', { count: deletedIds.size }));
    }
    if (firstError) toast.error(firstError);
  }

  async function handleOpenProfile() {
    if (!selectedId || opening) return;

    setOpening(true);
    try {
      const { item } = await openChromeProfile(selectedId);
      toast.success(t('chrome.toast.opened', { name: item.name }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('chrome.toast.openError'));
    } finally {
      setOpening(false);
    }
  }

  return (
    <PageShell fullBleed>
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <div className="shrink-0">
          <PageHeader
            title={t('chrome.page.title')}
            subtitle={t('chrome.page.subtitle')}
            icon={Globe}
            className="mb-4"
          />
          <div className="border-b border-border pb-4">
            <ChromeProfilesToolbar
              count={profiles.length}
              loading={loading}
              opening={opening}
              canOpen={selectedId !== null}
              canEdit={selectedId !== null}
              deleteCount={deleteTargets.length}
              deleting={deleting}
              onDeleteProfiles={() => setConfirmNames(deleteTargets.map((profile) => profile.name))}
              onAddProfile={() => setShowAddModal(true)}
              onEditProfile={() => setShowEditModal(true)}
              onOpenProfile={handleOpenProfile}
            />
          </div>
          {error ? <p className="mt-2 text-xs text-danger">{error}</p> : null}
        </div>

        <div className="mt-4 flex min-h-0 flex-1 flex-col overflow-hidden card-surface px-5 pt-3 pb-4">
          <div className="min-h-0 flex-1 overflow-auto">
            <ChromeProfilesTable
              profiles={profiles}
              selectedId={selectedId}
              loading={loading}
              onSelect={handleRowClick}
              onLlmChange={handleLlmChange}
              onClearMuseRest={(id, media) => void handleClearMuseRest(id, media)}
              onSetMuseRest={(id, media, hours) => void handleSetMuseRest(id, media, hours)}
              checkedIds={checkedIds}
              onToggleChecked={toggleChecked}
              onToggleAllChecked={toggleAllChecked}
            />
          </div>
        </div>
      </div>

      <AddChromeProfileModal
        open={showAddModal}
        onClose={() => setShowAddModal(false)}
        onSuccess={handleAddSuccess}
      />

      <EditChromeProfileModal
        open={showEditModal}
        profile={selectedProfile}
        onClose={() => setShowEditModal(false)}
        onSuccess={handleEditSuccess}
      />

      <DeleteChromeProfileConfirmModal
        open={confirmNames !== null}
        names={confirmNames ?? []}
        deleting={deleting}
        onClose={() => setConfirmNames(null)}
        onConfirm={() => void handleConfirmDelete()}
      />
    </PageShell>
  );
}
