import * as collab from "@/lib/collab"
import { safeFileSrc } from "@/lib/media/safe-file-src"
import type { SessionResources } from "@/types/collab-session"
import type { Presentation } from "@/types/slide"
import type { Theme } from "@/types/theme"

import { usePresentationStore } from "../presentation-store"
import { useSongStore } from "../song-store"
import { useThemesStore } from "../themes"
import { ensureFile, receivedPaths } from "./media-sync"

/**
 * Songs, presentations and custom themes travelling with the shared
 * schedule (`lib/collab/resources`): picking them out of this machine's
 * library, and adding the ones it lacks.
 *
 * A presentation or theme that came from the peer is the *peer's* — this
 * machine never overwrites one of its own, but a newer version of a received
 * one replaces it. Received slides and themes still point at files on the
 * peer's disk (images and videos baked in as asset URLs): each of those files
 * is fetched (`media-sync`, by the peer's path) and the slides are re-pointed
 * at the received copy as it arrives.
 */

/** Ids of presentations / themes received from the peer this session. */
const foreignPresentations = new Set<string>()
const foreignThemes = new Set<string>()

export function resourcesFor(ids: collab.ResourceIds): SessionResources {
  return collab.gatherResources(ids, {
    songs: useSongStore.getState().songs,
    presentations: usePresentationStore.getState().presentations,
    customThemes: useThemesStore.getState().customThemes,
  })
}

/** Re-point received presentations and themes at the files received so far. */
function repointReceived() {
  const remap = receivedPaths()
  if (remap.size === 0) return
  const touches = (r: SessionResources) =>
    collab.resourceFilePaths(r).some((p) => remap.has(p))

  const presentations = usePresentationStore
    .getState()
    .presentations.filter((p) => foreignPresentations.has(p.id))
  const themes = useThemesStore
    .getState()
    .customThemes.filter((t) => foreignThemes.has(t.id))
  const before: SessionResources = { songs: [], presentations, themes }
  if (!touches(before)) return
  const after = collab.rewriteResourceFiles(before, remap, safeFileSrc)

  const byId = new Map(after.presentations.map((p) => [p.id, p]))
  usePresentationStore.setState((s) => ({
    presentations: s.presentations.map((p) => byId.get(p.id) ?? p),
  }))
  for (const theme of after.themes) useThemesStore.getState().upsertTheme(theme)
}

/** Fetch the files baked into received presentations / themes from `source`. */
function fetchFiles(
  presentations: Presentation[],
  themes: Theme[],
  source: string | null
) {
  for (const p of presentations) {
    for (const path of collab.resourceFilePaths({
      songs: [],
      presentations: [p],
      themes: [],
    })) {
      ensureFile({ kind: "path", path }, [source], {
        label: p.name,
        onDone: repointReceived,
      })
    }
  }
  for (const t of themes) {
    for (const path of collab.resourceFilePaths({
      songs: [],
      presentations: [],
      themes: [t],
    })) {
      ensureFile({ kind: "path", path }, [source], {
        label: t.name,
        onDone: repointReceived,
      })
    }
  }
}

/**
 * Add what `source` (a collaborator's connection, or `null` for the host)
 * sent that this machine lacks, update the ones it sent before, and fetch
 * the files their slides need.
 */
export function addMissingResources(
  incoming: SessionResources,
  source: string | null = null
) {
  const songs = useSongStore.getState().songs
  const presentations = usePresentationStore.getState().presentations
  const themes = useThemesStore.getState().customThemes
  const missing = collab.missingResources(incoming, {
    songIds: new Set(songs.map((s) => s.id)),
    presentationIds: new Set(
      presentations
        .filter((p) => !foreignPresentations.has(p.id))
        .map((p) => p.id)
    ),
    themeIds: new Set(
      themes.filter((t) => !foreignThemes.has(t.id)).map((t) => t.id)
    ),
  })
  if (missing.songs.length > 0) useSongStore.getState().addSongs(missing.songs)

  if (missing.presentations.length > 0) {
    const replace = new Map(missing.presentations.map((p) => [p.id, p]))
    usePresentationStore.setState((s) => {
      const kept = s.presentations.map((p) => replace.get(p.id) ?? p)
      const added = missing.presentations.filter(
        (p) => !s.presentations.some((x) => x.id === p.id)
      )
      return { presentations: [...kept, ...added] }
    })
  }
  for (const theme of missing.themes)
    useThemesStore.getState().upsertTheme(theme)

  for (const p of missing.presentations) foreignPresentations.add(p.id)
  for (const t of missing.themes) foreignThemes.add(t.id)
  // Files received earlier (the same image in another deck) apply at once.
  repointReceived()
  fetchFiles(missing.presentations, missing.themes, source)
}

/** Forget which resources came from the peer (the session ended). */
export function resetReceivedResources() {
  foreignPresentations.clear()
  foreignThemes.clear()
}
