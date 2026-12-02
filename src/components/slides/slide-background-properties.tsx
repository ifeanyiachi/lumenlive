import { useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import { safeFileSrc } from "@/lib/media/safe-file-src"
import { Slider } from "@/components/ui/slider"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ColorSwatch } from "@/components/ui/color-swatch"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { usePresentationStore } from "@/stores/presentation-store"
import { MediaPickerDialog } from "@/components/media/media-picker-dialog"
import { preloadSlideImage } from "@/lib/slide-image-cache"
import {
  GradientControls as SharedGradientControls,
  SolidControls as SharedSolidControls,
} from "@/components/shared/gradient-controls"
import type { GradientValue } from "@/components/shared/gradient-controls"
import { DEFAULT_ANIMATED_BACKGROUND } from "@/lib/slide-renderer/animated-background"
import { switchBackgroundType } from "@/lib/presentation/background-type"
import type {
  SlideBackground,
  AnimatedBackground,
  AnimatedBackgroundPreset,
} from "@/types/slide"
import type { MediaAsset } from "@/types/media"
import { ImageIcon, FilmIcon, XIcon, PlusIcon, CopyIcon } from "lucide-react"
import { BackgroundMediaLibrary } from "@/components/slides/background-media-library"
import { CONTENT_COLORS } from "@/lib/content-colors"

function parseTintColor(tint: string): { hex: string; opacity: number } {
  if (tint.length === 9 && tint.startsWith("#")) {
    const alpha = parseInt(tint.slice(7, 9), 16) / 255
    return { hex: tint.slice(0, 7), opacity: Math.round(alpha * 100) }
  }
  return { hex: tint || CONTENT_COLORS.black, opacity: 50 }
}

function buildTint(hex: string, opacity: number): string {
  const alpha = Math.round((opacity / 100) * 255)
  return hex.slice(0, 7) + alpha.toString(16).padStart(2, "0")
}

export function SlideBackgroundProperties() {
  const { t } = useTranslation("slides")
  const activeSlide = usePresentationStore(
    (s) => s.draftPresentation?.slides[s.activeSlideIndex] ?? null
  )

  if (!activeSlide) return null

  const bg = activeSlide.background

  const update = (background: SlideBackground) => {
    usePresentationStore.getState().updateDraftSlide({ background })
  }

  const setType = (type: SlideBackground["type"]) =>
    update(switchBackgroundType(bg, type))

  return (
    <div className="flex flex-col gap-3 p-3">
      <span className="text-[0.625rem] font-medium tracking-wider text-muted-foreground uppercase">
        {t("background.title")}
      </span>

      <div className="flex flex-col gap-1.5">
        <label className="text-[0.6875rem] text-muted-foreground">
          {t("background.type")}
        </label>
        <Select
          value={bg.type}
          onValueChange={(v) => setType(v as SlideBackground["type"])}
        >
          <SelectTrigger className="h-7 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <BackgroundTypeItems />
          </SelectContent>
        </Select>
      </div>

      <BackgroundMediaLibrary
        onApplyImage={(url) =>
          update({ type: "image", imageUrl: url, brightness: 1 })
        }
        onApplyVideo={(url) =>
          update({ type: "video", videoUrl: url, brightness: 1 })
        }
      />

      <BackgroundControls bg={bg} onUpdate={update} />

      <ApplyBackgroundToAllButton />
    </div>
  )
}

/**
 * "Apply to all slides": copies the active slide's background onto the rest of
 * the deck as a single undo step. Leaf component so it subscribes only to the
 * slide count; hidden for single-slide decks where there's nothing to apply to.
 */
function ApplyBackgroundToAllButton() {
  const { t } = useTranslation("slides")
  const slideCount = usePresentationStore(
    (s) => s.draftPresentation?.slides.length ?? 0
  )
  if (slideCount < 2) return null

  return (
    <Button
      variant="outline"
      size="sm"
      className="w-full text-xs"
      onClick={() => {
        usePresentationStore.getState().applyBackgroundToAllSlides()
        toast.success(t("background.appliedToAll", { count: slideCount - 1 }))
      }}
    >
      <CopyIcon className="mr-1.5 size-3" />
      {t("background.applyToAll")}
    </Button>
  )
}

/**
 * The background-type `<SelectItem>`s, for embedding in a `<SelectContent>`.
 * Shared with the song editor, which adds its own "Theme" option above them.
 */
export function BackgroundTypeItems() {
  const { t } = useTranslation("slides")
  return (
    <>
      <SelectItem value="solid">{t("background.solidColor")}</SelectItem>
      <SelectItem value="gradient">{t("background.gradient")}</SelectItem>
      <SelectItem value="image">{t("rightPanel.image")}</SelectItem>
      <SelectItem value="video">{t("rightPanel.video")}</SelectItem>
      <SelectItem value="animated">{t("background.animated")}</SelectItem>
      <SelectItem value="transparent">{t("background.transparent")}</SelectItem>
    </>
  )
}

/**
 * The controls for `bg`'s current type only (color, gradient, media picker,
 * animated params…). Store-agnostic: reused by the slide editor, theme design
 * and the song editor's projection panel.
 */
export function BackgroundControls({
  bg,
  onUpdate,
}: {
  bg: SlideBackground
  onUpdate: (bg: SlideBackground) => void
}) {
  const { t } = useTranslation("slides")
  return (
    <>
      {bg.type === "solid" && <SolidControls bg={bg} onUpdate={onUpdate} />}
      {bg.type === "gradient" && (
        <GradientControls bg={bg} onUpdate={onUpdate} />
      )}
      {bg.type === "image" && <ImageControls bg={bg} onUpdate={onUpdate} />}
      {bg.type === "video" && <VideoControls bg={bg} onUpdate={onUpdate} />}
      {bg.type === "animated" && (
        <AnimatedControls bg={bg} onUpdate={onUpdate} />
      )}
      {bg.type === "transparent" && (
        <p className="text-[0.6875rem] text-muted-foreground">
          {t("background.transparentDescription")}
        </p>
      )}
    </>
  )
}

function SolidControls({
  bg,
  onUpdate,
}: {
  bg: SlideBackground
  onUpdate: (bg: SlideBackground) => void
}) {
  return (
    <SharedSolidControls
      color={bg.color ?? CONTENT_COLORS.slideNight}
      onChange={(color) => onUpdate({ ...bg, color })}
    />
  )
}

function toSharedGradient(
  gradient: NonNullable<SlideBackground["gradient"]>
): GradientValue {
  return {
    type: gradient.type,
    angle: gradient.angle ?? 180,
    stops: gradient.stops.map((s) => ({
      color: s.color,
      position: s.offset * 100,
    })),
  }
}

function fromSharedGradient(
  g: GradientValue
): NonNullable<SlideBackground["gradient"]> {
  return {
    type: g.type,
    angle: g.angle,
    stops: g.stops.map((s) => ({ color: s.color, offset: s.position / 100 })),
  }
}

function GradientControls({
  bg,
  onUpdate,
}: {
  bg: SlideBackground
  onUpdate: (bg: SlideBackground) => void
}) {
  const gradient = bg.gradient ?? {
    type: "linear" as const,
    angle: 180,
    stops: [
      { offset: 0, color: CONTENT_COLORS.gradientFrom },
      { offset: 1, color: CONTENT_COLORS.gradientTo },
    ],
  }

  return (
    <SharedGradientControls
      gradient={toSharedGradient(gradient)}
      onUpdate={(g) => onUpdate({ ...bg, gradient: fromSharedGradient(g) })}
    />
  )
}

function AnimatedControls({
  bg,
  onUpdate,
}: {
  bg: SlideBackground
  onUpdate: (bg: SlideBackground) => void
}) {
  const { t } = useTranslation("slides")
  const anim = bg.animated ?? DEFAULT_ANIMATED_BACKGROUND

  // Merge a patch onto the animated spec and write the whole background back.
  const setAnim = (patch: Partial<AnimatedBackground>) =>
    onUpdate({ ...bg, type: "animated", animated: { ...anim, ...patch } })

  return (
    <div className="flex flex-col gap-3">
      {/* Style */}
      <div className="flex flex-col gap-1.5">
        <label className="text-[0.6875rem] text-muted-foreground">
          {t("background.style")}
        </label>
        <Select
          value={anim.preset}
          onValueChange={(v) =>
            setAnim({ preset: v as AnimatedBackgroundPreset })
          }
        >
          <SelectTrigger className="h-7 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(
              [
                "aurora",
                "bokeh",
                "embers",
                "starfield",
                "snow",
                "godrays",
                "gradient-drift",
                "confetti",
                "plasma",
              ] as AnimatedBackgroundPreset[]
            ).map((value) => (
              <SelectItem key={value} value={value} className="text-xs">
                {t(`background.presets.${value}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Palette */}
      <div className="flex flex-col gap-1">
        <label className="text-[0.6875rem] text-muted-foreground">
          {t("background.colors")}
        </label>
        <div className="flex flex-wrap items-center gap-1.5">
          {anim.palette.map((color, i) => (
            <div key={i} className="group relative">
              <ColorSwatch
                value={color}
                onChange={(hex) => {
                  const next = [...anim.palette]
                  next[i] = hex
                  setAnim({ palette: next })
                }}
                className="size-7"
                title={t("background.colorNumber", { number: i + 1 })}
              />
              {anim.palette.length > 1 && (
                <button
                  type="button"
                  aria-label={t("background.removeColor", { number: i + 1 })}
                  onClick={() =>
                    setAnim({
                      palette: anim.palette.filter((_, j) => j !== i),
                    })
                  }
                  className="absolute -top-1 -right-1 hidden rounded-full bg-background text-muted-foreground shadow group-hover:block hover:text-foreground"
                >
                  <XIcon className="size-3" />
                </button>
              )}
            </div>
          ))}
          {anim.palette.length < 4 && (
            <Button
              variant="outline"
              size="icon-sm"
              className="size-7"
              aria-label={t("background.addColor")}
              onClick={() =>
                setAnim({ palette: [...anim.palette, CONTENT_COLORS.white] })
              }
            >
              <PlusIcon className="size-3" />
            </Button>
          )}
        </div>
      </div>

      {/* Speed */}
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between">
          <label className="text-[0.6875rem] text-muted-foreground">
            {t("properties.speed")}
          </label>
          <span className="text-[0.6875rem] text-muted-foreground tabular-nums">
            {anim.speed.toFixed(2)}×
          </span>
        </div>
        <Slider
          value={[anim.speed]}
          onValueChange={([v]) => setAnim({ speed: v })}
          min={0.25}
          max={2}
          step={0.05}
        />
      </div>

      {/* Intensity */}
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between">
          <label className="text-[0.6875rem] text-muted-foreground">
            {t("background.intensity")}
          </label>
          <span className="text-[0.6875rem] text-muted-foreground tabular-nums">
            {Math.round(anim.intensity * 100)}%
          </span>
        </div>
        <Slider
          value={[anim.intensity]}
          onValueChange={([v]) => setAnim({ intensity: v })}
          min={0}
          max={1}
          step={0.05}
        />
      </div>
    </div>
  )
}

function ImageControls({
  bg,
  onUpdate,
}: {
  bg: SlideBackground
  onUpdate: (bg: SlideBackground) => void
}) {
  const { t } = useTranslation("slides")
  const [pickerOpen, setPickerOpen] = useState(false)
  const hasImage = !!bg.imageUrl

  const handleSelectAsset = async (asset: MediaAsset) => {
    const dataUrl = safeFileSrc(asset.filePath)
    await preloadSlideImage(dataUrl)
    onUpdate({ ...bg, imageUrl: dataUrl, mediaAssetId: asset.id })
  }

  const handleSelectFromDevice = async (dataUrl: string) => {
    await preloadSlideImage(dataUrl)
    onUpdate({ ...bg, imageUrl: dataUrl, mediaAssetId: undefined })
  }

  return (
    <div className="flex flex-col gap-2.5">
      {hasImage && (
        <div
          className="relative h-20 w-full overflow-hidden rounded border border-border bg-cover bg-center"
          style={{ backgroundImage: `url(${bg.imageUrl})` }}
        >
          <button
            type="button"
            onClick={() =>
              onUpdate({ ...bg, imageUrl: "", mediaAssetId: undefined })
            }
            className="absolute top-1 right-1 flex size-5 items-center justify-center rounded-full bg-sunken/60 text-foreground/80 transition-colors hover:bg-sunken/80"
            title={t("background.removeImage")}
          >
            <XIcon className="size-3" />
          </button>
        </div>
      )}

      <Button
        variant="outline"
        size="sm"
        className="w-full text-xs"
        onClick={() => setPickerOpen(true)}
      >
        <ImageIcon className="mr-1.5 size-3" />
        {hasImage ? t("background.changeImage") : t("imageProperties.choose")}
      </Button>

      <MediaPickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        mediaType="image"
        onSelect={(asset) => void handleSelectAsset(asset)}
        onSelectFromDevice={(result) => void handleSelectFromDevice(result)}
      />

      {hasImage && (
        <>
          {/* Brightness */}
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between">
              <label className="text-[0.6875rem] text-muted-foreground">
                {t("background.brightness")}
              </label>
              <span className="text-[0.6875rem] text-muted-foreground tabular-nums">
                {Math.round((bg.brightness ?? 1) * 100)}%
              </span>
            </div>
            <Slider
              value={[(bg.brightness ?? 1) * 100]}
              onValueChange={([v]) => onUpdate({ ...bg, brightness: v / 100 })}
              min={0}
              max={200}
              step={1}
            />
          </div>

          {/* Blur */}
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between">
              <label className="text-[0.6875rem] text-muted-foreground">
                {t("properties.blur")}
              </label>
              <span className="text-[0.6875rem] text-muted-foreground tabular-nums">
                {bg.blur ?? 0}px
              </span>
            </div>
            <Slider
              value={[bg.blur ?? 0]}
              onValueChange={([v]) => onUpdate({ ...bg, blur: v })}
              min={0}
              max={50}
              step={1}
            />
          </div>

          {/* Color Tint Overlay */}
          <div className="flex flex-col gap-1.5">
            <label className="flex items-center gap-2 text-[0.6875rem] text-muted-foreground">
              <input
                type="checkbox"
                checked={!!bg.tint}
                onChange={(e) =>
                  onUpdate({
                    ...bg,
                    tint: e.target.checked
                      ? buildTint(CONTENT_COLORS.black, 50)
                      : undefined,
                  })
                }
                className="size-3.5 rounded border-border accent-primary"
              />
              {t("background.colorOverlay")}
            </label>
            {bg.tint &&
              (() => {
                const { hex: tintHex, opacity: tintOpacity } = parseTintColor(
                  bg.tint
                )
                return (
                  <div className="flex flex-col gap-1.5 pl-5">
                    <div className="flex items-center gap-2">
                      <ColorSwatch
                        value={tintHex}
                        onChange={(hex) =>
                          onUpdate({
                            ...bg,
                            tint: buildTint(hex, tintOpacity),
                          })
                        }
                        className="size-7"
                      />
                      <Input
                        value={tintHex}
                        onChange={(e) => {
                          if (/^#[0-9a-fA-F]{6}$/.test(e.target.value))
                            onUpdate({
                              ...bg,
                              tint: buildTint(e.target.value, tintOpacity),
                            })
                        }}
                        className="h-7 flex-1 text-xs"
                      />
                    </div>
                    <div className="flex items-center justify-between">
                      <label className="text-[0.6875rem] text-muted-foreground">
                        {t("videoProperties.opacity")}
                      </label>
                      <span className="text-[0.6875rem] text-muted-foreground tabular-nums">
                        {tintOpacity}%
                      </span>
                    </div>
                    <Slider
                      value={[tintOpacity]}
                      onValueChange={([v]) =>
                        onUpdate({ ...bg, tint: buildTint(tintHex, v) })
                      }
                      min={0}
                      max={100}
                      step={1}
                    />
                  </div>
                )
              })()}
          </div>
        </>
      )}
    </div>
  )
}

function VideoControls({
  bg,
  onUpdate,
}: {
  bg: SlideBackground
  onUpdate: (bg: SlideBackground) => void
}) {
  const { t } = useTranslation("slides")
  const [pickerOpen, setPickerOpen] = useState(false)
  const hasVideo = !!bg.videoUrl

  const handleSelectAsset = (asset: MediaAsset) => {
    const url = safeFileSrc(asset.filePath)
    onUpdate({ ...bg, videoUrl: url, mediaAssetId: asset.id })
  }

  const handleSelectFromDevice = (filePath: string) => {
    const url = safeFileSrc(filePath)
    onUpdate({ ...bg, videoUrl: url, mediaAssetId: undefined })
  }

  return (
    <div className="flex flex-col gap-2.5">
      {hasVideo && (
        <div className="relative h-20 w-full overflow-hidden rounded border border-border bg-muted">
          <video
            src={bg.videoUrl}
            muted
            autoPlay
            loop
            playsInline
            className="size-full object-cover"
          />
          <button
            type="button"
            onClick={() =>
              onUpdate({ ...bg, videoUrl: "", mediaAssetId: undefined })
            }
            className="absolute top-1 right-1 flex size-5 items-center justify-center rounded-full bg-sunken/60 text-foreground/80 transition-colors hover:bg-sunken/80"
            title={t("background.removeVideo")}
          >
            <XIcon className="size-3" />
          </button>
        </div>
      )}

      <Button
        variant="outline"
        size="sm"
        className="w-full text-xs"
        onClick={() => setPickerOpen(true)}
      >
        <FilmIcon className="mr-1.5 size-3" />
        {hasVideo ? t("background.changeVideo") : t("videoProperties.choose")}
      </Button>

      <MediaPickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        mediaType="video"
        onSelect={handleSelectAsset}
        onSelectFromDevice={handleSelectFromDevice}
      />

      {hasVideo && (
        <>
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between">
              <label className="text-[0.6875rem] text-muted-foreground">
                {t("background.brightness")}
              </label>
              <span className="text-[0.6875rem] text-muted-foreground tabular-nums">
                {Math.round((bg.brightness ?? 1) * 100)}%
              </span>
            </div>
            <Slider
              value={[(bg.brightness ?? 1) * 100]}
              onValueChange={([v]) => onUpdate({ ...bg, brightness: v / 100 })}
              min={0}
              max={200}
              step={1}
            />
          </div>

          {/* Color Tint Overlay */}
          <div className="flex flex-col gap-1.5">
            <label className="flex items-center gap-2 text-[0.6875rem] text-muted-foreground">
              <input
                type="checkbox"
                checked={!!bg.tint}
                onChange={(e) =>
                  onUpdate({
                    ...bg,
                    tint: e.target.checked
                      ? buildTint(CONTENT_COLORS.black, 50)
                      : undefined,
                  })
                }
                className="size-3.5 rounded border-border accent-primary"
              />
              {t("background.colorOverlay")}
            </label>
            {bg.tint &&
              (() => {
                const { hex: tintHex, opacity: tintOpacity } = parseTintColor(
                  bg.tint
                )
                return (
                  <div className="flex flex-col gap-1.5 pl-5">
                    <div className="flex items-center gap-2">
                      <ColorSwatch
                        value={tintHex}
                        onChange={(hex) =>
                          onUpdate({
                            ...bg,
                            tint: buildTint(hex, tintOpacity),
                          })
                        }
                        className="size-7"
                      />
                      <Input
                        value={tintHex}
                        onChange={(e) => {
                          if (/^#[0-9a-fA-F]{6}$/.test(e.target.value))
                            onUpdate({
                              ...bg,
                              tint: buildTint(e.target.value, tintOpacity),
                            })
                        }}
                        className="h-7 flex-1 text-xs"
                      />
                    </div>
                    <div className="flex items-center justify-between">
                      <label className="text-[0.6875rem] text-muted-foreground">
                        {t("videoProperties.opacity")}
                      </label>
                      <span className="text-[0.6875rem] text-muted-foreground tabular-nums">
                        {tintOpacity}%
                      </span>
                    </div>
                    <Slider
                      value={[tintOpacity]}
                      onValueChange={([v]) =>
                        onUpdate({ ...bg, tint: buildTint(tintHex, v) })
                      }
                      min={0}
                      max={100}
                      step={1}
                    />
                  </div>
                )
              })()}
          </div>
        </>
      )}
    </div>
  )
}
