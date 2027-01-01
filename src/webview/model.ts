import { Ontology, isShapeIssue, usage, type Issue } from 'tag-ontology';
import {
  aliasCollisionMessages,
  aliasTaggedNotes,
  groupNonCanonical,
  groupRedundant,
  hierarchyColor,
  letterGroups,
  nameSuggestions,
  pickerExclusionHint,
  pickerSuggestions,
  searchSuggestions,
  type ListKey,
  type NonCanonicalGroup,
  type RedundantGroup,
  type ViewSettings,
} from 'tag-ontology/view';
import type { GraphMode, Snapshot, Source } from '../messages.ts';
import { current, type History } from './history.ts';

export { aliasCollisionMessages, aliasTaggedNotes, letterGroups, nameSuggestions, pickerExclusionHint, pickerSuggestions, searchSuggestions, type ListKey };

export interface Loaded { key: string; missing: boolean; model?: Ontology; error?: string }

/** Builds the ontology of a snapshot. A dictionary that does not load keeps the last model of the same folder, so forms and the check stay usable. */
export function loadModel(snapshot: Snapshot, last: Loaded | undefined): Loaded {
  const key = `${snapshot.source}\0${snapshot.root}`;
  if (!snapshot.dictionary.exists) return { key, missing: true };
  try {
    return { key, missing: false, model: new Ontology(snapshot.raw, snapshot.documents) };
  } catch (error) {
    const kept = last?.key === key ? last.model : undefined;
    return { key, missing: false, ...kept && { model: kept }, error: snapshot.issues.find(isShapeIssue)?.message ?? (error as Error).message };
  }
}

/** Hierarchy depth color, then the picked color, then the theme accent. */
export function tagColor(settings: ViewSettings, model: Ontology | undefined, tag?: string): string {
  if (settings.customColors && settings.hierarchyColors && model && tag) {
    const color = hierarchyColor(model, tag, settings.hierarchyPalette);
    if (color) return color;
  }
  return settings.tagColor || 'var(--color-accent)';
}

export interface CheckSections {
  problems: Issue[];
  unregistered: { tag: string; notes: string[]; similar: string[] }[];
  aliases: NonCanonicalGroup[];
  broader: RedundantGroup[];
  unused: string[];
}

export function checkSections(model: Ontology, snapshot: Snapshot): CheckSections {
  let found: ReturnType<typeof usage> | undefined;
  try { found = usage(snapshot.raw, snapshot.documents); } catch { /* the dictionary has errors; the model's own findings remain */ }
  const aliases = new Set([...model.entries.values()].flatMap(entry => entry.aliases.map(alias => alias.normalize('NFC').toLowerCase())));
  const unregistered = found
    ? found.unregistered
    : [...model.unregistered]
        .filter(([tag]) => !aliases.has(tag.normalize('NFC').toLowerCase()))
        .map(([tag, notes]) => ({ tag, notes, similar: [] }));
  return {
    problems: snapshot.issues,
    unregistered,
    aliases: found ? groupNonCanonical(found.nonCanonical) : [],
    broader: found ? groupRedundant(found.redundant) : [],
    unused: model.unused,
  };
}

export interface Button { shown: boolean; enabled: boolean; active: boolean }
export type GraphButtonMode = 'open' | 'expand' | 'collapse' | 'leaf';
export interface NavState {
  back: boolean;
  forward: boolean;
  add: Button;
  edit: Button;
  check: Button;
  graph: Button & { mode: GraphButtonMode };
  search: boolean;
}

export function navState({
  history,
  source,
  loaded,
  form,
  graphOpen,
  graphMode,
  expanded,
}: {
  history: History;
  source: Source;
  loaded: Loaded | undefined;
  form?: 'new' | 'edit';
  graphOpen?: boolean;
  graphMode?: GraphMode;
  expanded?: ReadonlySet<string>;
}): NavState {
  const view = current(history), model = loaded?.model;
  // Forms start from the last dictionary that loaded, so they wait while the file is missing or broken.
  const ready = !!model && !loaded.missing && loaded.error === undefined, writable = source === 'project';
  let graph: NavState['graph'];
  if (!graphOpen) {
    graph = { shown: true, enabled: !!model, active: false, mode: 'open' };
  } else if (graphMode !== 'explorer' && view.kind === 'tag' && model && (model.children.get(view.tag)?.length ?? 0) > 0) {
    const active = expanded?.has(view.tag) ?? false;
    graph = { shown: true, enabled: true, active, mode: active ? 'collapse' : 'expand' };
  } else {
    graph = { shown: true, enabled: false, active: false, mode: 'leaf' };
  }
  return {
    back: history.at > 0,
    forward: history.at < history.views.length - 1,
    add: { shown: writable, enabled: ready, active: form === 'new' },
    edit: { shown: writable, enabled: ready && view.kind === 'tag' && model.entries.has(view.tag), active: form === 'edit' },
    check: { shown: true, enabled: !!model, active: view.kind === 'check' },
    graph,
    // Searching would only leave the form, so the box steps aside while one is open.
    search: form === undefined,
  };
}
