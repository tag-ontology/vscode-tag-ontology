import type { Change, RawDictionary } from 'tag-ontology';
import { FOCUS_MODES, TAG_SIZE_BASES, TAG_SIZE_MODES } from 'tag-ontology/view';
import type {
  DatedNote,
  GraphMode,
  GraphSettingsPatch,
  GraphStatePatch,
  GraphWebviewMessage,
  WebviewMessage,
} from '../messages.ts';
import { isRecord } from './vault.ts';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isChange(value: unknown): value is Change {
  if (!isRecord(value) || typeof value.kind !== 'string') {
    return false;
  }
  if (value.kind === 'delete') {
    return typeof value.tag === 'string';
  }
  if (value.kind === 'add') {
    return isRecord(value.draft);
  }
  if (value.kind === 'edit') {
    return typeof value.tag === 'string' && isRecord(value.draft);
  }
  return false;
}

function isNoteRewrite(value: unknown): value is { from: string; to: string; paths: string[] } {
  return (
    isRecord(value) &&
    typeof value.from === 'string' &&
    typeof value.to === 'string' &&
    value.from.trim().length > 0 &&
    value.to.trim().length > 0 &&
    !/[\r\n\0]/.test(value.from) &&
    !/[\r\n\0]/.test(value.to) &&
    Array.isArray(value.paths) &&
    value.paths.every(path => typeof path === 'string')
  );
}

function isGraphMode(value: unknown): value is GraphMode {
  return (
    value === 'force' ||
    value === 'mindmap' ||
    value === 'tree' ||
    value === 'tree-horizontal' ||
    value === '3d' ||
    value === 'explorer'
  );
}

function isDatedNote(value: unknown): value is DatedNote {
  return isRecord(value) && typeof value.path === 'string' && typeof value.mtime === 'number' && Number.isFinite(value.mtime);
}

function asGroupsRecord(value: unknown): Record<string, DatedNote[]> | null {
  if (!isRecord(value)) return null;
  const groups = Object.create(null) as Record<string, DatedNote[]>;
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) return null;
    const items = value[key];
    if (!Array.isArray(items) || !items.every(isDatedNote)) return null;
    groups[key] = items;
  }
  return groups;
}

/** Validate and narrow an untrusted message received from the sidebar webview. */
export function asWebviewMessage(raw: unknown): WebviewMessage | null {
  if (!isRecord(raw) || typeof raw.type !== 'string') {
    return null;
  }
  switch (raw.type) {
    case 'ready':
    case 'create-dictionary':
    case 'fit-graph':
      return { type: raw.type };
    case 'import-concept':
      return typeof raw.tag === 'string' ? { type: 'import-concept', tag: raw.tag } : null;
    case 'show':
      return raw.source === 'project' || raw.source === 'vault' ? { type: 'show', source: raw.source } : null;
    case 'open-document':
      return (raw.source === 'project' || raw.source === 'vault') && typeof raw.path === 'string'
        ? { type: 'open-document', source: raw.source, path: raw.path }
        : null;
    case 'save-change':
      return isChange(raw.change) && isRecord(raw.base)
        ? {
          type: 'save-change',
          change: raw.change,
          base: raw.base as RawDictionary,
          ...(isNoteRewrite(raw.rewriteNotes) && { rewriteNotes: raw.rewriteNotes }),
        }
        : null;
    case 'rewrite-notes':
      return isNoteRewrite(raw) ? { type: 'rewrite-notes', from: raw.from, to: raw.to, paths: raw.paths } : null;
    case 'open-graph':
      return raw.tag === undefined || typeof raw.tag === 'string'
        ? { type: 'open-graph', ...(raw.tag !== undefined && { tag: raw.tag }) }
        : null;
    case 'select-tag':
      return raw.tag === null || typeof raw.tag === 'string'
        ? { type: 'select-tag', tag: raw.tag }
        : null;
    case 'reveal-tag':
    case 'toggle-expand':
      return typeof raw.tag === 'string' ? { type: raw.type, tag: raw.tag } : null;
    case 'take-out-notes':
      return typeof raw.tag === 'string' && Array.isArray(raw.paths) && raw.paths.every((p): p is string => typeof p === 'string')
        ? { type: 'take-out-notes', tag: raw.tag, paths: raw.paths }
        : null;
    default:
      return null;
  }
}

function asGraphStatePatch(raw: Record<string, unknown>): GraphStatePatch {
  const patch: GraphStatePatch = {};
  if (isGraphMode(raw.layout)) {
    patch.layout = raw.layout;
  }
  if (Array.isArray(raw.expanded)) {
    patch.expanded = raw.expanded.filter((tag): tag is string => typeof tag === 'string');
  }
  if (typeof raw.showNotes === 'boolean') {
    patch.showNotes = raw.showNotes;
  }
  if (typeof raw.showRelated === 'boolean') {
    patch.showRelated = raw.showRelated;
  }
  if (isRecord(raw.filters)) {
    patch.filters = {
      ...(typeof raw.filters.search === 'string' && { search: raw.filters.search }),
      ...(typeof raw.filters.orphans === 'boolean' && { orphans: raw.filters.orphans }),
    };
  }
  if (isRecord(raw.display)) {
    patch.display = {
      ...(typeof raw.display.arrows === 'boolean' && { arrows: raw.display.arrows }),
      ...(typeof raw.display.textFadeThreshold === 'number' && { textFadeThreshold: raw.display.textFadeThreshold }),
      ...(typeof raw.display.nodeSize === 'number' && { nodeSize: raw.display.nodeSize }),
      ...(typeof raw.display.linkThickness === 'number' && { linkThickness: raw.display.linkThickness }),
      ...(typeof raw.display.perspectiveLabels === 'boolean' && { perspectiveLabels: raw.display.perspectiveLabels }),
      ...(typeof raw.display.labelSize === 'number' && { labelSize: raw.display.labelSize }),
    };
  }
  if (isRecord(raw.forces)) {
    patch.forces = {
      ...(typeof raw.forces.center === 'number' && { center: raw.forces.center }),
      ...(typeof raw.forces.repel === 'number' && { repel: raw.forces.repel }),
      ...(typeof raw.forces.link === 'number' && { link: raw.forces.link }),
      ...(typeof raw.forces.distance === 'number' && { distance: raw.forces.distance }),
      ...(typeof raw.forces.dragTension === 'boolean' && { dragTension: raw.forces.dragTension }),
    };
  }
  return patch;
}

const isOneOf = <T extends string>(value: unknown, choices: readonly T[]): value is T =>
  typeof value === 'string' && choices.includes(value as T);

function asGraphSettingsPatch(raw: Record<string, unknown>): GraphSettingsPatch {
  return {
    ...(isOneOf(raw.tagSizeMode, TAG_SIZE_MODES) && { tagSizeMode: raw.tagSizeMode }),
    ...(isOneOf(raw.tagSizeBasis, TAG_SIZE_BASES) && { tagSizeBasis: raw.tagSizeBasis }),
    ...(typeof raw.noteLinkSize === 'boolean' && { noteLinkSize: raw.noteLinkSize }),
    ...(isOneOf(raw.focusMode, FOCUS_MODES) && { focusMode: raw.focusMode }),
  };
}

/** Validate and narrow an untrusted message received from a graph webview panel. */
export function asGraphWebviewMessage(raw: unknown): GraphWebviewMessage | null {
  if (!isRecord(raw) || typeof raw.type !== 'string') {
    return null;
  }
  switch (raw.type) {
    case 'graph-ready':
    case 'open-check':
    case 'save-palette':
      return { type: raw.type };
    case 'save-state':
      return isRecord(raw.patch) ? { type: 'save-state', patch: asGraphStatePatch(raw.patch) } : null;
    case 'update-settings':
      return isRecord(raw.patch) ? { type: 'update-settings', patch: asGraphSettingsPatch(raw.patch) } : null;
    case 'mindmap-expanded':
      return Array.isArray(raw.expanded)
        ? { type: 'mindmap-expanded', expanded: raw.expanded.filter((tag): tag is string => typeof tag === 'string') }
        : null;
    case 'click-tag':
      return typeof raw.tag === 'string' && typeof raw.double === 'boolean'
        ? { type: 'click-tag', tag: raw.tag, double: raw.double }
        : null;
    case 'open-document':
      return (raw.source === 'project' || raw.source === 'vault') && typeof raw.path === 'string'
        ? { type: 'open-document', source: raw.source, path: raw.path }
        : null;
    case 'show-note':
      return typeof raw.path === 'string' ? { type: 'show-note', path: raw.path } : null;
    case 'show-group':
      return typeof raw.tag === 'string' && !FORBIDDEN_KEYS.has(raw.tag) && Array.isArray(raw.notes) && raw.notes.every(isDatedNote)
        ? { type: 'show-group', tag: raw.tag, notes: raw.notes }
        : null;
    case 'update-groups': {
      const groups = asGroupsRecord(raw.groups);
      return groups ? { type: 'update-groups', groups } : null;
    }
    case 'choose-palette':
      return typeof raw.key === 'string' ? { type: 'choose-palette', key: raw.key } : null;
    case 'set-palette-color':
      return typeof raw.depth === 'number' && Number.isInteger(raw.depth) && typeof raw.color === 'string'
        ? { type: 'set-palette-color', depth: raw.depth, color: raw.color }
        : null;
    case 'open-graph': {
      if (raw.layout !== undefined && !isGraphMode(raw.layout)) {
        return null;
      }
      if (raw.newTab !== undefined && typeof raw.newTab !== 'boolean') {
        return null;
      }
      return {
        type: 'open-graph',
        ...(raw.layout !== undefined && { layout: raw.layout }),
        ...(raw.newTab !== undefined && { newTab: raw.newTab }),
      };
    }
    default:
      return null;
  }
}
