import { type ColumnDef } from '@tanstack/react-table';
import { useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  LLM_CONTENT_OPTIONS,
  LLM_IMAGE_OPTIONS,
  LLM_VIDEO_OPTIONS,
  type ChromeProfile,
  type ChromeProfileLlmField,
  type MuseMediaKind,
} from '../../types/chromeProfile';
import { DataTable, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, MultiSelect } from '../ui';

interface ChromeProfilesTableProps {
  profiles: ChromeProfile[];
  selectedId: string | null;
  loading?: boolean;
  onSelect: (id: string) => void;
  onLlmChange: (id: string, field: ChromeProfileLlmField, value: string[]) => void;
  /** End the Muse rest shown under the LLM Image / LLM Video picker. */
  onClearMuseRest: (id: string, media: MuseMediaKind) => void;
  /** Rest the profile for Muse by hand (the account is out of quota but Muse never said so). */
  onSetMuseRest: (id: string, media: MuseMediaKind, hours: number) => void;
  /** Ticked profiles (checkbox column). */
  checkedIds: Set<string>;
  onToggleChecked: (id: string) => void;
  onToggleAllChecked: () => void;
}

const LLM_LABELS: Record<string, string> = {
  chatgpt: 'ChatGPT',
  gemini: 'Gemini',
  claude: 'Claude',
  meta: 'Meta',
  flow: 'Flow',
  muse: 'Muse',
};

/** The Muse media whose rest shows under each LLM column. */
const MUSE_REST_MEDIA: Partial<Record<ChromeProfileLlmField, MuseMediaKind>> = {
  llmImage: 'image',
  llmVideo: 'video',
};

/** Rest lengths offered by "Cho nghỉ", in hours. */
const MUSE_REST_HOUR_CHOICES = [1, 3, 6, 12, 24, 72, 168] as const;

/** "13:35 05/12": the rest usually ends within a day, so time first. */
function formatRestTime(iso: string): string {
  const date = new Date(iso);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())} ${pad(date.getDate())}/${pad(date.getMonth() + 1)}`;
}

const LLM_COLUMNS: {
  field: ChromeProfileLlmField;
  options: readonly string[];
}[] = [
  { field: 'llmContent', options: LLM_CONTENT_OPTIONS },
  { field: 'llmImage', options: LLM_IMAGE_OPTIONS },
  { field: 'llmVideo', options: LLM_VIDEO_OPTIONS },
];

export function ChromeProfilesTable({
  profiles,
  selectedId,
  loading,
  onSelect,
  onLlmChange,
  onClearMuseRest,
  onSetMuseRest,
  checkedIds,
  onToggleChecked,
  onToggleAllChecked,
}: ChromeProfilesTableProps) {
  const { t } = useTranslation('browser');

  // flexRender mounts each cell as a component, so new cell functions on every render would
  // remount cells (and close an open LLM menu). Keep columns stable; read callbacks via a ref.
  const handlersRef = useRef({ onLlmChange, onClearMuseRest, onSetMuseRest });
  handlersRef.current = { onLlmChange, onClearMuseRest, onSetMuseRest };

  const columns = useMemo<ColumnDef<ChromeProfile, unknown>[]>(() => {
    return [
      {
        accessorKey: 'name',
        header: t('chrome.table.col.name'),
        cell: ({ getValue }) => {
          const name = getValue<string>();
          return (
            <span className="block truncate font-medium text-neutral-100" title={name}>
              {name}
            </span>
          );
        },
      },
      ...LLM_COLUMNS.map(({ field, options }): ColumnDef<ChromeProfile, unknown> => ({
        id: field,
        header: t(`chrome.table.col.${field}`),
        cell: ({ row }) => {
          const profile = row.original;
          const media = MUSE_REST_MEDIA[field];
          const rest = media ? profile.museRest?.[media] : undefined;
          // A rest that ran out while the page was open is no longer shown as one.
          const resting = rest && Date.parse(rest.until) > Date.now() ? rest : undefined;
          return (
            // Stop clicks (incl. the portaled menu, which bubbles through React) from selecting the row.
            <div onClick={e => e.stopPropagation()}>
              <MultiSelect
                options={options.map(option => ({
                  value: option,
                  label: LLM_LABELS[option] ?? option,
                }))}
                value={profile[field] ?? []}
                onChange={value => handlersRef.current.onLlmChange(profile.id, field, value)}
                placeholder={t('chrome.table.llmNone')}
                className="w-full"
                triggerClassName="min-h-7 py-1 text-xs"
              />
              {media && resting && (
                <div
                  className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[11px] leading-tight text-amber-400"
                  title={[
                    t('chrome.table.museRestTitle', {
                      kind: t(`chrome.table.museRestKind.${resting.kind}`),
                      time: formatRestTime(resting.until),
                    }),
                    resting.reason,
                  ]
                    .filter(Boolean)
                    .join('\n')}
                >
                  <span>{t('chrome.table.museRest', { time: formatRestTime(resting.until) })}</span>
                  <button
                    type="button"
                    className="shrink-0 rounded px-1 text-amber-300 underline-offset-2 hover:underline"
                    onClick={() => handlersRef.current.onClearMuseRest(profile.id, media)}
                  >
                    {t('chrome.table.museRestClear')}
                  </button>
                </div>
              )}
              {media && !resting && (profile[field] as readonly string[] | undefined)?.includes('muse') && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      className="mt-1 rounded px-1 text-[11px] leading-tight text-muted-foreground underline-offset-2 hover:text-amber-300 hover:underline"
                      title={t('chrome.table.museRestSetTitle')}
                    >
                      {t('chrome.table.museRestSet')} ▾
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    {MUSE_REST_HOUR_CHOICES.map(hours => (
                      <DropdownMenuItem
                        key={hours}
                        onSelect={() => handlersRef.current.onSetMuseRest(profile.id, media, hours)}
                      >
                        {hours < 24
                          ? t('chrome.table.museRestHours', { count: hours })
                          : t('chrome.table.museRestDays', { count: hours / 24 })}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          );
        },
      })),
    ];
  }, [t]);

  return (
    <DataTable
      data={profiles}
      columns={columns}
      getRowId={profile => profile.id}
      loading={loading}
      activeRowId={selectedId}
      onRowClick={profile => onSelect(profile.id)}
      emptyMessage={t('chrome.table.empty')}
      layout="fixed"
      enableRowSelection
      selectedIds={checkedIds}
      onToggleRow={onToggleChecked}
      onToggleAll={onToggleAllChecked}
    />
  );
}
