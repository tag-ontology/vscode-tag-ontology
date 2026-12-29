import {
  FOCUS_MODES,
  PALETTE_PRESETS,
  TAG_SIZE_BASES,
  TAG_SIZE_MODES,
  sanitizeViewSettings,
  type ViewSettings,
} from 'tag-ontology/view';
import type { GraphSettingsPatch } from '../messages.ts';

/** Build the view settings from VS Code's `tagOntology.*` values; `key` is the part after `tagOntology.`. */
export function readSettings(get: (key: string) => unknown): ViewSettings {
  const mode = get('colors.mode');
  const focusMode = get('focusMode');
  return sanitizeViewSettings(
    {
      language: get('language'),
      kebabNames: get('kebabNames'),
      customColors: mode === 'single' || mode === 'depth',
      hierarchyColors: mode === 'depth',
      hierarchyPalettePreset: get('colors.palette'),
      hierarchyPalette: get('colors.levelColors'),
      savedHierarchyPalettes: get('colors.savedPalettes'),
      tagColor: get('colors.tagColor'),
      titleAccent: get('colors.titleAccent'),
      tagListStyle: get('sidebar.tagListStyle'),
      focus: get('focus.enabled'),
      focusDescendants: get('focus.descendants'),
      focusNotes: get('focus.notes'),
      ...(focusMode !== undefined && { focusMode }),
      tagSizeMode: get('tagSizeMode'),
      tagSizeBasis: get('tagSizeBasis'),
      noteLinkSize: get('noteLinkSize'),
      enableTree: get('views.tree'),
      enableTreeHorizontal: get('views.treeHorizontal'),
      enable3d: get('views.graph3d'),
      enableExplorer: get('views.explorer'),
    },
    '.vscode',
  );
}

/** Map a graph display settings patch onto validated `tagOntology.*` configuration keys. */
export function settingUpdates(patch: GraphSettingsPatch): Record<string, unknown> {
  const updates: Record<string, unknown> = {};
  if (patch.tagSizeMode !== undefined && TAG_SIZE_MODES.includes(patch.tagSizeMode)) {
    updates.tagSizeMode = patch.tagSizeMode;
  }
  if (patch.tagSizeBasis !== undefined && TAG_SIZE_BASES.includes(patch.tagSizeBasis)) {
    updates.tagSizeBasis = patch.tagSizeBasis;
  }
  if (typeof patch.noteLinkSize === 'boolean') {
    updates.noteLinkSize = patch.noteLinkSize;
  }
  if (patch.focusMode !== undefined && FOCUS_MODES.includes(patch.focusMode)) {
    updates.focusMode = patch.focusMode;
  }
  return updates;
}

/**
 * Map a core palette change onto `tagOntology.*` keys (the part after `tagOntology.`).
 * 'custom' and 'saved:…' selections are not written: readSettings derives them from the colors.
 */
export function paletteUpdates(change: Partial<ViewSettings>): Record<string, unknown> {
  const updates: Record<string, unknown> = {};
  if (change.hierarchyPalettePreset !== undefined && Object.hasOwn(PALETTE_PRESETS, change.hierarchyPalettePreset)) {
    updates['colors.palette'] = change.hierarchyPalettePreset;
  }
  if (change.hierarchyPalette) updates['colors.levelColors'] = change.hierarchyPalette;
  if (change.savedHierarchyPalettes) updates['colors.savedPalettes'] = change.savedHierarchyPalettes;
  return updates;
}
