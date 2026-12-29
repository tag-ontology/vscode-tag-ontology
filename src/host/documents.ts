import { existsSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Issue, RawDictionary } from 'tag-ontology';
import { OverlayError, overlayIssues, readOverlay, resolveLink, scan, writeDictionary } from 'tag-ontology/vault';
import { inDocs } from './project.ts';
import { readUtf8, requireInside } from './vault.ts';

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

/**
 * Replace the tag `from` with `to` in the overlay entries of `paths`, ignoring case and a leading `#`, and return the
 * paths that changed. Everything else in an entry stays. A file whose shape is wrong is left alone, as is a missing one.
 */
export function rewriteOverlayTags(root: string, from: string, to: string, paths: readonly string[]): string[] {
  const wanted = new Set(paths);
  const old = from.toLowerCase();
  const changed = new Set<string>();
  for (const name of OVERLAY_FILES) {
    const file = join(root, name);
    if (!existsSync(file)) continue;
    try {
      readOverlay(root, [name]);
    } catch (error) {
      if (error instanceof OverlayError) continue;
      throw error;
    }
    const text = readUtf8(file);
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
    // The one-entry-per-line form that TOW writes too. A link is replaced, not followed: one that came with a project
    // could lead to a file outside it.
    requireInside(root, dirname(file));
    writeDictionary(file, entries as unknown as RawDictionary, { eol: text.includes('\r\n') ? '\r\n' : '\n' });
    for (const path of here) changed.add(path);
  }
  return [...changed];
}
