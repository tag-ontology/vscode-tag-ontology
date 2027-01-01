# Changelog

## Unreleased

## 0.5.0 — 2027-01-02

Fixes automatic refresh on note saves and connected vault edits, adds live alias collision warnings, alias counting guidance, and cycle-prevention hints, and clarifies kebab-case validation. Built on `tag-ontology` `0.11.0` and `@tag-ontology/ui` `0.2.1`. Requires VS Code `1.90.0+`.

### Added

- **Alias collision warnings:** Warn live in the tag edit form when an alias matches an existing canonical tag, another tag's alias, or duplicates another alias on the same tag (without blocking Save).
- **Alias counting guidance:** Show a hint on tags with aliases explaining that aliases are search-only and flagging notes tagged with an alias instead of the canonical tag.
- **Cycle-prevention hints:** Show why a searched tag is excluded from parent/child pickers when adding it would create a cycle, link to itself, or duplicate an existing link.

### Fixed

- **Automatic refresh on note edits and connected vault changes:** Watch the active connected vault folder for external edits and trigger reloads on VS Code document saves, so tag counts and open tag details update without running Reload.
- **Alias candidates in Dictionary check and New tag:** Exclude alias spellings from New tag suggestions and the Dictionary check "Not in dictionary" list.
- **Kebab-case error message:** Clarified that kebab-case restricts names to ASCII `a–z`, `0–9`, and `-` and pointed to the setting to turn off for other scripts.

[Full changelog](https://github.com/tag-ontology/vscode-tag-ontology/compare/0.4.0...0.5.0)

## 0.4.0 — 2026-12-30

Hardens workspace trust, virtual vault note access, webview isolation, and Unicode NFC matching while improving graph performance, light theme rendering, and 2D context menus. Built on `tag-ontology` `0.10.0` and `@tag-ontology/ui` `0.2.0`. Requires VS Code `1.90.0+`.

### Added

- **2D graph node context menu:** Right-clicking a tag node in 2D layouts now offers Expand/Collapse (when it has children) and Center; right-clicking a note opens the document.
- **Workspace Trust declaration:** Declares `untrustedWorkspaces` as unsupported so VS Code waits for trust before scanning workspace notes, running Git checks, or writing `.tow/` metadata.

### Changed & Performance

- **Light theme & modern CSS colors:** Removed the legacy dark-only theme reader so `@tag-ontology/ui` resolves VS Code light themes (`vscode-light`) and modern CSS colors (`color-mix`, `oklch`, `light-dark`).
- **Faster scanning, watching, and rendering:** Uses indexed link resolution (`createLinkResolver`) once per scan, scopes the file watcher to configured `docs`/`exclude` rules, suppresses redundant reloads after the extension's own writes, memoizes Home and Dictionary check views, lazily initializes the 2D graph canvas, disposes WebGL resources when leaving 3D mode, and stops duplicating third-party license banners across lazy graph chunks.
- **Dynamic multi-root workspace handling:** Tracks workspace folder changes dynamically, updating the "first folder only" status bar item and rebinding the file watcher automatically.
- **Inherited core & UI improvements:**
  - `tag-ontology` `0.10.0`: faster inverted search indexing and descendant weight caching, stricter symlink/path boundary checks on overlay renames, and Unicode NFC/NFD parity across layers, palettes, and settings.
  - `@tag-ontology/ui` `0.2.0`: lazy 3D thick-link cylinders, in-place dashed line updates, batched Explorer redraws, capped hidden 3D label caching, and per-slider debounce timers.

### Fixed

- **Vault note & path hardening:** `tag-ontology-vault:` documents now enforce vault boundaries, regular-file checks, and configured vault scope (failing closed on unreadable settings); opening notes re-verifies path containment; `setUpProject` rejects symlinked `tow/tags.md` manuals escaping the vault.
- **Webview isolation & message validation:** Tightened CSP (`base-uri 'none'; form-action 'none';`), minimized absolute filesystem paths sent to webviews, validated tag-rewrite messages against empty/control characters, and guarded Explorer group records against prototype-pollution keys.
- **Unicode NFC/NFD parity:** Concept imports, alias collision checks, rename-note prompts, sidebar history, and Explorer group filters now match NFC and NFD forms consistently.
- **Missing icons, lazy loaders & save ordering:** Added the 5 missing Lucide icons used by `@tag-ontology/ui`, caught chunk-load errors and re-checked feature flags in lazy graph loaders, queued/cleared Mind Map center requests across mode switches, recovered file watching if initial load failed, and awaited reloads before confirming saves to avoid flashing stale state.
- **Symlinked overlay files:** Updating tags through a symlinked `.tow/documents.json` leading outside the project now fails with `LinkError` and leaves both the symlink and target untouched.

[Full changelog](https://github.com/tag-ontology/vscode-tag-ontology/compare/0.3.5...0.4.0)

## 0.3.5 — 2026-12-29

Built on `tag-ontology` `0.9.1` and `@tag-ontology/ui` `0.1.8`. Requires VS Code `1.90.0+`.

### Fixed

- **Korean and accented names on USB disks:** On exFAT and FAT32 disks macOS lists such names in another form, so tags in `.tow/` and the folders in the settings didn't match the notes. They now match in either form, also for the folders that are left out.
- **A full disk:** When renaming a tag failed and the dictionary had to be put back, a full disk could leave the dictionary empty. It now stays whole.
- **Settings that can't be read:** When `config.json` in `.tow/` or `tow/` was broken, renaming a tag also changed the documents that it leaves out. Nothing is written now until the file is corrected, and the message says what is wrong with it.

[Full changelog](https://github.com/tag-ontology/vscode-tag-ontology/compare/0.3.4...0.3.5)

## 0.3.4 — 2026-12-29

Built on `tag-ontology` `0.7.2` and `@tag-ontology/ui` `0.1.6`. Requires VS Code `1.90.0+`.

### Fixed

- **Links in `.tow/`:** When `.tow/` or a file in it was a link, renaming a tag, saving or creating the dictionary could write to a file outside the project. A linked file is now replaced by one in the project, also when it led to another file there. When `.tow/` itself (or a vault's `tow/`) leads out of the opened folder, neither it nor the notes are changed and a message says why; replace the link with a folder.
- **A rename changes everything or nothing:** The notes and `.tow/` are checked before the dictionary is saved, and when a write fails, all of them are put back. A file in `.tow/` that is malformed, not UTF-8 or read-only stops the rename and is named. A note that can't be changed (not UTF-8, read-only, or behind a link) keeps its tags in `.tow/` too.
- **Windows:** A folder counted as another one when it was written in another way, such as `d:` for `D:` or with a short name, so an opened vault could show up as its own connected vault. Messages write paths with `/`. The extension is now tested on Windows too.
- **Links that lead nowhere:** Creating a dictionary where such a link was in the way did nothing, or showed an error of the system. The message now names the link.

[Full changelog](https://github.com/tag-ontology/vscode-tag-ontology/compare/0.3.3...0.3.4)

## 0.3.3 — 2026-12-29

Built on `tag-ontology` `0.7.2` and `@tag-ontology/ui` `0.1.6`. Requires VS Code `1.90.0+`.

### Fixed

- **Changing a tag in your notes did nothing:** Since 0.3.0, renaming a tag with the "also update notes" option renamed it only in the dictionary, and the pencil in **Dictionary check** had no effect. Both now change the notes.
- **Tags in `.tow/` are changed too:** Documents whose tags are in `.tow/documents.json` or `.tow/documents.local.json` follow the new name together with the notes.

[Full changelog](https://github.com/tag-ontology/vscode-tag-ontology/compare/0.3.2...0.3.3)

## 0.3.2 — 2026-12-28

Built on `tag-ontology` `0.7.2` and `@tag-ontology/ui` `0.1.6`. Requires VS Code `1.90.0+`.

### Fixed

- **Changing a tag in your notes could change other frontmatter:** When you renamed a tag with the "also update notes" option, or replaced an alias in **Dictionary check**, the whole frontmatter was written again. Long numbers and numbers with a leading zero lost digits (`zip: 01234` became `1234`), and spacing changed. Now only the tag itself changes.

[Full changelog](https://github.com/tag-ontology/vscode-tag-ontology/compare/0.3.1...0.3.2)

## 0.3.1 — 2026-12-24

Built on `tag-ontology` `0.7.1` and `@tag-ontology/ui` `0.1.5`. Requires VS Code `1.90.0+`.

### Fixed

- **Graph center force:** The 2D and 3D sliders use the same nonlinear response and default center force as Obsidian’s built-in Graph view.

[Full changelog](https://github.com/tag-ontology/vscode-tag-ontology/compare/0.3.0...0.3.1)

## 0.3.0 — 2026-12-20

Adds opt-in note tag rewriting on rename, polished Dictionary check quick actions, 3D drag focus parity, and switches the license to Apache-2.0. Built on `tag-ontology` `0.7.0` and `@tag-ontology/ui` `0.1.4`. Requires VS Code `1.90.0+`.

### Added

- **Opt-in note tag rewriting on rename:** When renaming a tag used by project notes in the sidebar, an opt-in checkbox (off by default) lets you also update matching YAML frontmatter `tags` and body inline `#tag` tokens across those notes while preserving comments, code blocks, math, links, HTML, BOM, and line endings.
- **Dictionary check quick actions & tag pills:** Separated the four check sections with clear collapsible headers, rendered tag names as styled `.tag` pills, added an inline `+` button to add unregistered tags directly to the dictionary, and added a confirmed inline replace action for alias spellings (hidden automatically on read-only connected vaults).

### Changed & Performance

- **License:** Switched **Tag Ontology** for VS Code from MIT to **Apache-2.0** with a `NOTICE` file bundled in the `.vsix`.

### Fixed

- **3D drag focus preservation:** Dragging a node in 3D graph now keeps its focus highlight and dimmed background locked until release, matching 2D graph behavior.

[Full changelog](https://github.com/tag-ontology/vscode-tag-ontology/compare/0.2.1...0.3.0)

## 0.2.1 — 2026-12-20

Built on `tag-ontology` `0.6.1` and `@tag-ontology/ui` `0.1.3`. Requires VS Code `1.90.0+`.

### Fixed

- **Light & custom theme backgrounds:** Resolved arbitrary CSS theme colors (`#fff`, `white`, `hsl(... calc(...))`, `oklch()`, `color-mix()`, `light-dark()`) via browser-computed fallback and added `.vscode-light` fallback palettes across 2D, 3D, and Explorer views.
- **3D zoomed-out focus labels:** Restricted forced zoomed-out labels in 3D view to the active focused/hovered node, matching 2D behavior so distant neighbors obey the text fade threshold.
- **2D focus draw order:** Reordered 2D rendering so unfocused (faded) nodes draw behind highlighted edges while focused/center nodes draw on top.

[Full changelog](https://github.com/tag-ontology/vscode-tag-ontology/compare/0.2.0...0.2.1)

## 0.2.0 — 2026-12-18

Migrates all graph views onto the shared `@tag-ontology/ui` engine and code-splits secondary modes for faster 2D startup. Built on `tag-ontology` `0.6.0` and `@tag-ontology/ui` `0.1.2`. Requires VS Code `1.90.0+`.

### Added

- **Shared `@tag-ontology/ui` graph engine:** Unified 2D, Mind map, 3D, Ontology explorer, depth legend, and the 3-section gear settings panel—adding collision-aware 2D physics, sharper zoom-faded labels, live slider value readouts, and compact `↺` section-header reset icons on **Display** and **Forces**.

### Changed & Performance

- **Lazy-loaded secondary graph modes:** Code-split 3D, Mind map, and Ontology explorer into on-demand bundles so the default 2D graph opens with a ~198 KB entry bundle instead of 1.7 MB upfront under the same strict CSP.
- **Documentation & branding:** Refreshed the extension icon (`media/icon.png`), aligned `README.md` with the ecosystem philosophy, and split the detailed commands/settings reference into `docs/reference.md`.

[Full changelog](https://github.com/tag-ontology/vscode-tag-ontology/compare/0.1.4...0.2.0)

## 0.1.4 — 2026-12-14

- Floated the sidebar **Open Graph** button as a bottom-center outline pill that hides while a graph tab or tag form is open, and opens the last active graph mode directly without an extra focus redraw.
- Cached 2D graph node colors per highlight/theme change and skipped 3D instance color re-upload during position-only drag and simulation frames.

## 0.1.3 — 2026-12-14

- Added a centered **Open Graph** footer button in the sidebar so the graph can be opened with one click.
- Added the unified Tag Ontology ecosystem icon (`media/icon.png`) for Visual Studio Marketplace and Open VSX, and polished `README.md` with store badges, install links, and updated settings/commands reference.

## 0.1.2 — 2026-12-14

- Built on `tag-ontology` 0.5.0: added tag node sizing modes (`visible`, `cumulative`, `expanded`), sizing basis (`tag`, `link`, `tag+link`), note link-scaling toggle (`noteLinkSize`), and unified 6-option Focus mode (`focusMode`) across 2D, 3D, Mind map, graph Display controls, and VS Code settings in all 11 languages.
- Fixed Focus edge highlighting for unfocused links touching the focused tag and prevented collapsed direct-note rollup leaks; added 3D behind-camera label culling and zero-allocation shape checks.

## 0.1.1 — 2026-12-09

- No TOW needed to start: a folder without a dictionary shows Create empty dictionary, as in the Obsidian plugin, and the button sets up `.tow/` (config, documents and dictionary, kept out of Git) as `tow project init` does in local mode; a folder already set up gets only the dictionary. An empty dictionary offers Add the first tag, Review tags found in notes and Import tags from the vault. The "Not a TOW project yet" notice and its Set up project button are gone; the Set Up Project command remains.

- Use the shared empty dictionary guide from `tag-ontology` 0.4.1 in all 11 supported languages.

## 0.1.0 — 2026-12-09

First release, built on `tag-ontology` 0.4.0.

- Extension skeleton: project/vault dictionary discovery, document collection, save and import pipeline, Reload / Set Up Project / Create Dictionary commands.
- Sidebar dictionary panel: search, home (root and all tags), tag details with back/forward history, edit form (add, edit, rename, delete preview, conflict detection), dictionary check. Settings for language, kebab-case names, colors and tag list style; UI in 11 languages. Open project documents; switch to a connected vault, open its notes read-only and import concepts into the project.
- Depth color palettes: choose, resize, set a level's color, save and delete palettes (settings `colors.levelColors`, `colors.savedPalettes` and commands).
- 2D graph panel (`Tag Ontology: Open Graph`): Force, Vertical tree, and Horizontal tree layouts; toolbar (Notes, Related, Check, Collapse/Expand all, Fit, Re-center), depth color legend, gear controls (Filters, Display, Forces), focus and tree view settings, `workspaceState` persistence, and bidirectional sidebar sync.
- Mind map & Ontology explorer (beta): added Mind map branch view (`minZoom` fit/anchor, start screen, right-click open in new tab) and card-based Ontology explorer (`Tag Ontology: Open Ontology Explorer`, `views.explorer`, context menus, SVG tag/note/group cards, and sidebar note/group views).
- 3D graph (beta): added Three.js / WebGL 3D force-directed graph mode (`Tag Ontology: Open 3D graph`, `views.graph3d`, instanced spheres and arrows, thick cylinder links, perspective-scaled `SpriteText` labels, depth fog, drag-tension spring-back, and camera flight).
- Distribution & packaging: added GitHub Actions release workflow (Visual Studio Marketplace via `vsce` with Trusted Publishing (OIDC), Open VSX via `ovsx` with PAT or Trusted Publishing, SLSA VSIX provenance attestation, draft GitHub Release), `scripts/check-release.mjs`, bundled third-party license notices (`scripts/notices.mjs`), Marketplace metadata, and release documentation.
