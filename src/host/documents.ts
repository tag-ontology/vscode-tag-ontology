import { accessSync, constants, existsSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Issue, RawDictionary } from 'tag-ontology';
import { OverlayError, overlayIssues, readOverlay, resolveLink, scan, writeDictionary } from 'tag-ontology/vault';
import { rewriteNoteTag } from 'tag-ontology/view';
import { inDocs } from './project.ts';
import { errorMessage, isInsideReal, readUtf8, requireInside } from './vault.ts';

/** Collected note metadata with merged tags, resolved intra-project document links, and optional mtime. */
export interface DocumentInfo {
  path: string;
  tags: string[];
  links: string[];
  mtime?: number;
}

/** Project-relative overlay tag files read in merge precedence order. */
export const OVERLAY_FILES = ['.tow/documents.json', '.tow/documents.local.json'] as const;

function readExistingOverlay(root: string): { overlay: Map<string, string[]>; errors: string[] } {
  const files = OVERLAY_FILES.filter(file => existsSync(join(root, file)));
  if (files.length === 0) {
    return { overlay: new Map(), errors: [] };
  }
  try {
    return { overlay: readOverlay(root, files), errors: [] };
  } catch (error) {
    if (!(error instanceof OverlayError)) {
      throw error;
    }
    return { overlay: new Map(), errors: [error.message] };
  }
}

function resolveDocumentLinks(collectedPaths: readonly string[], from: string, targets: readonly string[]): string[] {
  const resolved: string[] = [];
  const seen = new Set<string>();
  for (const target of targets) {
    const hit = resolveLink(collectedPaths, from, target);
    if (hit !== null && !seen.has(hit)) {
      seen.add(hit);
      resolved.push(hit);
    }
  }
  return resolved;
}

function fileMtime(file: string): number {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

/**
 * Scan notes under `root`, apply `scope` exclusions and `docs` prefixes, merge overlay tags,
 * resolve links among collected notes, and return documents with scan/overlay issues and errors.
 */
export function collectDocuments(
  root: string,
  scope: { exclude: readonly string[]; docs: readonly string[] },
): { documents: DocumentInfo[]; issues: Issue[]; errors: string[] } {
  const scanned = scan(root, { exclude: [...scope.exclude] });
  const notes = scanned.notes.filter(note => inDocs(note.path, scope.docs));
  const collectedPaths = notes.map(note => note.path);
  const { overlay, errors } = readExistingOverlay(root);

  const documents = notes.map(note => ({
    path: note.path,
    tags: [...new Set([...note.tags, ...note.bodyTags, ...(overlay.get(note.path) ?? [])])],
    links: resolveDocumentLinks(collectedPaths, note.path, note.links),
    mtime: fileMtime(join(root, note.path)),
  }));

  const scanIssues = scanned.issues.filter(item => item.path === undefined || inDocs(item.path, scope.docs));
  const issues = [...scanIssues, ...overlayIssues(root, overlay, new Set(collectedPaths))];

  return { documents, issues, errors };
}

/** A change of the tags in `.tow/` that is worked out and checked, but not written yet. */
export interface OverlayPlan {
  /** The documents whose tags change. */
  paths: string[];
  save: () => void;
}

/**
 * Work out replacing the tag `from` with `to` in the overlay entries of `paths`, ignoring case and a leading `#`.
 * Everything else in an entry stays. A file whose shape is wrong is left alone, as is a missing one. Throws when a file
 * can't be changed, before any is.
 */
export function planOverlayTags(root: string, from: string, to: string, paths: readonly string[]): OverlayPlan {
  const wanted = new Set(paths);
  const old = from.toLowerCase();
  const changed = new Set<string>();
  const saves: Array<() => void> = [];
  for (const name of OVERLAY_FILES) {
    const file = join(root, name);
    if (!existsSync(file)) continue;
    let text: string;
    try {
      text = readUtf8(file);
    } catch (error) {
      throw new Error(`Nothing was changed: ${name} can't be read as UTF-8 text (${errorMessage(error)}).`, { cause: error });
    }
    try {
      readOverlay(root, [name]);
    } catch (error) {
      if (error instanceof OverlayError) continue;
      throw error;
    }
    const entries = JSON.parse(text) as Record<string, { tags: string[] }>;
    const here: string[] = [];
    for (const [key, entry] of Object.entries(entries)) {
      const path = key.replace(/^\.\//, '');
      const plain = (tag: string): string => tag.trim().replace(/^#/, '').toLowerCase();
      if (!wanted.has(path) || !entry.tags.some(tag => plain(tag) === old)) continue;
      // An entry that has the new tag already, in any case, keeps its own.
      let present = old !== to.toLowerCase() && entry.tags.some(tag => plain(tag) === to.toLowerCase());
      entry.tags = entry.tags.flatMap(tag => {
        if (plain(tag) !== old) return [tag];
        if (present) return [];
        present = true;
        return [to];
      });
      here.push(path);
    }
    if (here.length === 0) continue;
    requireInside(root, dirname(file));
    accessSync(dirname(file), constants.W_OK);
    for (const path of here) changed.add(path);
    // The one-entry-per-line form that TOW writes too. A link is replaced, not followed: one that came with a project
    // could lead to a file outside it.
    saves.push(() => { writeDictionary(file, entries as unknown as RawDictionary, { eol: text.includes('\r\n') ? '\r\n' : '\n' }); });
  }
  return { paths: [...changed], save: () => { for (const save of saves) save(); } };
}

/** A change of one tag in documents: in their text, in `.tow/`, or in both. */
export interface TagRewrite {
  /** Documents that can't be read as UTF-8 or written, and those that a link leads out of the folder. Both keep all their tags. */
  left: string[];
  outside: string[];
  /** Write it, and return the documents that changed. Puts the notes back and throws when `.tow/` can't be written. */
  save: () => string[];
}

/** Work out changing `from` to `to` in the documents at `paths`, and check that it can be written, before anything is. */
export function planTagRewrite(root: string, from: string, to: string, paths: readonly string[]): TagRewrite {
  const left: string[] = [], outside: string[] = [], able: string[] = [];
  const notes: Array<{ path: string; file: string; before: string; after: string }> = [];
  for (const path of paths) {
    const file = join(root, path);
    // The note can have become a link since the last scan, which leaves links out.
    if (!isInsideReal(root, file)) {
      outside.push(path);
      continue;
    }
    try {
      // Strict: a note in another encoding would lose the characters that are not UTF-8.
      const before = readUtf8(file), { changed, text } = rewriteNoteTag(before, from, to);
      if (changed) {
        accessSync(file, constants.W_OK);
        notes.push({ path, file, before, after: text });
      }
      able.push(path);
    } catch {
      left.push(path);
    }
  }
  const overlay = planOverlayTags(root, from, to, able);
  return {
    left, outside,
    save: () => {
      const written: typeof notes = [];
      try {
        for (const note of notes) {
          writeFileSync(note.file, note.after, 'utf8');
          written.push(note);
        }
        overlay.save();
      } catch (error) {
        for (const { file, before } of written) writeFileSync(file, before, 'utf8');
        throw error;
      }
      return [...new Set([...notes.map(note => note.path), ...overlay.paths])];
    },
  };
}
