import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import type { Change, Issue, RawDictionary } from 'tag-ontology';
import {
  OVERLAY_FILES, OverlayError, WriteError, createLinkResolver, inDocs, isInside, noteWrite, overlayIssues, planOverlayRename, readDictionary, readOverlay, readText, replaceFile, scan, shownPath, writeAll, type LinkResolver,
} from 'tag-ontology/vault';
import { rewriteNoteTag } from 'tag-ontology/view';
import { saveChanges, type SaveResult } from './dictionary.ts';
import { requireSettings } from './project.ts';
import { errorMessage } from './vault.ts';

/** Collected note metadata with merged tags, resolved intra-project document links, and optional mtime. */
export interface DocumentInfo {
  path: string;
  tags: string[];
  links: string[];
  mtime?: number;
}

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

function resolveDocumentLinks(resolver: LinkResolver, from: string, targets: readonly string[]): string[] {
  const resolved: string[] = [];
  const seen = new Set<string>();
  for (const target of targets) {
    const hit = resolver.resolve(from, target);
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
  const resolver = createLinkResolver(collectedPaths);
  const { overlay, errors } = readExistingOverlay(root);

  const documents = notes.map(note => ({
    path: note.path,
    tags: [...new Set([...note.tags, ...note.bodyTags, ...(overlay.get(note.path) ?? [])])],
    links: resolveDocumentLinks(resolver, note.path, note.links),
    mtime: fileMtime(join(root, note.path)),
  }));

  const scanIssues = scanned.issues.filter(item => item.path === undefined || inDocs(item.path, scope.docs));
  const issues = [...scanIssues, ...overlayIssues(root, overlay, new Set(collectedPaths))];

  return { documents, issues, errors };
}

/** A change of one tag in documents: in their text, in `.tow/`, or in both. */
export interface TagRewrite {
  /** Documents that can't be read as UTF-8 or written, and those that a link leads out of the folder. Both keep all their tags. */
  left: string[];
  outside: string[];
  /** Write it, and return the documents that changed. When something can't be written, everything is put back and it throws. */
  save: () => string[];
}

/** Work out changing `from` to `to` in the documents at `paths`, and check that it can be written, before anything is. */
export function planTagRewrite(root: string, from: string, to: string, paths: readonly string[]): TagRewrite {
  named(root, () => { requireSettings(root); });
  const left: string[] = [], outside: string[] = [], able: string[] = [];
  const notes: Array<{ path: string; file: string; before: string; after: string }> = [];
  for (const path of paths) {
    const file = join(root, path);
    // The note can have become a link since the last scan, which leaves links out.
    if (!isInside(root, file)) {
      outside.push(path);
      continue;
    }
    try {
      // Strict: a note in another encoding would lose the characters that are not UTF-8.
      const before = readText(file), { changed, text } = rewriteNoteTag(before, from, to);
      if (changed) {
        accessSync(file, constants.W_OK);
        notes.push({ path, file, before, after: text });
      }
      able.push(path);
    } catch {
      left.push(path);
    }
  }
  const overlay = named(root, () => {
    const plan = planOverlayRename(root, from, to, able);
    for (const { file } of plan.writes) {
      for (const path of [dirname(file), file]) accessSync(path, constants.W_OK);
    }
    return plan;
  });
  return {
    left, outside,
    save: () => named(root, () => {
      writeAll([...notes.map(note => noteWrite(note.file, note.before, note.after)), ...overlay.writes]);
      return [...new Set([...notes.map(note => note.path), ...overlay.paths])];
    }),
  };
}

/** Run `work`, and say of a file that stops it that nothing was changed, or which files could not be put back. */
function named<T>(root: string, work: () => T): T {
  try {
    return work();
  } catch (error) {
    const stuck = error instanceof WriteError ? error.stuck.map(file => shownPath(root, file)) : [];
    const where = error instanceof WriteError ? `${shownPath(root, error.file)} can't be written: ` : '';
    // Paths of the core's messages are whole; the user knows the ones in the folder.
    const message = OVERLAY_FILES.reduce((text, name) => text.replaceAll(join(root, name), name), errorMessage(error)).replaceAll(root + sep, '');
    if (message.startsWith('Nothing was')) throw error;
    throw new Error(stuck.length > 0 ? `${where}${message}. These could not be put back: ${stuck.join(', ')}.` : `Nothing was changed: ${where}${message}`, { cause: error });
  }
}

/** Save a renamed tag in the dictionary and then in the documents. When those can't be written, the dictionary is put back. */
export function saveRename(
  root: string, file: string, changes: readonly Change[], base: RawDictionary, rewrite: TagRewrite,
): { result: SaveResult; updated: string[] } {
  const before = existsSync(file) ? readFileSync(file) : null;
  const result = saveChanges(root, file, changes, base);
  if (!result.ok) return { result, updated: [] };
  try {
    return { result, updated: rewrite.save() };
  } catch (error) {
    let message = errorMessage(error);
    try {
      if (before !== null && readDictionary(file).hash === result.hash) replaceFile(file, before);
    } catch {
      message += ` The dictionary has the new name already and could not be put back: ${shownPath(root, file)}.`;
    }
    return { result: { ok: false, reason: 'invalid', message }, updated: [] };
  }
}
