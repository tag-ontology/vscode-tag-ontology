import { readProjectSettings } from 'tag-ontology/vault';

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
