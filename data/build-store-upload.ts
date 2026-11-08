/**
 * Packages the per-translation exports in temp-bible/ into ONE upload-ready,
 * self-contained folder with a matching manifest:
 *
 *   store-upload/bible-translations/manifest.json        — catalog the app fetches
 *   store-upload/bible-translations/<slug>.db.zst        — one compressed DB per translation
 *
 * Publish every file in `bible-translations/` as an asset of the fixed-tag
 * `bible-store` GitHub release, so they serve at
 * .../releases/download/bible-store/manifest.json and .../<slug>.db.zst — the
 * URLs the app's downloader expects (see `MANIFEST_URL` in
 * `src-tauri/src/commands/resource_store.rs`). Release assets are a flat
 * namespace, so file names (not folders) carry the identity; future
 * translations just add assets to the same release.
 *
 * The tag is pinned (never `latest`) and the release must NOT be marked
 * "latest": the app updater reads `releases/latest/download/latest.json`, so a
 * data release flagged latest would break updates.
 *
 * This hosts every OPEN-LICENSED translation present in temp-bible/ (public
 * domain plus CC BY / BY-SA / BY-ND — we redistribute verbatim text, so BY-ND is
 * satisfied) as `bundled-free`, so the app downloads and installs them in one
 * click. The single gate is the `copyrighted` flag in temp-bible/'s index.json:
 * copyrighted editions are skipped entirely — this is a commercial app and we
 * aren't licensed to redistribute their text from our CDN, so they never get
 * hosted and never appear in the manifest. Users supply their own licensed copy
 * through the in-app import flow. Keep that flag accurate.
 *
 * License name + attribution come straight from the index entry when present
 * (the helloao pipeline records them); older entries fall back to LICENSE_NAME
 * below. Attribution, when set, is carried into the manifest for the UI to show.
 *
 * Run: bun run data/build-store-upload.ts
 * Prereq: bun run data/  (the export that produced temp-bible/) — i.e. temp-bible/
 *         must contain <slug>.db.zst files + index.json.
 */

import { createHash } from "node:crypto"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"

const DATA_DIR = import.meta.dir
// temp-bible/ lives at the repo root (produced by the per-translation export).
const SRC = join(DATA_DIR, "..", "temp-bible")
// One self-contained folder: manifest.json + <slug>.db.zst side by side. Every
// file in it becomes one asset on the `bible-store` release.
const OUT_DIR = join(DATA_DIR, "store-upload", "bible-translations")

const MANIFEST_VERSION = 1
const RESOURCE_SCHEMA_VERSION = 1
const GITHUB_REPO = "ifeanyiachi/lumenlive"
/**
 * Fixed release tag the store is published under. Changing it strands every
 * installed app, whose `MANIFEST_URL` is compiled in.
 */
const RELEASE_TAG = "bible-store"
const STORE_BASE = `https://github.com/${GITHUB_REPO}/releases/download/${RELEASE_TAG}`

/**
 * Fallback license name per abbreviation, for older index entries that predate
 * the per-entry `licenseName` field (KJV, the scrollmapper/XML translations).
 * Publisher for copyrighted editions, else public domain. New entries carry
 * their own `licenseName` in index.json and don't need a row here.
 */
const LICENSE_NAME: Record<string, string> = {
  KJV: "Public Domain",
  SpaRV: "Public Domain",
  FreJND: "Public Domain",
  PorBLivre: "Public Domain",
  NIV: "Biblica",
  ESV: "Crossway",
  NASB: "Lockman Foundation",
  NKJV: "Thomas Nelson",
  NLT: "Tyndale House",
  AMP: "Lockman Foundation",
  // Ingested from XML (see data/ingest-xml-translations.ts)
  WEB: "Public Domain",
  Bishops: "Public Domain",
  CVB: "Public Domain",
  DBY: "Public Domain",
  RSV: "National Council of Churches",
  NRSV: "National Council of Churches",
  GNB: "American Bible Society",
  HCSB: "Holman Bible Publishers",
  NCV: "Thomas Nelson",
  NLV: "Christian Literature International",
  KJ21: "Deuel Enterprises",
  MKJV: "Sovereign Grace Publishers",
  TMB: "Deuel Enterprises",
  TNIV: "Biblica",
  MSG: "NavPress",
  NIrV: "Biblica",
}

interface IndexEntry {
  slug: string
  abbreviation: string
  title: string
  language: string
  copyrighted: boolean
  books: number
  verses: number
  dbBytes: number
  zstBytes: number
  sha256: string
  // Recorded by the helloao pipeline; absent on older (KJV/XML) entries.
  licenseName?: string
  attribution?: string
}

interface ManifestResource {
  kind: "bible"
  id: string
  title: string
  abbreviation: string
  language: string
  license: {
    name: string
    copyrighted: boolean
    distribution: "bundled-free" | "byo-import"
    // Surfaced in the Store UI to satisfy CC BY attribution; omitted otherwise.
    attribution?: string
  }
  schemaVersion: number
  url: string
  sha256: string
  bytes: number
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex")
}

function main() {
  console.log("\n📦 Packaging store upload from temp-bible/...\n")

  const indexPath = join(SRC, "index.json")
  if (!existsSync(indexPath)) {
    console.error(
      `  ❌ ${indexPath} not found. Run the temp-bible export first.`
    )
    process.exit(1)
  }
  const index = JSON.parse(readFileSync(indexPath, "utf-8")) as {
    translations: IndexEntry[]
  }

  rmSync(join(DATA_DIR, "store-upload"), { recursive: true, force: true })
  mkdirSync(OUT_DIR, { recursive: true })

  const resources: ManifestResource[] = []

  for (const t of index.translations) {
    // Host every open-licensed edition; the sole gate is the `copyrighted` flag.
    // Copyrighted editions are never redistributed by this commercial app — they
    // are skipped and never listed in the manifest; users bring their own copy
    // through the in-app import flow.
    if (t.copyrighted) {
      console.log(`  🔒 ${t.abbreviation}: copyrighted, not hosted (skipped)`)
      continue
    }

    const srcZst = join(SRC, `${t.slug}.db.zst`)
    if (!existsSync(srcZst)) {
      console.log(`  ⏭ ${t.abbreviation}: ${t.slug}.db.zst missing, skipping`)
      continue
    }

    // Copy the artifact and re-verify its hash + size against the index, so the
    // manifest can never disagree with the bytes we actually publish.
    const bytes = readFileSync(srcZst)
    const sha256 = sha256Hex(bytes)
    if (sha256 !== t.sha256) {
      console.error(`  ❌ ${t.abbreviation}: sha256 mismatch vs index.json`)
      process.exit(1)
    }
    if (bytes.length !== t.zstBytes) {
      console.error(`  ❌ ${t.abbreviation}: size mismatch vs index.json`)
      process.exit(1)
    }
    copyFileSync(srcZst, join(OUT_DIR, `${t.slug}.db.zst`))

    resources.push({
      kind: "bible",
      id: t.slug,
      title: t.title,
      abbreviation: t.abbreviation,
      language: t.language,
      license: {
        // Prefer the per-entry license from the index; fall back to the
        // abbreviation map for older entries, then a copyrighted/PD default.
        name:
          t.licenseName ??
          LICENSE_NAME[t.abbreviation] ??
          (t.copyrighted ? "Copyrighted" : "Public Domain"),
        copyrighted: t.copyrighted,
        // Hosted for direct download — the app installs it in one click.
        distribution: "bundled-free",
        ...(t.attribution ? { attribution: t.attribution } : {}),
      },
      schemaVersion: RESOURCE_SCHEMA_VERSION,
      url: `${STORE_BASE}/${t.slug}.db.zst`,
      sha256,
      bytes: bytes.length,
    })
    console.log(
      `  ${t.copyrighted ? "🔒" : "  "} ${t.abbreviation.padEnd(10)} ${t.slug}.db.zst  ` +
        `${(bytes.length / 1024 / 1024).toFixed(1)}MB  ${sha256.slice(0, 12)}…`
    )
  }

  // Guard: unique ids, complete download descriptors.
  const seen = new Set<string>()
  for (const r of resources) {
    if (seen.has(r.id)) throw new Error(`duplicate resource id ${r.id}`)
    seen.add(r.id)
    if (!r.url || !r.sha256 || !r.bytes)
      throw new Error(`${r.id} missing download fields`)
  }

  const manifest = {
    version: MANIFEST_VERSION,
    generatedAt:
      process.env.STORE_MANIFEST_TIMESTAMP ?? new Date().toISOString(),
    resources,
  }
  writeFileSync(
    join(OUT_DIR, "manifest.json"),
    JSON.stringify(manifest, null, 2) + "\n"
  )

  console.log(
    `\n✅ Wrote manifest.json — ${resources.length} open-licensed resources hosted`
  )
  console.log(`   📁 ${OUT_DIR}`)
  // `--latest=false` matters: the updater reads releases/latest, which must
  // stay pointed at the newest app release.
  console.log(`\n   Publish to the '${RELEASE_TAG}' GitHub release:`)
  console.log(
    `   (first time) gh release create ${RELEASE_TAG} --repo ${GITHUB_REPO} --latest=false --title "Bible store" --notes "Bible translation store data"`
  )
  console.log(
    `   gh release upload ${RELEASE_TAG} --repo ${GITHUB_REPO} --clobber ${OUT_DIR}/*`
  )
  console.log(
    `   Serves at ${STORE_BASE}/manifest.json and ${STORE_BASE}/<slug>.db.zst\n`
  )
}

main()
