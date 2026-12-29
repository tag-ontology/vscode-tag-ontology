import { existsSync, readdirSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { PARA, type VaultSettings } from 'tag-ontology/vault';

/** @internal Format an unknown thrown value into a concise message. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** @internal Return whether `error` carries the given Node errno code. */
export function isErrno(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Return sorted `scan` exclude globs that limit note discovery to the vault's configured scope. */
export function vaultExcludes(root: string, config: VaultSettings): string[] {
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
