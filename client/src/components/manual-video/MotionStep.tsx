import { ArrowUp, Clapperboard, Copy, Film, ImageIcon, LocateFixed, Replace, Undo2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ManualMotionMode, ManualSceneItem } from '../../api/manualVideo'
import type { MediaBrowserProvider } from '../../types/prompt'
import { fetchPromptSettings } from '../../api/prompts'
import { useAbortableEffect } from '../../hooks'
import { cn } from '../../lib/cn'
import { Button, useToast } from '../ui'
import { CLIP_MAX_SEC, clipWindowSec, planScheduledClips, toSec } from './clipSchedule'

/** Same values as the server: intro window, longest Flow / Muse clip. */
const INTRO_SEC = 60
const CLIP_SEC = CLIP_MAX_SEC

function shortTime(srt: string): string {
  return srt.replace(/^00:/, '').replace(/,\d+$/, '')
}

export interface MotionStepProps {
  /** Loads the scene list (manual project or channel video). */
  loadScenes: (signal: AbortSignal) => Promise<ManualSceneItem[]>
  imageUrl: (scene: ManualSceneItem) => string
  clipUrl: (scene: ManualSceneItem) => string
  /** Changes whenever the project changes, so the list reloads. */
  reloadKey: string
  motionDefault: ManualMotionMode | 'none'
  /** True while clips are being made on this project. */
  working: boolean
  disabled: boolean
  onGenerate: (mode: ManualMotionMode, indexes: number[] | undefined, provider: MediaBrowserProvider) => void
  onRemove: (index: number) => void
  /** When set, each scene gets a "replace clip" button that takes an mp4 from disk. */
  onReplace?: (index: number, file: File) => void
}

/** Turns scene images into short clips with Flow (Veo) or Muse: the intro, every scene, or hand-picked ones. */
export function MotionStep({
  loadScenes,
  imageUrl,
  clipUrl,
  reloadKey,
  motionDefault,
  working,
  disabled,
  onGenerate,
  onRemove,
  onReplace,
}: MotionStepProps) {
  const { t } = useTranslation('manual')
  const { toast } = useToast()
  const [scenes, setScenes] = useState<ManualSceneItem[] | null>(null)
  // Which scenes become clips follows the channel's video type; a channel of still images picks by hand.
  const mode: ManualMotionMode = motionDefault === 'none' ? 'scenes' : motionDefault
  const [picked, setPicked] = useState<Set<number>>(() => new Set())
  /** Scene the "next clip" button last moved to (highlighted in the grid). */
  const [focused, setFocused] = useState<number | null>(null)
  // The clip maker is the "Tạo video" choice in Settings → Công cụ AI.
  const [provider, setProvider] = useState<MediaBrowserProvider | null>(null)

  useAbortableEffect(async (signal) => {
    const { item } = await fetchPromptSettings({ signal })
    if (!signal.aborted) setProvider(item.defaultVideoProvider)
  }, [])

  useAbortableEffect(
    async (signal) => {
      const items = await loadScenes(signal)
      if (!signal.aborted) setScenes(items)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [reloadKey],
  )

  // The page scrolls inside a panel, not the window: find that panel to show and use "back to top".
  const rootRef = useRef<HTMLDivElement>(null)
  const [scroller, setScroller] = useState<HTMLElement | null>(null)
  const [scrolled, setScrolled] = useState(false)
  const loaded = scenes !== null
  useEffect(() => {
    let node = rootRef.current?.parentElement ?? null
    while (node && !/(auto|scroll)/.test(getComputedStyle(node).overflowY)) node = node.parentElement
    const target: HTMLElement | Window = node ?? window
    const read = () => setScrolled((node ? node.scrollTop : window.scrollY) > 400)
    setScroller(node)
    read()
    target.addEventListener('scroll', read, { passive: true })
    return () => target.removeEventListener('scroll', read)
  }, [loaded])

  function scrollToTop() {
    ;(scroller ?? window).scrollTo({ top: 0, behavior: 'smooth' })
  }

  if (scenes === null) return <div className="h-24 animate-pulse rounded-lg bg-muted" />

  const eligible = (scene: ManualSceneItem) => scene.hasImage && scene.title === undefined
  // Interleaved: clip start (position in the list) → seconds it fills, its span included.
  const interleaved =
    mode === 'interleaved'
      ? new Map(planScheduledClips(scenes).map((clip) => [scenes[clip.index]!.index, { span: clip.span, sec: clipWindowSec(scenes, clip.index, clip.span) }]))
      : null
  const modeLabel = (value: ManualMotionMode) => t(`motion.modes.${value}`, { sec: INTRO_SEC })
  const targets = scenes.filter(
    (scene) =>
      eligible(scene) &&
      (mode === 'full' ||
        (mode === 'intro' && toSec(scene.startTime) < INTRO_SEC) ||
        (interleaved?.has(scene.index) ?? false) ||
        (mode === 'scenes' && picked.has(scene.index))),
  )
  const shownSec = (scene: ManualSceneItem) => interleaved?.get(scene.index)?.sec ?? scene.durationSec
  const todo = targets.filter((scene) => !scene.hasClip)
  const frozen = targets.filter((scene) => shownSec(scene) > CLIP_SEC)
  const frozenSec = Math.round(frozen.reduce((sum, scene) => sum + shownSec(scene) - CLIP_SEC, 0))
  const clipCount = scenes.filter((scene) => scene.hasClip).length
  // Clips outside the schedule (made by hand or under an older plan) are still used when the video is built.
  const extraClips = scenes.filter((scene) => scene.hasClip && !targets.includes(scene)).length

  function copyPrompt(scene: ManualSceneItem) {
    const text = scene.motionPrompt ?? ''
    void navigator.clipboard.writeText(text).then(
      () => toast.success(t('motion.promptCopied', { index: scene.index + 1 })),
      () => toast.error(text),
    )
  }

  // Scenes still waiting for a clip, in video order: the planned ones, or (picking by hand with nothing
  // ticked) every scene that could take one.
  const waiting = todo.length > 0 || mode !== 'scenes' ? todo : scenes.filter((scene) => eligible(scene) && !scene.hasClip)

  /** Scrolls to the next scene that still needs a clip after the last one visited, wrapping to the first. */
  function goToNextClip() {
    const next = waiting.find((scene) => focused === null || scene.index > focused) ?? waiting[0]
    if (!next) return
    setFocused(next.index)
    document.getElementById(`motion-scene-${next.index}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }

  function toggle(index: number) {
    setPicked((current) => {
      const next = new Set(current)
      if (next.has(index)) next.delete(index)
      else next.add(index)
      return next
    })
  }

  return (
    <div ref={rootRef} className="space-y-3">
      <p className="text-xs text-muted-foreground">
        {t('motion.fromSettings', {
          mode: motionDefault === 'none' ? t('motion.handPicked') : modeLabel(motionDefault),
          provider: provider ? t(`motion.providers.${provider}`) : '…',
        })}
      </p>

      {/* Stays at the top while scrolling the grid, so "next scene" can be clicked again from anywhere. */}
      <div className="sticky top-0 z-10 -mx-2 flex flex-wrap items-center gap-2 bg-surface/95 px-2 py-1.5 backdrop-blur">
        <Button
          size="sm" className="h-7 px-2.5"
          disabled={disabled || todo.length === 0 || !provider}
          onClick={() => provider && onGenerate(mode, mode === 'scenes' ? todo.map((scene) => scene.index) : undefined, provider)}
        >
          <Clapperboard className="size-4" />
          {working ? t('motion.working') : t('motion.run', { count: todo.length })}
        </Button>
        <Button size="sm" className="h-7 px-2.5" variant="secondary" disabled={waiting.length === 0} onClick={goToNextClip}>
          <LocateFixed className="size-4" />
          {t('motion.next', { count: waiting.length })}
        </Button>
        <span className="text-xs text-muted-foreground">
          {t('motion.summary', { targets: targets.length, done: targets.length - todo.length, clips: clipCount, total: scenes.length })}
          {extraClips > 0 ? ` · ${t('motion.extraClips', { count: extraClips })}` : ''}
        </span>
      </div>
      {frozen.length > 0 ? (
        <p className="text-xs text-warning">{t('motion.frozen', { count: frozen.length, clip: CLIP_SEC, sec: frozenSec })}</p>
      ) : null}

      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {scenes.map((scene) => {
          const isTarget = targets.includes(scene)
          return (
            <li
              key={`${scene.index}-${scene.clipVersion}`}
              id={`motion-scene-${scene.index}`}
              className={cn(
                'card-surface flex scroll-mt-14 flex-col gap-2 p-2',
                isTarget && !scene.hasClip && 'border-info/50',
                focused === scene.index && 'ring-2 ring-primary',
              )}
            >
              <div className="relative aspect-video w-full overflow-hidden rounded-md bg-muted">
                {scene.hasClip ? (
                  <video
                    className="h-full w-full object-cover"
                    src={clipUrl(scene)}
                    poster={scene.hasImage ? imageUrl(scene) : undefined}
                    muted
                    loop
                    playsInline
                    preload="none"
                    onMouseEnter={(event) => void event.currentTarget.play().catch(() => undefined)}
                    onMouseLeave={(event) => event.currentTarget.pause()}
                  />
                ) : scene.hasImage ? (
                  <img src={imageUrl(scene)} alt={t('scenes.alt', { n: scene.index + 1 })} loading="lazy" className="h-full w-full object-cover" />
                ) : null}
                <span
                  className={cn(
                    'absolute top-1.5 left-1.5 flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium',
                    scene.hasClip ? 'bg-info text-white' : 'bg-black/60 text-white',
                  )}
                >
                  {scene.hasClip ? <Film className="size-3" /> : <ImageIcon className="size-3" />}
                  {scene.hasClip ? t('motion.badgeClip') : t('motion.badgeImage')}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                <label className="flex items-center gap-1.5 font-medium text-foreground">
                  {mode === 'scenes' && eligible(scene) ? (
                    <input type="checkbox" checked={picked.has(scene.index)} onChange={() => toggle(scene.index)} />
                  ) : null}
                  #{scene.index + 1}
                </label>
                <span className={cn('tabular-nums', shownSec(scene) > CLIP_SEC && isTarget && 'text-warning')}>
                  {shortTime(scene.startTime)}–{shortTime(scene.endTime)} · {scene.durationSec.toFixed(1)}s
                  {(interleaved?.get(scene.index)?.span ?? 1) > 1
                    ? ` · ${t('motion.covers', { count: interleaved!.get(scene.index)!.span - 1, sec: shownSec(scene).toFixed(1) })}`
                    : ''}
                  {scene.clip && eligible(scene) ? ` · ${t('motion.llmPick')}` : ''}
                </span>
              </div>
              <div className="mt-auto flex flex-wrap gap-1.5">
                {scene.hasClip ? (
                  <Button size="sm" className="h-7 px-2.5" variant="ghost" disabled={disabled} onClick={() => onRemove(scene.index)}>
                    <Undo2 className="size-3.5" />
                    {t('motion.remove')}
                  </Button>
                ) : eligible(scene) ? (
                  <Button size="sm" className="h-7 px-2.5" variant="secondary" disabled={disabled || !provider} onClick={() => provider && onGenerate('scenes', [scene.index], provider)}>
                    <Clapperboard className="size-3.5" />
                    {t('motion.one')}
                  </Button>
                ) : (
                  <span className="text-[11px] text-muted-foreground">{t('motion.titleCard')}</span>
                )}
                {onReplace && eligible(scene) ? (
                  <label
                    className={cn(
                      'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-3 text-sm font-medium text-foreground hover:bg-muted',
                      disabled && 'pointer-events-none opacity-50',
                    )}
                  >
                    <Replace className="size-3.5" />
                    {t('motion.replace')}
                    <input
                      type="file"
                      accept="video/mp4,.mp4"
                      className="hidden"
                      disabled={disabled}
                      onChange={(event) => {
                        const file = event.currentTarget.files?.[0]
                        event.currentTarget.value = ''
                        if (file) onReplace(scene.index, file)
                      }}
                    />
                  </label>
                ) : null}
                {scene.motionPrompt && eligible(scene) ? (
                  <Button size="sm" className="h-7 px-2.5" variant="ghost" title={scene.motionPrompt} onClick={() => copyPrompt(scene)}>
                    <Copy className="size-3.5" />
                    {t('motion.copyPrompt')}
                  </Button>
                ) : null}
              </div>
            </li>
          )
        })}
      </ul>
      {scrolled ? (
        <Button
          size="sm"
          variant="secondary"
          className="fixed right-6 bottom-6 z-20 size-10 rounded-full p-0 shadow-lg"
          title={t('motion.toTop')}
          aria-label={t('motion.toTop')}
          onClick={scrollToTop}
        >
          <ArrowUp className="size-5" />
        </Button>
      ) : null}
    </div>
  )
}
