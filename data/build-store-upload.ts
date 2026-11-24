/**
 * Packages the per-translation exports in temp-bible/ into ONE upload-ready,
 * self-contained folder with a matching manifest:
 *
 *   store-upload/bible-translations/manifest.json        — catalog the app fetches
 *   store-upload/bible-translations/<slug>.db.zst        — one compressed DB per translation
 *
 * Publish every file in `bible-translations/` under the `bible-store/` prefix
 * of the `lumenlive-downloads` R2 bucket, so they serve at
 * https://downloads.lumenlive.xyz/bible-store/manifest.json and
 * .../bible-store/<slug>.db.zst — the URLs the app's downloader expects (see
 * `MANIFEST_URL` in `src-tauri/src/commands/resource_store.rs`). File names
 * carry the identity; future translations just add objects under the prefix.
 *
 * Builds from before the R2 move still read the fixed-tag `bible-store` GitHub
 * release. That release is left frozen rather than kept in sync.
 *
 * Pass `--publish` to upload with wrangler after packaging (needs
 * CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in the environment). The
 * translation files go up first and manifest.json last, so the catalog never
 * lists a file that is not yet served.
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
 * Run: bun run data/build-store-upload.ts [--publish]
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
import { spawnSync } from "node:child_process"
import { join } from "node:path"

const DATA_DIR = import.meta.dir
// temp-bible/ lives at the repo root (produced by the per-translation export).
const SRC = join(DATA_DIR, "..", "temp-bible")
// One self-contained folder: manifest.json + <slug>.db.zst side by side. Every
// file in it becomes one object under the bucket's `bible-store/` prefix.
const OUT_DIR = join(DATA_DIR, "store-upload", "bible-translations")

const MANIFEST_VERSION = 1
const RESOURCE_SCHEMA_VERSION = 1
/** R2 bucket holding every public LumenLive download. */
const R2_BUCKET = "lumenlive-downloads"
/**
 * Fixed key prefix the store is published under. Changing it strands every
 * installed app, whose `MANIFEST_URL` is compiled in.
 */
const STORE_PREFIX = "bible-store"
const STORE_BASE = `https://downloads.lumenlive.xyz/${STORE_PREFIX}`
/**
 * Translation files keep stable names across re-exports, so they can't be
 * cached as immutable: a stale edge copy would fail the app's SHA-256 check.
 * The manifest must always be fresh so new hashes are seen at once.
 */
const ZST_CACHE_CONTROL = "public, max-age=3600"
const MANIFEST_CACHE_CONTROL = "no-cache"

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

  const uploads = [
    ...resources.map((r) => ({
      file: `${r.id}.db.zst`,
      contentType: "application/zstd",
      cacheControl: ZST_CACHE_CONTROL,
    })),
    // Last, so the catalog never references an object that isn't served yet.
    {
      file: "manifest.json",
      contentType: "application/json",
      cacheControl: MANIFEST_CACHE_CONTROL,
    },
  ]

  if (!process.argv.includes("--publish")) {
    console.log(
      `\n   Publish to R2 (${R2_BUCKET}/${STORE_PREFIX}/): bun run data/build-store-upload.ts --publish`
    )
    console.log(
      `   Serves at ${STORE_BASE}/manifest.json and ${STORE_BASE}/<slug>.db.zst\n`
    )
    return
  }

  for (const name of ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"]) {
    if (!process.env[name]) {
      console.error(`  ❌ ${name} is not set; cannot publish to R2.`)
      process.exit(1)
    }
  }
  console.log(`\n☁️  Uploading ${uploads.length} objects to R2...\n`)
  for (const u of uploads) {
    const key = `${R2_BUCKET}/${STORE_PREFIX}/${u.file}`
    // `bun x` via the running bun binary: no .cmd shim, so no shell is needed
    // and arguments with spaces (the cache-control value, paths) stay intact.
    const result = spawnSync(
      process.execPath,
      [
        "x",
        "wrangler@4",
        "r2",
        "object",
        "put",
        key,
        "--file",
        join(OUT_DIR, u.file),
        "--content-type",
        u.contentType,
        "--cache-control",
        u.cacheControl,
        "--remote",
      ],
      { stdio: "inherit" }
    )
    if (result.status !== 0) {
      console.error(`  ❌ Upload failed for ${key}; manifest left unchanged.`)
      process.exit(1)
    }
  }
  console.log(`\n✅ Published. Serves at ${STORE_BASE}/manifest.json\n`)
}

main()
