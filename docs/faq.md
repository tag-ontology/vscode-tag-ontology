# Frequently Asked Questions (FAQ)

## Does this extension work in Cursor, Windsurf, VSCodium, and Antigravity?

Yes. **Tag Ontology for VS Code** is published to both [Open VSX](https://open-vsx.org/extension/namhyeonko/tag-ontology) and [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=namhyeonko.tag-ontology) under the ID `namhyeonko.tag-ontology`.

## Does Tag Ontology modify my Markdown or source files?

Not unless you ask it to. Edits in the sidebar are written to the tag dictionary JSON (`tow/tag-dictionary.json`, `.tow/tag-dictionary.json`, or `Tag-Dictionary.json`).

You can choose to change a tag in your project's Markdown notes in two places:

- **Renaming a tag:** a checkbox, off by default, also updates the notes that use the tag.
- **Dictionary check:** the pencil next to an alias replaces it in your notes with the dictionary name, after you confirm.

Both change the frontmatter `tags` and inline `#tag`s. When a frontmatter tag changes, the spacing and line breaks of the rest of that frontmatter may change too; its values stay the same. Code files are never edited.

## Will `.tow/` pollute my project's Git history?

No. You can keep `.tow/documents.local.json` local or add `.tow/` to `.git/info/exclude` (or `.gitignore`) if you want purely private project tags, or commit `.tow/tag-dictionary.json` when your team wants to share a controlled vocabulary.

## Can I use the extension without Obsidian?

Yes. The extension works on any folder containing Markdown files—documentation repos, wikis, or codebases—without requiring Obsidian to be installed.

## Why is the connected Obsidian vault read-only in VS Code?

When you are working inside a code project, the connected vault is intentionally browsed **read-only** so project work never accidentally mutates your personal vault. You can still **import** concepts (along with their `broader` ancestor chain) from your vault into your project's `.tow/tag-dictionary.json`. To edit your vault's dictionary directly, open the vault folder itself as the workspace.

## Does the 3D view slow down startup?

No. Heavy `@tag-ontology/ui` graph renderers (`graph3d`, `mindmap`, `explorer`) are code-split and lazy-loaded only when you switch to those modes, keeping extension activation and 2D Force graph startup fast.

## Does the extension collect telemetry or make network requests?

No. Everything runs locally on your machine using the bundled `tag-ontology` core and `@tag-ontology/ui` renderers.
