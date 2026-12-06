import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router-dom'
import { Settings } from 'lucide-react'
import { fetchAppSettings, updateAppSettings } from '../api/appSettings'
import { PageHeader, PageShell } from '../components/layout'
import { Button, Input, PageTabs, Switch, useToast } from '../components/ui'
import { useAbortableEffect } from '../hooks'
import { SETTINGS_TABS, type AppSettings, type SettingsTab } from '../types/appSettings'
import { DEFAULT_AI_SCENE_DENSITY_MAX_SEC } from '../types/youtubeChannel'
import { ProviderDefaultsSection } from '../components/settings/ProviderDefaultsSection'
import { VoiceSettingsSection } from '../components/settings/VoiceSettingsSection'

const DEFAULT_WATERMARK_PROMPT =
  'Xóa watermark (dấu sao) góc phải, giữ nguyên hình ảnh và text. Chỉ trả 1 ảnh duy nhất'

const EMPTY_SETTINGS: AppSettings = {
  enableKenBurns: true,
  kenBurnsOnPrepare: false,
  enableImageTransitions: true,
  chromeBackgroundUseOffscreen: true,
  aiSceneDensityMaxSec: { ...DEFAULT_AI_SCENE_DENSITY_MAX_SEC },
  taskQueueConcurrency: 1,
  verboseVideoLogs: true,
  aiScenePromptConcurrency: 1,
  metaTabsPerProfile: 3,
  museImageProfiles: 5,
  museImageTabsPerProfile: 3,
  museVideoProfiles: 3,
  museVideoTabsPerProfile: 2,
  seedingEmailDays: 5,
  seedingYoutubeDays: 3,
  removeGeminiWatermark: false,
  removeGeminiWatermarkPrompt: DEFAULT_WATERMARK_PROMPT,
  enableUpdateTranscript: true,
  disabledUpdateTranscript: true,
}

function clampMetaTabs(value: unknown, fallback: number): number {
  const parsed = Math.round(Number(value))
  return Number.isFinite(parsed) ? Math.min(5, Math.max(1, parsed)) : fallback
}

function clampRange(value: unknown, max: number, fallback: number): number {
  const parsed = Math.round(Number(value))
  return Number.isFinite(parsed) ? Math.min(max, Math.max(1, parsed)) : fallback
}

type MuseCountKey = 'museImageProfiles' | 'museImageTabsPerProfile' | 'museVideoProfiles' | 'museVideoTabsPerProfile'

const MUSE_MEDIA: Array<{ media: 'image' | 'video'; profilesKey: MuseCountKey; tabsKey: MuseCountKey }> = [
  { media: 'image', profilesKey: 'museImageProfiles', tabsKey: 'museImageTabsPerProfile' },
  { media: 'video', profilesKey: 'museVideoProfiles', tabsKey: 'museVideoTabsPerProfile' },
]

/**
 * Chrome RAM while Muse makes clips, measured on this app (12/2026): about 0.5 GB per open profile plus
 * about 0.55 GB per window making a clip.
 */
function museVideoRamGb(profiles: number, tabs: number): string {
  return (profiles * (0.5 + 0.55 * tabs)).toFixed(1)
}

function clampMuseCounts(source: Partial<AppSettings>): Pick<AppSettings, MuseCountKey> {
  return {
    museImageProfiles: clampRange(source.museImageProfiles, 20, EMPTY_SETTINGS.museImageProfiles),
    museImageTabsPerProfile: clampRange(source.museImageTabsPerProfile, 5, EMPTY_SETTINGS.museImageTabsPerProfile),
    museVideoProfiles: clampRange(source.museVideoProfiles, 20, EMPTY_SETTINGS.museVideoProfiles),
    museVideoTabsPerProfile: clampRange(source.museVideoTabsPerProfile, 5, EMPTY_SETTINGS.museVideoTabsPerProfile),
  }
}

function clampDays(value: unknown, fallback: number): number {
  const parsed = Math.round(Number(value))
  return Number.isFinite(parsed) && parsed >= 1 && parsed <= 365 ? parsed : fallback
}

function SettingSwitch({
  id,
  label,
  description,
  checked,
  onChange,
  disabled,
}: {
  id: string
  label: string
  description?: string
  checked: boolean
  onChange: (next: boolean) => void
  disabled?: boolean
}) {
  return (
    <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-surface-elevated/50 px-4 py-3">
      <div className="min-w-0">
        <label htmlFor={id} className="text-sm font-medium text-foreground">
          {label}
        </label>
        {description ? <p className="mt-0.5 text-xs text-muted-foreground">{description}</p> : null}
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} />
    </div>
  )
}

export function SettingsPage() {
  const { t } = useTranslation('factory')
  const { toast } = useToast()
  // Other pages link to a tab with ?tab= (e.g. the Prompt playground → chrome).
  const [searchParams] = useSearchParams()
  const [activeTab, setActiveTab] = useState<SettingsTab>(() => {
    const requested = searchParams.get('tab')
    return SETTINGS_TABS.includes(requested as SettingsTab) ? (requested as SettingsTab) : 'video-ai'
  })
  const [settings, setSettings] = useState<AppSettings>(EMPTY_SETTINGS)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)

  const tabs: Array<{ id: SettingsTab; label: string }> = [
    { id: 'ai-tools', label: t('settings.tab.aiTools') },
    { id: 'voice', label: t('settings.tab.voice') },
    { id: 'video-ai', label: t('settings.tab.videoAi') },
    { id: 'chrome', label: t('settings.tab.chrome') },
    { id: 'muse', label: t('settings.tab.muse') },
    { id: 'video', label: t('settings.tab.video') },
    { id: 'task-queue', label: t('settings.tab.taskQueue') },
    { id: 'seeding', label: t('settings.tab.seeding') },
  ]

  useAbortableEffect(async (signal) => {
    setLoading(true)
    try {
      const { item } = await fetchAppSettings({ signal })
      if (!signal.aborted) {
        setSettings({
          ...EMPTY_SETTINGS,
          ...item,
          aiSceneDensityMaxSec: {
            ...EMPTY_SETTINGS.aiSceneDensityMaxSec,
            ...item.aiSceneDensityMaxSec,
          },
          aiScenePromptConcurrency: Math.min(
            8,
            Math.max(1, Math.round(Number(item.aiScenePromptConcurrency)) || 1),
          ),
          metaTabsPerProfile: clampMetaTabs(item.metaTabsPerProfile, EMPTY_SETTINGS.metaTabsPerProfile),
          ...clampMuseCounts(item),
          seedingEmailDays: clampDays(item.seedingEmailDays, EMPTY_SETTINGS.seedingEmailDays),
          seedingYoutubeDays: clampDays(item.seedingYoutubeDays, EMPTY_SETTINGS.seedingYoutubeDays),
          removeGeminiWatermarkPrompt:
            item.removeGeminiWatermarkPrompt?.trim() || DEFAULT_WATERMARK_PROMPT,
          enableUpdateTranscript:
            item.enableUpdateTranscript ?? item.disabledUpdateTranscript ?? EMPTY_SETTINGS.enableUpdateTranscript,
          disabledUpdateTranscript:
            item.disabledUpdateTranscript ?? item.enableUpdateTranscript ?? EMPTY_SETTINGS.disabledUpdateTranscript,
        })
      }
    } catch (err) {
      if (!signal.aborted) {
        toast.error(err instanceof Error ? err.message : t('settings.toast.loadError'))
      }
    } finally {
      if (!signal.aborted) setLoading(false)
    }
  }, [refreshKey])

  async function handleSave() {
    setSaving(true)
    try {
      const { item } = await updateAppSettings({
        enableKenBurns: settings.enableKenBurns,
        kenBurnsOnPrepare: settings.kenBurnsOnPrepare,
        enableImageTransitions: settings.enableImageTransitions,
        chromeBackgroundUseOffscreen: settings.chromeBackgroundUseOffscreen,
        aiSceneDensityMaxSec: {
          high: Math.round(Number(settings.aiSceneDensityMaxSec.high)) || DEFAULT_AI_SCENE_DENSITY_MAX_SEC.high,
          medium:
            Math.round(Number(settings.aiSceneDensityMaxSec.medium)) || DEFAULT_AI_SCENE_DENSITY_MAX_SEC.medium,
          low: Math.round(Number(settings.aiSceneDensityMaxSec.low)) || DEFAULT_AI_SCENE_DENSITY_MAX_SEC.low,
        },
        taskQueueConcurrency: Math.min(
          8,
          Math.max(1, Math.round(Number(settings.taskQueueConcurrency)) || 1),
        ),
        verboseVideoLogs: settings.verboseVideoLogs,
        aiScenePromptConcurrency: Math.min(
          8,
          Math.max(1, Math.round(Number(settings.aiScenePromptConcurrency)) || 1),
        ),
        metaTabsPerProfile: clampMetaTabs(settings.metaTabsPerProfile, EMPTY_SETTINGS.metaTabsPerProfile),
        ...clampMuseCounts(settings),
        seedingEmailDays: clampDays(settings.seedingEmailDays, EMPTY_SETTINGS.seedingEmailDays),
        seedingYoutubeDays: clampDays(
          settings.seedingYoutubeDays,
          EMPTY_SETTINGS.seedingYoutubeDays,
        ),
        removeGeminiWatermark: settings.removeGeminiWatermark,
        removeGeminiWatermarkPrompt:
          settings.removeGeminiWatermarkPrompt.trim() || DEFAULT_WATERMARK_PROMPT,
        enableUpdateTranscript: settings.enableUpdateTranscript,
        disabledUpdateTranscript: settings.enableUpdateTranscript,
      })
      setSettings(item)
      toast.success(t('settings.toast.saved'))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('settings.toast.saveError'))
    } finally {
      setSaving(false)
    }
  }

  function setDensity(key: 'high' | 'medium' | 'low', value: string) {
    const parsed = Number(value)
    setSettings((prev) => ({
      ...prev,
      aiSceneDensityMaxSec: {
        ...prev.aiSceneDensityMaxSec,
        [key]: Number.isFinite(parsed) ? parsed : prev.aiSceneDensityMaxSec[key],
      },
    }))
  }

  /** Video tab: back to the 12/20/30s scene-density defaults. Other tabs: reload saved settings. */
  function handleReset() {
    if (activeTab === 'video') {
      setSettings((prev) => ({
        ...prev,
        enableUpdateTranscript: EMPTY_SETTINGS.enableUpdateTranscript,
        disabledUpdateTranscript: EMPTY_SETTINGS.disabledUpdateTranscript,
        aiSceneDensityMaxSec: { ...DEFAULT_AI_SCENE_DENSITY_MAX_SEC },
      }))
      return
    }
    setRefreshKey((k) => k + 1)
  }

  return (
    <PageShell>
      <PageHeader
        title={t('settings.page.title')}
        subtitle={t('settings.page.subtitle')}
        icon={Settings}
      />

      <PageTabs
        variant="pill"
        value={activeTab}
        onValueChange={(value) => setActiveTab(value as SettingsTab)}
        items={tabs}
      />

      {loading ? (
        <div className="card-surface space-y-3 p-5">
          <div className="h-12 animate-pulse rounded-lg bg-muted" />
          <div className="h-12 animate-pulse rounded-lg bg-muted" />
          <div className="h-12 animate-pulse rounded-lg bg-muted" />
        </div>
      ) : (
        <div className="card-surface space-y-6 p-5">
          {activeTab === 'video-ai' ? (
            <section className="space-y-3">
              <p className="text-sm text-muted-foreground">{t('settings.videoAi.hint')}</p>
              <SettingSwitch
                id="enable-ken-burns"
                label={t('settings.kenBurns')}
                description={t('settings.kenBurnsDesc')}
                checked={settings.enableKenBurns}
                onChange={(enableKenBurns) => setSettings((prev) => ({ ...prev, enableKenBurns }))}
                disabled={saving}
              />
              <SettingSwitch
                id="ken-burns-on-prepare"
                label={t('settings.kenBurnsOnPrepare')}
                description={t('settings.kenBurnsOnPrepareDesc')}
                checked={settings.kenBurnsOnPrepare}
                onChange={(kenBurnsOnPrepare) =>
                  setSettings((prev) => ({ ...prev, kenBurnsOnPrepare }))
                }
                disabled={saving}
              />
              <SettingSwitch
                id="enable-image-transitions"
                label={t('settings.transitions')}
                description={t('settings.transitionsDesc')}
                checked={settings.enableImageTransitions}
                onChange={(enableImageTransitions) =>
                  setSettings((prev) => ({ ...prev, enableImageTransitions }))
                }
                disabled={saving}
              />
              <SettingSwitch
                id="remove-gemini-watermark"
                label={t('settings.removeWatermark')}
                description={t('settings.removeWatermarkDesc')}
                checked={settings.removeGeminiWatermark}
                onChange={(removeGeminiWatermark) =>
                  setSettings((prev) => ({ ...prev, removeGeminiWatermark }))
                }
                disabled={saving}
              />
              <div className="space-y-1.5 rounded-lg border border-border bg-surface-elevated/50 px-4 py-3">
                <label
                  htmlFor="remove-gemini-watermark-prompt"
                  className="text-sm font-medium text-foreground"
                >
                  {t('settings.removeWatermarkPrompt')}
                </label>
                <Input
                  id="remove-gemini-watermark-prompt"
                  value={settings.removeGeminiWatermarkPrompt}
                  maxLength={1000}
                  placeholder={DEFAULT_WATERMARK_PROMPT}
                  disabled={saving || !settings.removeGeminiWatermark}
                  onChange={(event) =>
                    setSettings((prev) => ({
                      ...prev,
                      removeGeminiWatermarkPrompt: event.target.value,
                    }))
                  }
                />
              </div>
            </section>
          ) : null}

          {activeTab === 'ai-tools' ? (
            <section className="space-y-3">
              <ProviderDefaultsSection />
            </section>
          ) : null}

          {activeTab === 'voice' ? (
            <section className="space-y-3">
              <VoiceSettingsSection />
            </section>
          ) : null}

          {activeTab === 'chrome' ? (
            <section className="space-y-3">
              <p className="text-sm text-muted-foreground">{t('settings.chrome.hint')}</p>
              <SettingSwitch
                id="chrome-background-offscreen"
                label={t('settings.chromeOffscreen')}
                description={t('settings.chromeOffscreenDesc')}
                checked={settings.chromeBackgroundUseOffscreen}
                onChange={(chromeBackgroundUseOffscreen) =>
                  setSettings((prev) => ({ ...prev, chromeBackgroundUseOffscreen }))
                }
                disabled={saving}
              />
              <label className="block max-w-xs space-y-1.5 rounded-lg border border-border bg-surface-elevated/50 px-4 py-3">
                <span className="text-sm font-medium text-foreground">
                  {t('settings.scenePromptConcurrency')}
                </span>
                <p className="text-xs text-muted-foreground">{t('settings.scenePromptConcurrencyDesc')}</p>
                <Input
                  id="scene-prompt-concurrency"
                  type="number"
                  min={1}
                  max={8}
                  className="h-10"
                  disabled={saving}
                  value={settings.aiScenePromptConcurrency}
                  onChange={(e) => {
                    const parsed = Number(e.target.value)
                    setSettings((prev) => ({
                      ...prev,
                      aiScenePromptConcurrency: Number.isFinite(parsed)
                        ? parsed
                        : prev.aiScenePromptConcurrency,
                    }))
                  }}
                />
              </label>
              <label className="block max-w-xs space-y-1.5 rounded-lg border border-border bg-surface-elevated/50 px-4 py-3">
                <span className="text-sm font-medium text-foreground">
                  {t('settings.metaTabsPerProfile')}
                </span>
                <p className="text-xs text-muted-foreground">{t('settings.metaTabsPerProfileDesc')}</p>
                <Input
                  id="meta-tabs-per-profile"
                  type="number"
                  min={1}
                  max={5}
                  className="h-10"
                  disabled={saving}
                  value={settings.metaTabsPerProfile}
                  onChange={(e) => {
                    const parsed = Number(e.target.value)
                    setSettings((prev) => ({
                      ...prev,
                      metaTabsPerProfile: Number.isFinite(parsed) ? parsed : prev.metaTabsPerProfile,
                    }))
                  }}
                />
              </label>
            </section>
          ) : null}

          {activeTab === 'muse' ? (
            <section className="space-y-3">
              <p className="text-sm text-muted-foreground">{t('settings.muse.hint')}</p>
              {MUSE_MEDIA.map(({ media, profilesKey, tabsKey }) => {
                const profiles = clampRange(settings[profilesKey], 20, 1)
                const tabs = clampRange(settings[tabsKey], 5, 1)
                return (
                  <div
                    key={media}
                    className="space-y-3 rounded-lg border border-border bg-surface-elevated/50 px-4 py-3"
                  >
                    <div>
                      <h3 className="text-sm font-semibold text-foreground">{t(`settings.muse.${media}.title`)}</h3>
                      <p className="mt-0.5 text-xs text-muted-foreground">{t(`settings.muse.${media}.desc`)}</p>
                    </div>
                    <div className="grid max-w-xl grid-cols-1 gap-3 sm:grid-cols-2">
                      <label className="block space-y-1.5">
                        <span className="text-xs font-medium text-foreground">{t('settings.muse.profiles')}</span>
                        <Input
                          id={`muse-${media}-profiles`}
                          type="number"
                          min={1}
                          max={20}
                          className="h-10"
                          disabled={saving}
                          value={settings[profilesKey]}
                          onChange={(e) => {
                            const parsed = Number(e.target.value)
                            setSettings((prev) => ({
                              ...prev,
                              [profilesKey]: Number.isFinite(parsed) ? parsed : prev[profilesKey],
                            }))
                          }}
                        />
                      </label>
                      <label className="block space-y-1.5">
                        <span className="text-xs font-medium text-foreground">{t('settings.muse.tabs')}</span>
                        <Input
                          id={`muse-${media}-tabs`}
                          type="number"
                          min={1}
                          max={5}
                          className="h-10"
                          disabled={saving}
                          value={settings[tabsKey]}
                          onChange={(e) => {
                            const parsed = Number(e.target.value)
                            setSettings((prev) => ({
                              ...prev,
                              [tabsKey]: Number.isFinite(parsed) ? parsed : prev[tabsKey],
                            }))
                          }}
                        />
                      </label>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {t('settings.muse.total', { count: profiles * tabs, profiles, tabs })}
                      {media === 'video'
                        ? ` ${t('settings.muse.ramEstimate', { gb: museVideoRamGb(profiles, tabs) })}`
                        : null}
                    </p>
                  </div>
                )
              })}
            </section>
          ) : null}

          {activeTab === 'video' ? (
            <section className="space-y-3">
              <SettingSwitch
                id="enable-update-transcript"
                label={t('settings.enableUpdateTranscript')}
                description={t('settings.enableUpdateTranscriptDesc')}
                checked={settings.enableUpdateTranscript}
                onChange={(enableUpdateTranscript) =>
                  setSettings((prev) => ({
                    ...prev,
                    enableUpdateTranscript,
                    disabledUpdateTranscript: enableUpdateTranscript,
                  }))
                }
                disabled={saving}
              />
              <p className="text-sm text-muted-foreground">{t('settings.sceneDensity')}</p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-muted-foreground">
                    {t('settings.sceneStart')}
                  </span>
                  <Input
                    type="number"
                    min={1}
                    max={300}
                    className="h-10"
                    disabled={saving}
                    value={settings.aiSceneDensityMaxSec.high}
                    onChange={(e) => setDensity('high', e.target.value)}
                  />
                </label>
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-muted-foreground">
                    {t('settings.sceneMiddle')}
                  </span>
                  <Input
                    type="number"
                    min={1}
                    max={300}
                    className="h-10"
                    disabled={saving}
                    value={settings.aiSceneDensityMaxSec.medium}
                    onChange={(e) => setDensity('medium', e.target.value)}
                  />
                </label>
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-muted-foreground">
                    {t('settings.sceneEnd')}
                  </span>
                  <Input
                    type="number"
                    min={1}
                    max={300}
                    className="h-10"
                    disabled={saving}
                    value={settings.aiSceneDensityMaxSec.low}
                    onChange={(e) => setDensity('low', e.target.value)}
                  />
                </label>
              </div>
            </section>
          ) : null}

          {activeTab === 'task-queue' ? (
            <section className="space-y-3">
              <p className="text-sm text-muted-foreground">{t('settings.concurrencyHint')}</p>
              <label className="block max-w-xs space-y-1.5">
                <span className="text-xs font-medium text-muted-foreground">
                  {t('settings.concurrency')}
                </span>
                <Input
                  type="number"
                  min={1}
                  max={8}
                  className="h-10"
                  disabled={saving}
                  value={settings.taskQueueConcurrency}
                  onChange={(e) => {
                    const parsed = Number(e.target.value)
                    setSettings((prev) => ({
                      ...prev,
                      taskQueueConcurrency: Number.isFinite(parsed)
                        ? parsed
                        : prev.taskQueueConcurrency,
                    }))
                  }}
                />
              </label>
              <SettingSwitch
                id="verbose-video-logs"
                label={t('settings.verboseLogs')}
                description={t('settings.verboseLogsDesc')}
                checked={settings.verboseVideoLogs}
                onChange={(verboseVideoLogs) =>
                  setSettings((prev) => ({ ...prev, verboseVideoLogs }))
                }
                disabled={saving}
              />
            </section>
          ) : null}

          {activeTab === 'seeding' ? (
            <section className="space-y-3">
              <p className="text-sm text-muted-foreground">{t('settings.seedingHint')}</p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block space-y-1.5 rounded-lg border border-border bg-surface-elevated/50 px-4 py-3">
                  <span className="text-sm font-medium text-foreground">
                    {t('settings.seedingEmailDays')}
                  </span>
                  <Input
                    type="number"
                    min={1}
                    max={365}
                    className="h-10"
                    disabled={saving}
                    value={settings.seedingEmailDays}
                    onChange={(e) => {
                      const parsed = Number(e.target.value)
                      setSettings((prev) => ({
                        ...prev,
                        seedingEmailDays: Number.isFinite(parsed) ? parsed : prev.seedingEmailDays,
                      }))
                    }}
                  />
                </label>
                <label className="block space-y-1.5 rounded-lg border border-border bg-surface-elevated/50 px-4 py-3">
                  <span className="text-sm font-medium text-foreground">
                    {t('settings.seedingYoutubeDays')}
                  </span>
                  <Input
                    type="number"
                    min={1}
                    max={365}
                    className="h-10"
                    disabled={saving}
                    value={settings.seedingYoutubeDays}
                    onChange={(e) => {
                      const parsed = Number(e.target.value)
                      setSettings((prev) => ({
                        ...prev,
                        seedingYoutubeDays: Number.isFinite(parsed)
                          ? parsed
                          : prev.seedingYoutubeDays,
                      }))
                    }}
                  />
                </label>
              </div>
            </section>
          ) : null}

          {activeTab === 'ai-tools' || activeTab === 'voice' ? null : (
          <div className="flex items-center gap-3 border-t border-border pt-4">
            <Button type="button" onClick={handleSave} disabled={saving || loading}>
              {saving ? t('settings.saving') : t('settings.save')}
            </Button>
            <Button
              type="button"
              variant="outlined"
              disabled={saving || loading}
              onClick={handleReset}
            >
              {t('settings.reset')}
            </Button>
          </div>
          )}
        </div>
      )}
    </PageShell>
  )
}
