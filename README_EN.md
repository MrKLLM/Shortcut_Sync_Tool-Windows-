# Flat View Linker

**English | [中文](README.md)**

Collect images scattered across a **deeply nested** photo library (e.g. `D:\Pictures\Game\CharacterA\Static\...`) into **one flat directory**, so a single window is all you ever need — no more drilling through folder layers.

Core promise: **originals are never copied, moved, or renamed**. The default mode uses **hard links** — the same file with a second name — so they cost zero extra disk space, and thumbnails, rapid paging, sorting and search all behave exactly like the originals.

---

## Development Motivation

> Preserved verbatim from the v1 README — the project has gone through three stacks, but the reason it exists has not changed one bit.

I have a habit of collecting beautiful images. For easy management, I once created subfolders to classify images by character, but this made it impossible to browse all images uniformly, and I tended to choose wallpapers only from the ones I saw frequently. Therefore, I developed this script to generate shortcuts for images in a specified directory and its subfolders, and aggregate all shortcuts into another designated folder for centralized viewing.

The v1 shortcut approach ran for two years, and its pain points gradually surfaced: `.lnk` files **cannot be paged through** in image viewers, Explorer shows only a shortcut icon instead of a thumbnail, and moving an original leaves a trail of dead links. So v3 replaces shortcuts with **hard links** — the original file itself with an extra name — making thumbnails, paging and search behave normally at zero byte cost. The collecting habit is unchanged; only the solution evolved.

---

## Version History

| Version | Form | Highlights |
| --- | --- | --- |
| **v1.0.1** | Python CLI script | Batch-create `.lnk` shortcuts for images; incremental, skips already-processed files |
| **v2.0.0** | Python GUI ("Rainbow Dream") | CustomTkinter UI, async progress bar, folder exclusions, CSV/TXT export, packaged .exe |
| **v3.0.0** ★ current | Node + React + PowerShell | Shortcuts → **hard-link flat view**; adds resident sync, built-in viewer (server-side thumbnails + zero-reflow masonry + lightbox), smart views (rule queries / tags / ratings / text search), dHash dedup, AI auto-tagging |

The v1/v2 code lives intact in this repository's history (tag `legacy-v2`). v3 is a ground-up rewrite: the backend is a zero-npm-dependency local Node service, and the frontend is a React SPA.

---

## 1. Quick Start

```bat
start.bat
```

Double-click it. The first run automatically runs `npm install`, builds the frontend, starts the local service and opens <http://localhost:8787>. Closing the console window stops the service.

The UI has exactly three steps:

| Step | Where | What |
| --- | --- | --- |
| ① Sources | top-left "Source dirs" | Pick your library root(s); you can add several |
| ② Output | top-left "Output dir" | Preferably next to the source; the program auto-excludes it from scans |
| ③ Generate | top-right "① Scan preview" → "② Generate" | Preview the flattened names first, then commit |

After generating, click "Open output dir" and page through with any viewer — Windows Photos, Honeyview, IrfanView.

---

## 2. Choosing a Mode (the single most important decision)

Thumbnail behavior is the deciding factor.

| Mode | Thumbnails | Viewer paging | Extra space | Cross-drive | Permissions | Use when |
| --- | --- | --- | --- | --- | --- | --- |
| **Hardlink** ✅ default | ✅ normal | ✅ yes | ❌ 0 bytes | ❌ same volume only | none | **First choice on one disk** |
| Shortcut `.lnk` | ❌ viewer icon only | ❌ mostly not | ~1–4 KB | ✅ | none | Cross-drive, or you don't want to touch file indexes |
| Symlink | ⚠️ some apps fine | ⚠️ varies | ❌ 0 bytes | ✅ | Admin / Dev Mode | Cross-drive and you want the "real thing" |
| Copy | ✅ normal | ✅ yes | ✅ full size | ✅ | none | Fallback when nothing else works |

### Why hardlink is the default

- **It *is* the original file**, just with an extra directory entry. Explorer sees a real image; thumbnail caches generate normally.
- **Zero space**: one file, any number of names, a single copy of data blocks. The "size" in properties is logical size; actual disk usage doesn't change.
- **Deleting a link never hurts the original**: deletion only removes one directory entry; as long as another name points to it, the data survives.
- **Editing a link edits the original**: both names share the same data — rotating/deleting in the flat view acts on the original (that's the "real thing" property).

### When hardlink is unavailable

- Output and source are on **different drives** (NTFS hardlinks can't cross volumes). Use `.lnk` or `symlink`.
- The source sits on **exFAT / FAT32 / network drives / some cloud-sync folders** (e.g. OneDrive on-demand files). Use `.lnk`.

### Before switching modes

Old shortcuts and new hardlinks would **mix in the same output directory**, so click "Clear .lnk" top-right before regenerating.

---

## 3. Naming Rules

Flattening's worst enemy is name collisions, so the default "parent_filename" carries the origin in the name.

| Rule | Example | Notes |
| --- | --- | --- |
| `filename` | `a.jpg` | Cleanest; collisions auto-suffixed `(2)` `(3)` |
| **`parent_filename`** ✅ default | `Sigrun_a.jpg` | Recommended — keeps the character/group visible while browsing |
| `fullpath_filename` | `Sigrun_Static_a.jpg` | Keeps the full trail for deep trees |
| `parent_filename_index` | `Sigrun_a_001.jpg` | Strict directory-order numbering, good for sorting |

- The default separator `_` is changeable to `-`, `~`, anything.
- Collisions: `a.jpg` → `a (2).jpg` → `a (3).jpg`, never overwrites.
- Illegal characters in paths (`/ \ : * ? " < > |`) are auto-replaced with `-`.

---

## 4. Filters

| Item | Notes |
| --- | --- |
| Extension chips | Tick the types to process; default `jpg jpeg png gif webp bmp` |
| Keyword | Only files whose names contain it; e.g. `portrait` |
| Min size KB | Filters out icons/placeholders; `0` = no filter |
| Max depth | `0` unlimited; `1` = direct children of the source only |
| Sort | Path+name / mtime (newest first) / size (largest first) |
| Include loose files in source root | Also picks up images sitting directly in the source root |
| Overwrite existing entries | Default **off** (skip); on = replace |

---

## 5. Undo & History

Every run writes a **manifest** recording every link it created.

- "History" on the right lists all runs; "Undo" removes exactly that run's links.
- Undo **only touches manifest entries**, and validates first (`.lnk`, symlink, or `nlink > 1`); non-link files are refused — originals are always safe.
- Incremental runs that create nothing write no manifest — no empty history entries.
- "Clear .lnk" batch-cleans old shortcuts from the output dir (use before switching modes).

---

## 6. Resident Sync (Watch mode) ★ recommended

One-shot generation runs once; resident sync keeps a **living view**: create a watch from the current config on the "**Watch**" tab and start it — afterwards, new images in the source appear in the flat view automatically, and deletions are reflected too.

- **How**: recursive `fs.watch` on the source (1.5s debounce) plus a 60s fallback sweep for eventual consistency.
- **Zero lock-in**: stopping the watch changes nothing; the service restores running watches on restart.
- **Hide semantics**: deleting an image from the flat view by hand means "hide this one" — it won't be rebuilt (one click restores).
- **Deleting a watch** only removes the listener — never originals or existing links.

### Orphan protection (important)

Behavior is split by mode to avoid ever deleting the last copy:

| Mode | When the source image is deleted |
| --- | --- |
| Shortcut / symlink | The empty shell link is removed automatically (pointers hold no data) |
| **Hardlink / copy** | **Kept automatically**, flagged as "orphan" for you to clean up manually |

Reason: in hardlink mode, when the source is gone, the flat-view copy **is the last copy on earth** — auto-deleting it would destroy the image. So the tool stays conservative: keep, flag, and let you decide.

### Do we need a database?

**No.** Watch definitions and sync state live in JSON (`server/data/watches.json` + `watch-state/*.json`) — a few thousand entries of name→path mappings are trivial for JSON, dependency-free, and human-readable. SQLite can wait until the rule-query / dedup features actually need it.

---

## 7. Built-in Viewer ★

The endgame of flattening is "flip through everything in one window" — so the viewer lives in the web app. Switch to the "**View**" tab, pick a directory (defaults to your output dir, with quick switches for watch outputs) and load.

- **Thumbnail wall (default)**: grid `<img>`s load `≤480px` JPEG thumbnails (generated server-side via PowerShell in batches, stored at `server/data/thumbs/<dev>-<ino>.jpg`), tens of KB each — 886 images scroll smoothly to the bottom. While a thumbnail is missing, the original is shown as fallback, then swapped in when ready.
- **Zero-reflow layout**: the masonry no longer uses CSS columns (which reflow the whole page per loaded image — the endless "still loading" look). JS-balanced columns distribute images into the currently-shortest column using known aspect ratios; `<img>` elements get their `width/height` reserved up front, so the layout never moves during loading.
- **Lightbox**: click any image. `←` `→` to page, `Esc` to close, click the image for **1:1 original size**, adjacent images preloaded. The lightbox always shows originals; thumbnails live only in the grid.
- **Sort / filter**: by name, mtime, size; instant keyword filtering. All client-side — metadata arrives in one shot, so changes are zero-latency.
- **Thumbnail management**: missing thumbnails build automatically in the background on entering the viewer (incremental, idempotent, reruns are instant); the toolbar shows live "building x/y" progress, then "n thumbnails cached". Keys share the image index's identity (NTFS file IDs) — renames don't invalidate, and both paths of a hardlink share one thumbnail.

---

## 8. Smart Views (rule queries + tag ratings) ★

The "Smart" tab: stop finding images by folder, **query them by rule**.

- **Rules**: landscape/portrait/square, ≥1080p/2K/4K (dimensions read straight from image headers, zero dependencies), size floor, last 24h/7d/30d/year, filename keyword, tags, minimum rating.
- **Index**: selecting dirs + extensions **builds the index incrementally** (886 images ≈ 1.4s; top-level scan recording dimensions/size/mtime into `server/data/img-index.json`). Rebuilds only touch what changed.
- **Tags & ratings**: tag and star (1–5) right in the lightbox, stored in the index; "sort by rating", "must include tag x" run on it.
- **Slash tolerance**: directory conditions normalize paths before comparing, so `D://pics//...` and `D:\pics\...` both match.

---

## 9. dHash Dedup ★

The "Dupes" tab: find **different versions of the same image** — renamed copies, rescales, recompressions, watermarked reposts. The biggest pain of collecting official art and fan works.

### Usage

1. Pick directories (defaults to your flat view; add the whole `D:\Pictures` to compare across libraries)
2. "① Build index" — shrink every image to a 9×8 grayscale grid and compute its 64-bit dHash. **Incremental**: first pass on 886 images ≈ 5 minutes (the bottleneck is decoding 4K originals, run in 100-image batches so PowerShell doesn't blow up memory); afterwards only new images get decoded, reruns are instant
3. Pick a similarity level, "② Find duplicates"

| Level | Distance | Catches |
| --- | --- | --- |
| Identical | 0 | Same image under another filename |
| Near-duplicate | ≤5 | Rescale / recompress / slight crop |
| Standard | ≤8 | Recommended starting point |
| Loose | ≤12 | Watermarked / color-adjusted reposts (more false positives too) |

### Delete semantics (exactly one delete, and it's safe)

Each image in a group has one action: "**remove from view**" — **only the link** is deleted (`.lnk` / symlink / hardlink with `nlink>1`); original files are untouched; if the directory doubles as a watch output, it's flagged hidden and not rebuilt. A bare file (`nlink=1`) is refused outright with a "handle manually" message — **the tool never deletes the last copy**.

Group action "keep largest, remove the rest": sorts by area → size, keeps the first, removes the rest (with a confirmation dialog listing every filename).

### Tech

- Decoding via PowerShell + .NET `System.Drawing` (jpg/png/bmp/gif/tiff; webp is skipped and counted as errors), zero npm dependencies
- What's stored is the 72-byte grayscale grid, not the hash itself (`server/data/img-hash.json`) — swapping algorithms later won't require re-decoding the library
- Union-find clustering; 886² comparisons in milliseconds; no database needed under tens of thousands of images
- The dedup grid uses the same thumbnail service (≤480px) — no more decoding 4K originals in-browser

---

## 10. AI Auto-Tagging ★

Direction E inside Smart views: connect any OpenAI-compatible vision model to **batch-tag untagged images with Chinese labels + one-line descriptions**, then search by keyword.

### Usage

1. Expand "AI auto-tagging" in the Smart tab; click "Configure" first:
   - **Base URL**: defaults to `https://apihub.agnes-ai.com/v1` — any OpenAI-compatible endpoint works
   - **API key**: stored only in local `server/data/ai.json`; the UI forever shows just the last 4 characters
   - **Model**: default `agnes-2.5-flash` (must support `image_url` multimodality)
   - **Concurrency**: 1–4, default 2
2. Pick a directory (defaults to the flat view), "Start tagging" — only untagged images are sent, **incremental**, already-tagged ones skipped
3. Check "overwrite mode" to redo: old AI tags are stripped and replaced; **manual tags are never touched**

Results (4–8 tags + ≤30-char description) go into the image index; keyword search now matches **filename / description / tags** — searching "white" surfaces every white-toned image even if its filename never mentions it.

### Semantics & safety

- Images are downscaled to ≤640px JPEG locally before upload — 4K originals never leave the machine
- Filenames are passed as "possible character name" hints; the model won't guess if unsure
- 401/403 (bad key) stops the batch immediately; 429/5xx/timeouts retry automatically; "Stop" finishes the current image then quits
- It costs API money: at market rates for 886 images it's cents-to-dollars, so try a small directory first

---

## 11. Command Line (no UI needed)

```bat
npm run flat                                  :: incremental generate (hardlink + parent naming by default)
npm run flat -- --mode shortcut               :: use shortcuts instead
npm run flat -- --clean                       :: clear old .lnk in the output dir first
npm run flat -- --naming parent-index         :: naming "character_filename_001"
npm run flat -- --source "D:\OtherDir"         :: explicit sources (repeatable)
npm run flat -- --output "D:\Somewhere"        :: explicit output
npm run flat -- --ext png,jpg --min-size 100  :: png/jpg only, ≥100KB
npm run flat -- --open                        :: open output dir when done
```

Existing entries are skipped automatically, so **rerunning = topping up new images** — just run it again after adding to your library.

Full flags: `--source --output --mode --naming --separator --ext --min-size --filter --max-depth --sort --clean --overwrite --open`

### Standalone PowerShell script

If you'd rather not install Node, use `scripts/Create-FlatShortcuts.ps1` (right-click → "Run with PowerShell"):

```powershell
.\scripts\Create-FlatShortcuts.ps1 `
  -Source  "D:\Pictures\Game\Art" `
  -Output  "D:\Pictures\Game\Art (Flat)" `
  -Mode    Hardlink `
  -Naming  Parent `
  -Clean -Open
```

Flags: `-Source -Output -Mode -Naming -Separator -MaxDepth -MinSizeKB -Filter -Clean -Open`

---

## 12. A Few "Rare" UI Touches

All optional visual layers — no functional impact, no performance cost:

| Effect | Where | Notes |
| --- | --- | --- |
| Scatter → gather | Fullscreen backdrop + title | **Trigger range ≈ the whole page, displacement softly clamped tiny** (grid ≤9px, title ≤24px): reactive everywhere but just a gentle breath, not half-screen flights; larger displacement tints red |
| Inverted ink-dot cursor | Follows mouse | `mix-blend-mode: difference` — black on white, inverting to white over black text |
| Twin delayed rings | Follows mouse | Inner dot tight, outer ring loose; quick movement leaves an ink trail, they merge when you stop |
| Magnetic buttons | Primary buttons | Within 140px the cursor gently "pulls" the button (max 30% offset) |
| Full-row inversion | Tables / history / distribution bars | Hover isn't light gray — the whole row flips to black-on-white |
| Bottom-up fill | Buttons, extension chips | Hover fills the color block bottom-up via `scaleY` |

The feel knobs live on one line of `src/App.jsx`:

```jsx
<SwissFX text="FLAT VIEW" anchorRef={bandRef} titleRadius={180} />
```

- `titleRadius`: disturbance radius of title particles.
- `gridRadius`: grid trigger radius — **omitted = auto screen-diagonal ×0.55 (≈ whole page)**; pass e.g. `145` for local-only.
- Displacement caps are constants atop `SwissFX.jsx`: `MAX_OFF_GRID` / `MAX_OFF_TITLE`.

With the OS "reduce motion" setting on, everything degrades to static automatically.

---

## 13. Project Layout

```
generate_shortcuts/
├─ start.bat                     double-click launcher (deps → build → serve → browse)
├─ src/                          frontend (React 18 + Vite)
│  ├─ App.jsx                    main UI (tabs: Generate / Watch)
│  ├─ api.js                     talks to the local backend
│  ├─ styles.css                 Swiss-minimal styles
│  └─ components/
│     ├─ SwissFX.jsx             scatter/gather particle layer (canvas, auto-idles)
│     ├─ InkCursor.jsx           inverted twin-ring cursor
│     ├─ ViewerPanel.jsx         built-in viewer (balanced-column thumbnails + lightbox)
│     ├─ ThumbImg.jsx            thumbnail <img> (falls back to original on 404; shared by viewer/smart/dupe)
│     ├─ Lightbox.jsx            lightbox component (viewer/smart shared)
│     ├─ SmartPanel.jsx          smart views (rule queries + tag ratings + AI tagging)
│     ├─ DupePanel.jsx           dHash dedup (similar groups / keep-largest / remove from view)
│     ├─ WatchPanel.jsx          resident sync (watch list / status / log)
│     ├─ DirPicker.jsx           directory picker dialog (browsers can't pick local dirs natively; backend enumerates)
│     └─ Starfield.jsx           early starfield concept, kept as backup
├─ server/
│  ├─ index.js                   zero-dependency HTTP service (port 8787); serves dist/ in production
│  ├─ lib/fsutils.js             core: scan / naming / linking / undo / manifests
│  ├─ lib/watcher.js             resident sync: watching / incremental diff / orphan & hide semantics
│  ├─ lib/imgidx.js              image index: header-only dimensions / rule queries / tags & ratings / captions
│  ├─ lib/thumbs.js              thumbnail service: background batches / on-demand fallback (key = NTFS file ID)
│  ├─ lib/thumb-batch-ps.ps1     batch resizing (System.Drawing, 100/batch against memory blowups)
│  ├─ lib/thumb-ps.ps1           single resize (pre-upload downscale for AI tagging)
│  ├─ lib/aitag.js               AI auto-tagging: OpenAI-compatible vision / incremental / overwrite / stop
│  ├─ lib/phash.js               dHash dedup: hash library / union-find clustering / safe removal
│  ├─ lib/hash-ps.ps1            batch grayscale (System.Drawing decoding; requires UTF-8 BOM)
│  ├─ lib/create-shortcuts.ps1   batch .lnk creation (one COM call, far faster than per-file)
│  └─ data/                      config, manifests, watch & index state (config.json, manifests, watches.json, watch-state, img-index.json, img-hash.json, ai.json, ai-tags.json, thumbs/)
├─ scripts/
│  ├─ flat.mjs                   CLI entry (npm run flat)
│  └─ Create-FlatShortcuts.ps1   standalone PowerShell version
├─ _test/phash-e2e.mjs           dedup end-to-end test (node _test/phash-e2e.mjs)
├─ _test/aitag-e2e.mjs           AI tagging end-to-end test (local mock, free) (node _test/aitag-e2e.mjs)
├─ _test/thumbs-e2e.mjs          thumbnails end-to-end test (node _test/thumbs-e2e.mjs)
├─ _test/watch-e2e.mjs           resident sync end-to-end test (node _test/watch-e2e.mjs)
├─ _test/viewer-e2e.mjs          viewer API test (node _test/viewer-e2e.mjs)
└─ demos/galgame-styles/         10 visual style prototypes (for design pickling; unrelated to features)
```

API: `/api/ping` `/api/browse` `/api/scan` `/api/create` `/api/job/:id` `/api/manifests`
`/api/undo` `/api/clear` `/api/open` `/api/readme` `/api/config` `/api/images` `/api/file`
`/api/index/stats|build` `/api/query` `/api/meta`
`/api/hash/stats|build|dupes|remove`
`/api/thumb` `/api/thumb/stats` `/api/thumb/build`
`/api/ai/config` `/api/ai/stats` `/api/ai/tag` `/api/ai/stop`
`/api/watch/list|create|start|stop|sync|purge|delete|log`

---

## 14. FAQ

**Q: Will my originals be touched?**
No. The whole pipeline only reads originals — no moving, renaming, or deleting. Undo deletes links only.

**Q: The output dir computes to 5 GB — is my disk doomed?**
No. That's the sum of logical sizes; hardlinks share data blocks, so actual added usage is 0.

**Q: Why is the original still there after I delete from the flat view?**
Deleting a hardlink removes one name only; the other name (the original) keeps the data alive. Vice versa: delete the original, and the flat-view link still opens.

**Q: Hardlink creation fails even on the same drive?**
The source is probably on exFAT/FAT32/a network drive/a cloud-sync folder, or the filesystem doesn't support it. Switch to `.lnk` mode.

**Q: "Backend not running" error?**
Run `start.bat`, or `node server/index.js` manually, port 8787.

**Q: PowerShell script throws `UnexpectedToken`?**
Windows PowerShell 5.1 parses BOM-less UTF-8 scripts as GBK, and Chinese comments garble. Shipped scripts carry a UTF-8 BOM — keep it if you edit them.

**Q: Batch generation interrupted / stuck?**
For scale: 886 hardlinks take a few minutes. If security software or a sandbox interrupts it, just run again (existing entries are skipped — no duplicates).
