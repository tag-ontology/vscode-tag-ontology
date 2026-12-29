import { statSync } from 'node:fs';
import { join } from 'node:path';
import { findVault, readProjectSettings, readVaultSettings } from 'tag-ontology/vault';

/** Default folder/glob exclusions applied when a workspace has no `.tow/config.json`. */
export const DEFAULT_EXCLUDE: readonly string[] = Object.freeze(['node_modules', 'dist', 'build', 'out', 'coverage']);

/** Project document scope resolved from `.tow/config.json` or unconfigured defaults. */
export interface ProjectScope {
  configured: boolean;
  exclude: string[];
  docs: string[];
}

/** Read the project scope from `<root>/.tow/config.json`, or the defaults when there is no such file. */
export function readProjectScope(root: string): ProjectScope {
  const settings = readProjectSettings(root);
  return settings ? { configured: true, ...settings } : { configured: false, exclude: [...DEFAULT_EXCLUDE], docs: [] };
}

/**
 * Throw when the settings of `root` are there but can't be used. What they leave out is then unknown, and so is the
 * dictionary they name, so nothing may be written.
 */
export function requireSettings(root: string): void {
  const vault = findVault({ cwd: root, home: root, env: {}, root });
  if (vault && vault.layout !== 'plain') readVaultSettings(vault.root, vault.layout);
  // A file named .tow holds no settings.
  else if (statSync(join(root, '.tow'), { throwIfNoEntry: false })?.isDirectory()) readProjectScope(root);
}
