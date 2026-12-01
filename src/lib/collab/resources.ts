import type { SessionResources } from "@/types/collab-session"
import type { ScheduleItem, ServiceSchedule } from "@/types/schedule"
import type { ScheduleOp } from "@/types/schedule-ops"
import type { Presentation } from "@/types/slide"
import type { Song } from "@/types/song"
import type { Theme } from "@/types/theme"

/**
 * Library items a schedule's items refer to by id — songs (song items),
 * presentations (slide items) and custom themes (a song item's theme). A
 * machine that lacks one can't render the item, so they travel with the
 * schedule: the host publishes the ones its shared schedule needs, and a
 * collaborator attaches the ones its new or changed items need. Each side
 * only *adds* what it's missing; it never overwrites its own copy.
 */

/** More than any real service; bounds what one message can add. */
const MAX_PER_KIND = 300

export interface ResourceIds {
  songIds: Set<string>
  presentationIds: Set<string>
  themeIds: Set<string>
}

function collect(items: readonly Partial<ScheduleItem>[]): ResourceIds {
  const ids: ResourceIds = {
    songIds: new Set(),
    presentationIds: new Set(),
    themeIds: new Set(),
  }
  for (const item of items) {
    const i = item as Record<string, unknown>
    if (typeof i.songId === "string") ids.songIds.add(i.songId)
    if (typeof i.presentationId === "string")
      ids.presentationIds.add(i.presentationId)
    if (typeof i.themeId === "string") ids.themeIds.add(i.themeId)
  }
  return ids
}

export function referencedIds(
  schedule: ServiceSchedule | null | undefined
): ResourceIds {
  return collect(schedule?.items ?? [])
}

/** What an op's new or changed item refers to. */
export function referencedByOp(op: ScheduleOp): ResourceIds {
  switch (op.type) {
    case "appendItem":
    case "insertItem":
      return collect([op.item])
    case "updateItem":
      return collect([op.patch])
    default:
      return collect([])
  }
}

export function noResources(ids: ResourceIds): boolean {
  return (
    ids.songIds.size === 0 &&
    ids.presentationIds.size === 0 &&
    ids.themeIds.size === 0
  )
}

/** Pick the referenced items out of this machine's library. */
export function gatherResources(
  ids: ResourceIds,
  library: {
    songs: readonly Song[]
    presentations: readonly Presentation[]
    customThemes: readonly Theme[]
  }
): SessionResources {
  return {
    songs: library.songs.filter((s) => ids.songIds.has(s.id)),
    presentations: library.presentations.filter((p) =>
      ids.presentationIds.has(p.id)
    ),
    themes: library.customThemes.filter(
      (t) => ids.themeIds.has(t.id) && !t.builtin
    ),
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

function list<T>(raw: unknown, valid: (v: Record<string, unknown>) => boolean) {
  if (!Array.isArray(raw)) return [] as T[]
  return raw
    .slice(0, MAX_PER_KIND)
    .filter((v): v is Record<string, unknown> => isRecord(v) && valid(v))
    .map((v) => v as unknown as T)
}

const str = (v: unknown) => typeof v === "string" && v !== ""

/**
 * Resources from the network. Each entry must have the fields the app
 * relies on to show it; anything else is dropped (not repaired).
 */
export function parseResources(raw: unknown): SessionResources {
  if (!isRecord(raw)) return { songs: [], presentations: [], themes: [] }
  return {
    songs: list<Song>(
      raw.songs,
      (s) =>
        str(s.id) &&
        typeof s.title === "string" &&
        Array.isArray(s.sections) &&
        Array.isArray(s.arrangements) &&
        s.arrangements.length > 0
    ),
    presentations: list<Presentation>(
      raw.presentations,
      (p) => str(p.id) && typeof p.name === "string" && Array.isArray(p.slides)
    ),
    themes: list<Theme>(
      raw.themes,
      (t) =>
        str(t.id) &&
        typeof t.name === "string" &&
        typeof t.type === "string" &&
        Array.isArray(t.elements) &&
        isRecord(t.resolution) &&
        isRecord(t.background)
    ).map((t) => ({ ...t, builtin: false })),
  }
}

/** The incoming resources this machine doesn't have yet. */
export function missingResources(
  incoming: SessionResources,
  have: {
    songIds: ReadonlySet<string>
    presentationIds: ReadonlySet<string>
    themeIds: ReadonlySet<string>
  }
): SessionResources {
  return {
    songs: incoming.songs.filter((s) => !have.songIds.has(s.id)),
    presentations: incoming.presentations.filter(
      (p) => !have.presentationIds.has(p.id)
    ),
    themes: incoming.themes.filter((t) => !have.themeIds.has(t.id)),
  }
}

/** A cheap fingerprint of a resource set, to skip republishing unchanged ones. */
export function resourcesKey(r: SessionResources): string {
  const part = (xs: readonly { id: string; updatedAt?: unknown }[]) =>
    xs.map((x) => `${x.id}@${String(x.updatedAt ?? "")}`).join(",")
  return [
    part(r.songs as unknown as { id: string; updatedAt?: unknown }[]),
    part(r.presentations),
    part(r.themes),
  ].join("|")
}
