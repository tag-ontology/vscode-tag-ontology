import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { compareIssues, isIncludedNote, validate, type Issue } from 'tag-ontology';
import {
  SettingsError,
  findVault,
  inDocs,
  isSamePlace,
  pathWithin,
  plainPath,
  readDictionary,
  readVaultSettings,
  realPlace,
  type VaultLayout,
  type VaultSettings,
} from 'tag-ontology/vault';
import { dictionaryLocation, type DictionaryLocation } from './dictionary.ts';
import { collectDocuments, type DocumentInfo } from './documents.ts';
import { DEFAULT_EXCLUDE, readProjectScope } from './project.ts';
import { vaultExcludes } from './vault.ts';

/** Whether a snapshot represents the opened project folder or its connected vault. */
export type Source = 'project' | 'vault';

/** Document scan scope used to keep file watching and vault reads consistent with `readSnapshot`. */
export interface SnapshotScope {
  exclude: string[];
  docs: string[];
}

/** Complete read-only view of a project or vault folder sent to the webview. */
export interface Snapshot {
  source: Source;
  root: string;
  dictionary: DictionaryLocation;
  raw: unknown;
  hash: string | null;
  documents: DocumentInfo[];
  issues: Issue[];
  errors: string[];
  configured: boolean;
  vault: string | null;
  scope?: SnapshotScope;
}

const WATCHED_FILES = new Set([
  '.tow/config.json',
  '.tow/documents.json',
  '.tow/documents.local.json',
  'tow/config.json',
  'tow.json',
]);

function toPosix(path: string): string {
  return path.replaceAll('\\', '/');
}

function globToRegExp(glob: string): RegExp {
  return new RegExp(`^${glob
    .replace(/^\.\//, '')
    .replace(/\/$/, '')
    .replace(/\*{3,}/g, '**')
    .replace(/(?:\*\*\/)+\*\*/g, '**')
    .replace(/\*\*\/|\*\*|\*|\?|[.+^${}()|[\]\\]/g,
      token => token === '**/' ? '(?:.*/)?' : token === '**' ? '.*' : token === '*' ? '[^/]*' : token === '?' ? '[^/]' : `\\${token}`)}$`);
}

function isExcluded(path: string, exclude: readonly string[]): boolean {
  const patterns = [...new Set(exclude.flatMap(glob => [glob, glob.normalize('NFC')]))].map(globToRegExp);
  const matches = (part: string): boolean => patterns.some(pattern => pattern.test(part) || pattern.test(part.normalize('NFC')));
  return path.split('/').some((_, i, parts) => matches(parts.slice(0, i + 1).join('/')));
}

function resolveScope(root: string): {
  configured: boolean;
  config: VaultSettings | null;
  scope: SnapshotScope;
  errors: string[];
} {
  const errors: string[] = [];
  let layout: VaultLayout = 'plain';
  try {
    layout = findVault({ cwd: root, home: root, env: {}, root })?.layout ?? 'plain';
  } catch (error) {
    if (!(error instanceof SettingsError)) {
      throw error;
    }
    errors.push(error.message);
    return {
      configured: true,
      config: null,
      scope: { exclude: [], docs: [] },
      errors,
    };
  }
  if (layout !== 'plain') {
    try {
      const config = readVaultSettings(root, layout);
      return {
        configured: true,
        config,
        scope: { exclude: vaultExcludes(root, config), docs: [] },
        errors,
      };
    } catch (error) {
      if (!(error instanceof SettingsError)) {
        throw error;
      }
      errors.push(error.message);
      return {
        configured: true,
        config: null,
        scope: { exclude: [], docs: [] },
        errors,
      };
    }
  }

  const configured = existsSync(join(root, '.tow', 'config.json'));
  try {
    const projectScope = readProjectScope(root);
    return {
      configured,
      config: null,
      scope: { exclude: projectScope.exclude, docs: projectScope.docs },
      errors,
    };
  } catch (error) {
    if (!(error instanceof SettingsError)) {
      throw error;
    }
    errors.push(error.message);
    return {
      configured,
      config: null,
      scope: { exclude: [...DEFAULT_EXCLUDE], docs: [] },
      errors,
    };
  }
}

function readDictionarySnapshot(
  root: string,
  config: VaultSettings | null,
): { dictionary: DictionaryLocation; raw: unknown; hash: string | null; issues: Issue[] } {
  const dictionary = dictionaryLocation(root, config);
  if (!dictionary.exists) {
    return { dictionary, raw: undefined, hash: null, issues: [] };
  }
  const file = readDictionary(dictionary.file);
  const issues = [...file.issues];
  if (file.raw !== undefined) {
    issues.push(...validate(file.raw));
  }
  return { dictionary, raw: file.raw, hash: file.hash, issues };
}

function resolveConnectedVault(
  root: string,
  source: Source,
  env: Readonly<Record<string, string | undefined>>,
  home: string,
  errors: string[],
): string | null {
  if (source !== 'project') {
    return null;
  }
  try {
    const found = findVault({ cwd: root, env, home });
    return found && !isSamePlace(found.root, root) ? found.root : null;
  } catch (error) {
    if (!(error instanceof SettingsError)) {
      throw error;
    }
    if (!errors.includes(error.message)) {
      errors.push(error.message);
    }
    return null;
  }
}

/**
 * Read a {@link Snapshot} of the project or vault at `root`.
 * Config, overlay, and vault-connection errors are collected in `errors` without aborting the snapshot.
 */
export function readSnapshot(
  root: string,
  source: Source,
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir(),
): Snapshot {
  const realRoot = realPlace(root);
  const { configured, config, scope, errors } = resolveScope(realRoot);
  const dict = readDictionarySnapshot(realRoot, config);
  const collected = collectDocuments(realRoot, scope);
  errors.push(...collected.errors);
  const vault = resolveConnectedVault(realRoot, source, env, home, errors);

  return {
    source,
    root: realRoot,
    dictionary: dict.dictionary,
    raw: dict.raw,
    hash: dict.hash,
    documents: collected.documents,
    issues: [...dict.issues, ...collected.issues].sort(compareIssues),
    errors,
    configured,
    vault,
    scope,
  };
}

/** Return whether a root-relative path is a file whose changes affect `snapshot`. */
export function isWatched(path: string, snapshot: Snapshot): boolean {
  const relativePath = toPosix(path);
  if (WATCHED_FILES.has(relativePath) || relativePath === toPosix(relative(snapshot.root, snapshot.dictionary.file))) {
    return true;
  }
  if (!isIncludedNote(relativePath)) {
    return false;
  }
  if (snapshot.scope) {
    if (!inDocs(relativePath, snapshot.scope.docs)) return false;
    if (isExcluded(relativePath, snapshot.scope.exclude)) return false;
  }
  return true;
}

/** Return whether a root-relative path could let a failed initial scan recover once created or fixed. */
export function isWatchedWithoutSnapshot(path: string): boolean {
  const relativePath = toPosix(path);
  return (
    WATCHED_FILES.has(relativePath) ||
    relativePath === '.tow/tag-dictionary.json' ||
    relativePath === 'tow/tag-dictionary.json' ||
    isIncludedNote(relativePath)
  );
}

/** Absolute file of a document listed in `snapshot`, or `null` for any path not in its `documents`. */
export function documentFile(snapshot: Snapshot, path: string): string | null {
  return snapshot.documents.some(document => document.path === path) ? join(snapshot.root, path) : null;
}

/**
 * Resolve `filePath` as a readable, in-scope regular note inside `vaultRoot`, or `null` if it escapes,
 * is not a regular Markdown note, or lies outside the vault's configured scope (failing closed on unreadable settings).
 */
export function vaultNoteFile(vaultRoot: string, filePath: string, loadedVault?: Snapshot): string | null {
  const rel = pathWithin(vaultRoot, filePath);
  if (!rel || !isIncludedNote(rel)) {
    return null;
  }
  const real = realPlace(filePath);
  if (!(statSync(real, { throwIfNoEntry: false })?.isFile() ?? false)) {
    return null;
  }
  const plainRel = plainPath(vaultRoot, rel);
  if (loadedVault && isSamePlace(loadedVault.root, vaultRoot)) {
    return loadedVault.documents.some(doc => doc.path === plainRel || doc.path === rel) ? real : null;
  }
  const { scope, errors } = resolveScope(realPlace(vaultRoot));
  if (errors.length > 0) {
    return null;
  }
  if (!inDocs(plainRel, scope.docs) || isExcluded(plainRel, scope.exclude)) {
    return null;
  }
  return real;
}

/** Root-relative POSIX path of `file` when it is an included note inside `root`, otherwise `null`. */
export function noteInRoot(root: string, file: string): string | null {
  const rel = toPosix(relative(root, file));
  if (rel === '' || isAbsolute(rel) || rel.split('/')[0] === '..') {
    return null;
  }
  return isIncludedNote(rel) ? rel : null;
}
