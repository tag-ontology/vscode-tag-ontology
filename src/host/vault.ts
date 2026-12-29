import { existsSync, readdirSync, readFileSync, lstatSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { ConfigError } from './project.ts';

/** Recognized TOW vault layout variants. */
export type VaultLayout = 'tow' | 'dot' | 'legacy' | 'plain';

/** Effective TOW vault configuration merged over layout defaults. */
export type VaultConfig = Record<
  | 'projects'
  | 'areas'
  | 'resources'
  | 'archives'
  | 'projectArchive'
  | 'tagDictionary'
  | 'categoryDictionary'
  | 'inbox'
  | 'attachments'
  | 'dailyNotes'
  | 'misc'
  | 'scope',
  string
>;

/** Resolved vault connection returned by {@link findVault}. */
export interface ConnectedVault {
  root: string;
  source: 'ancestor' | 'TOW_VAULT' | 'user';
}

const DEFAULTS: VaultConfig = {
  projects: '01_Projects',
  areas: '02_Areas',
  resources: '03_Resources',
  archives: '04_Archives',
  projectArchive: 'archive',
  tagDictionary: 'Tag-Dictionary.json',
  categoryDictionary: 'Category-Dictionary.md',
  inbox: '00_Inbox',
  attachments: '99_Etc/attachments',
  dailyNotes: '02_Areas/daily-notes',
  misc: '99_Etc',
  scope: 'para',
};

const TOW_DEFAULTS: VaultConfig = {
  ...DEFAULTS,
  tagDictionary: 'tow/tag-dictionary.json',
  categoryDictionary: 'tow/category-dictionary.json',
};

const DOT_DEFAULTS: VaultConfig = {
  ...DEFAULTS,
  tagDictionary: '.tow/tag-dictionary.json',
  categoryDictionary: '.tow/category-dictionary.json',
};

const PARA = ['projects', 'areas', 'resources', 'archives'] as const;
const FOLDER_KEYS = new Set(['projects', 'areas', 'resources', 'archives', 'projectArchive', 'inbox', 'misc']);
const WORKFLOW_PATHS = new Set(['attachments', 'dailyNotes']);
const DICTIONARY_PATHS = new Set(['categoryDictionary', 'tagDictionary']);
const SCOPES = ['para', 'vault'] as const;
const CONFIG_KEYS = new Set(Object.keys(DEFAULTS));
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** @internal Format an unknown thrown value into a concise message. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** @internal Return whether `error` carries the given Node errno code. */
export function isErrno(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

/** @internal Read a file as strict UTF-8, throwing on invalid byte sequences like Python. */
export function readUtf8(path: string): string {
  return UTF8_DECODER.decode(readFileSync(path));
}

/** @internal Resolve symlinks along the longest existing prefix, matching Python `Path.resolve()`. */
export function resolvePath(path: string, realPath: (path: string) => string = realpathSync): string {
  const abs = resolve(path);
  const tail: string[] = [];
  let current = abs;
  for (;;) {
    try {
      const real = realPath(current);
      return tail.length > 0 ? join(real, ...tail.reverse()) : real;
    } catch {
      const parent = dirname(current);
      if (parent === current) {
        return abs;
      }
      tail.push(basename(current));
      current = parent;
    }
  }
}

/** @internal Return whether `child` is `parent` or inside `parent`, matching Python `is_relative_to`. */
export function isRelativeTo(child: string, parent: string): boolean {
  // `relative` ignores case on Windows, where VS Code writes d: and links lead to D:.
  const from = relative(parent, child);
  return from === '' || !(from === '..' || from.startsWith(`..${sep}`) || isAbsolute(from));
}

/**
 * One name for a place, only to compare it with another: on Windows a folder also has a short name (RUNNER~1). Files are
 * never opened by it, because it turns a network drive (`Z:`) into the server's path, which VS Code may refuse.
 */
function comparable(path: string): string {
  return resolvePath(path, item => {
    try {
      return realpathSync.native(item);
    } catch {
      return realpathSync(item);
    }
  });
}

/** Whether `file` lies in `root` with every link on its way followed. */
export function isInsideReal(root: string, file: string): boolean {
  return isRelativeTo(comparable(file), comparable(root));
}

/** Whether two paths lead to the same folder. */
export function isSameFolder(a: string, b: string): boolean {
  return relative(comparable(a), comparable(b)) === '';
}

/** `path` as the messages show it, with / on Windows too, as TOW writes it. */
export function shown(root: string, path: string): string {
  return relative(root, path).split(sep).join('/');
}

/** The first link on the way from `root` to `path`, or `path` itself: what the user has to replace. */
function linkTo(root: string, path: string): string {
  let at = root;
  for (const part of relative(root, path).split(sep)) {
    at = join(at, part);
    if (lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink()) break;
  }
  return shown(root, at);
}

/** Why `files`, which a link leads out of `root`, were left as they are. It says nothing about other files. */
export function leadsOutMessage(root: string, files: readonly string[]): string {
  const names = files.map(file => shown(root, file)), links = [...new Set(files.map(file => linkTo(root, file)))];
  const why = names.join() === links.join() ? ', which is a link that leads' : `, because ${links.join(', ')} is a link that leads`;
  return `Left as it is: ${names.join(', ')}${why} out of the opened folder. Replace the link with a file or folder of its own.`;
}

/**
 * Throw when `folder` lies outside `root`, or can't be reached, because of a link. A project from somewhere else can
 * hold a link, such as `.tow/` itself, that leads a write to any file of the user.
 */
export function requireInside(root: string, folder: string): void {
  if (!isInsideReal(root, folder)) throw new Error(`Nothing was written. ${leadsOutMessage(root, [folder])}`);
  for (let at = folder; at !== root && dirname(at) !== at; at = dirname(at)) requireTarget(root, at);
}

/** Throw when `path` is a link to something that does not exist. */
export function requireTarget(root: string, path: string): void {
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() && !existsSync(path)) {
    throw new Error(`Nothing was written: ${shown(root, path)} is a link to something that does not exist. Remove the link first.`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function configKind(path: string): string | null {
  let raw: unknown;
  try {
    raw = JSON.parse(readUtf8(path));
  } catch {
    return null;
  }
  if (!isRecord(raw)) {
    return null;
  }
  return typeof raw.kind === 'string' ? raw.kind : null;
}

function isEmptyPluginDictionary(path: string): boolean {
  let value: unknown;
  try {
    value = JSON.parse(readUtf8(path));
  } catch {
    return false;
  }
  return isRecord(value) && Object.keys(value).length === 0;
}

function isLegacyVault(folder: string): boolean {
  if (isFile(join(folder, 'tow.json')) || isFile(join(folder, 'Category-Dictionary.md'))) {
    return true;
  }
  const tagDictionary = join(folder, 'Tag-Dictionary.json');
  return isFile(tagDictionary) && !isEmptyPluginDictionary(tagDictionary);
}

/** Return the first recognized TOW vault layout for `folder`, or `'plain'` when none matches. */
export function vaultLayout(folder: string): VaultLayout {
  if (configKind(join(folder, 'tow', 'config.json')) === 'vault') {
    return 'tow';
  }
  if (configKind(join(folder, '.tow', 'config.json')) === 'vault') {
    return 'dot';
  }
  if (isLegacyVault(folder)) {
    return 'legacy';
  }
  return 'plain';
}

function validateSetting(key: string, value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new ConfigError(`${key}: must be a non-empty string`);
  }
  if (FOLDER_KEYS.has(key) && (value.includes('/') || value === '.' || value === '..')) {
    throw new ConfigError(`${key}: must be a single folder name, without '/'`);
  }
  if (key === 'scope' && value !== 'para' && value !== 'vault') {
    throw new ConfigError(`scope: must be one of ${SCOPES.join(', ')}`);
  }
  if (DICTIONARY_PATHS.has(key) && value.endsWith('/')) {
    throw new ConfigError(`${key}: must name a file, without a trailing '/'`);
  }
  if (WORKFLOW_PATHS.has(key) || DICTIONARY_PATHS.has(key)) {
    const parts = value.split('/').filter(part => part !== '' && part !== '.');
    if (isAbsolute(value) || value.startsWith('/') || parts.includes('..') || parts.length === 0) {
      throw new ConfigError(`${key}: must be a vault-relative path without '..'`);
    }
  }
  return value;
}

function loadConfig(raw: unknown, defaults: VaultConfig): VaultConfig {
  if (!isRecord(raw)) {
    throw new ConfigError('must be a JSON object');
  }
  if (Object.hasOwn(raw, 'kind') && raw.kind !== 'vault') {
    throw new ConfigError('kind: must be "vault"');
  }

  const unknown = Object.keys(raw)
    .filter(key => key !== 'kind' && !CONFIG_KEYS.has(key))
    .sort();
  if (unknown.length > 0) {
    throw new ConfigError(`unknown keys: ${unknown.join(', ')}`);
  }

  const settings: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === 'kind') {
      continue;
    }
    settings[key] = validateSetting(key, value);
  }
  return { ...defaults, ...settings };
}

/** Read and validate the vault config at `root`, merged over its layout defaults. */
export function readVaultConfig(root: string): VaultConfig {
  const layout = vaultLayout(root);
  const folder = layout === 'tow' ? 'tow' : layout === 'dot' ? '.tow' : null;
  let relPath: string;
  let defaults: VaultConfig;
  if (folder !== null) {
    relPath = `${folder}/config.json`;
    defaults = layout === 'tow' ? TOW_DEFAULTS : DOT_DEFAULTS;
  } else if (layout === 'legacy') {
    relPath = 'tow.json';
    defaults = DEFAULTS;
    if (!existsSync(join(root, relPath))) {
      return { ...DEFAULTS };
    }
  } else {
    return { ...DEFAULTS };
  }

  try {
    const raw: unknown = JSON.parse(readUtf8(join(root, relPath)));
    return loadConfig(raw, defaults);
  } catch (error) {
    if (error instanceof ConfigError) {
      throw new ConfigError(`${relPath}: ${error.message}`, { cause: error });
    }
    throw new ConfigError(`${relPath}: ${errorMessage(error)}`, { cause: error });
  }
}

/** Return sorted `scan` exclude globs that limit note discovery to the vault's configured scope. */
export function vaultExcludes(root: string, config: VaultConfig): string[] {
  // ponytail: names are passed as globs, so a folder name containing * ? [ may match differently.
  // If a vault needs that, ask for an escaping rule in the CLI contract.
  const excluded = isDir(join(root, 'tow')) ? ['tow'] : [];
  if (config.scope === 'vault') {
    const outside = extname(config.categoryDictionary) === '.md' ? [config.categoryDictionary] : [];
    return [...excluded, ...outside]
      .filter(entry => entry === 'tow' || existsSync(join(root, entry)))
      .sort();
  }

  const keep = new Set(PARA.map(key => config[key]));
  const outside = new Set<string>(excluded);
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || keep.has(entry.name) || entry.name === 'tow') {
      continue;
    }
    if (
      entry.isDirectory() ||
      (entry.isSymbolicLink() && isDir(join(root, entry.name))) ||
      extname(entry.name) === '.md'
    ) {
      outside.add(entry.name);
    }
  }
  return [...outside].sort();
}

function upward(start: string, home: string): string[] {
  const ancestors: string[] = [];
  let current = resolvePath(start);
  const homeRoot = resolvePath(home);
  const underHome = isInsideReal(homeRoot, current);
  while (!(underHome && isSameFolder(current, homeRoot))) {
    ancestors.push(current);
    const parent = dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return ancestors;
}

function expandUser(value: string, home: string): string {
  if (value === '~') {
    return home;
  }
  if (value.startsWith('~/') || (sep !== '/' && value.startsWith(`~${sep}`))) {
    return join(home, value.slice(2));
  }
  return value;
}

function configuredVault(
  value: string,
  cwd: string,
  source: ConnectedVault['source'],
  home: string,
): ConnectedVault {
  const expanded = expandUser(value, home);
  const candidate = isAbsolute(expanded) ? expanded : resolve(cwd, expanded);
  const root = resolvePath(candidate);
  if (!isDir(root)) {
    throw new ConfigError(`configured vault does not exist or is not a directory: ${root}`);
  }
  return { root, source };
}

function readUserConfig(home: string): string | null {
  const configPath = join(home, '.tow', 'config.json');
  let text: string;
  try {
    text = readUtf8(configPath);
  } catch (error) {
    if (isErrno(error, 'ENOENT')) {
      return null;
    }
    throw new ConfigError(`invalid user config ${configPath}: ${errorMessage(error)}`, { cause: error });
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new ConfigError(`invalid user config ${configPath}: ${errorMessage(error)}`, { cause: error });
  }

  if (!isRecord(raw)) {
    throw new ConfigError(`invalid user config ${configPath}: expected {"kind": "user", "vault": <absolute path>}`);
  }
  const keys = Object.keys(raw);
  const vault = raw.vault;
  if (
    keys.length !== 2 ||
    !Object.hasOwn(raw, 'kind') ||
    !Object.hasOwn(raw, 'vault') ||
    raw.kind !== 'user' ||
    typeof vault !== 'string' ||
    !isAbsolute(vault)
  ) {
    throw new ConfigError(`invalid user config ${configPath}: expected {"kind": "user", "vault": <absolute path>}`);
  }
  return vault;
}

/**
 * Resolve the connected TOW vault from `cwd` ancestors (excluding `home` itself), then `TOW_VAULT`,
 * then `<home>/.tow/config.json`. Returns `null` when nothing is configured.
 */
export function findVault(
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
  home: string,
): ConnectedVault | null {
  for (const folder of upward(cwd, home)) {
    if (vaultLayout(folder) !== 'plain') {
      return configuredVault(folder, cwd, 'ancestor', home);
    }
  }
  const envVault = env.TOW_VAULT;
  if (envVault) {
    return configuredVault(envVault, cwd, 'TOW_VAULT', home);
  }
  const userVault = readUserConfig(home);
  if (userVault !== null) {
    return configuredVault(userVault, cwd, 'user', home);
  }
  return null;
}
