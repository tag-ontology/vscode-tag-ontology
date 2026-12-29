import * as vscode from 'vscode';
import {
  PaletteValidationError,
  choosePalette,
  deletePalette,
  editPalette,
  paletteGroups,
  paletteSelection,
  resizePalette,
  savePalette,
  t,
  tPlural,
  type ViewSettings,
} from 'tag-ontology/view';
import { vt } from './i18n.ts';

/** Register all Tag Ontology color palette QuickPick and InputBox commands. */
export function registerPaletteCommands(
  context: vscode.ExtensionContext,
  deps: {
    getSettings: () => ViewSettings;
    writePalette: (change: Partial<ViewSettings> | undefined, failure?: 'notice.deletePaletteFailed') => Promise<void>;
  },
): void {
  const { getSettings, writePalette } = deps;

  context.subscriptions.push(
    vscode.commands.registerCommand('tagOntology.choosePalette', async () => {
      const settings = getSettings();
      const current = paletteSelection(settings);
      const items = paletteGroups(settings).filter(group => group.options.length).flatMap(group => [
        { label: group.label, kind: vscode.QuickPickItemKind.Separator },
        ...group.options.map(option => ({ label: option.value === current ? `$(check) ${option.label}` : option.label, key: option.value })),
      ]);
      const picked = await vscode.window.showQuickPick(items, { placeHolder: t('settings.colors.palette.desc') });
      if (picked && 'key' in picked && picked.key !== paletteSelection(getSettings())) {
        await writePalette(choosePalette(getSettings(), picked.key));
      }
    }),
    vscode.commands.registerCommand('tagOntology.addPaletteLevel', () => writePalette(resizePalette(getSettings(), 1))),
    vscode.commands.registerCommand('tagOntology.removePaletteLevel', () => writePalette(resizePalette(getSettings(), -1))),
    vscode.commands.registerCommand('tagOntology.setPaletteColor', async () => {
      const palette = getSettings().hierarchyPalette;
      const level = await vscode.window.showQuickPick(palette.map((color, index) => ({
        label: index === 0 ? t('settings.colors.depthRoot') : t('settings.colors.depthLevel', { index }),
        description: color,
        index,
      })), { placeHolder: t('settings.colors.levelColors.name') });
      if (!level) return;
      const color = await vscode.window.showInputBox({
        prompt: level.label,
        value: level.description,
        validateInput: value => /^#[0-9a-f]{6}$/i.test(value.trim()) ? undefined : vt('vscode.invalidColor'),
      });
      // Re-read: the settings may have changed while the input box was open (same checks as the plugin's setPaletteColor).
      const settings = getSettings();
      const next = [...settings.hierarchyPalette];
      const trimmed = color?.trim();
      if (!trimmed || !/^#[0-9a-f]{6}$/i.test(trimmed) || level.index >= next.length || next[level.index] === trimmed) return;
      next[level.index] = trimmed;
      await writePalette(editPalette(settings, next));
    }),
    vscode.commands.registerCommand('tagOntology.savePaletteAs', async () => {
      const name = await vscode.window.showInputBox({
        title: t('palettes.saveTitle'),
        prompt: t('palettes.nameLabel'),
        placeHolder: t('palettes.namePlaceholder'),
        validateInput: value => {
          try {
            savePalette(getSettings(), value);
            return undefined;
          } catch (error) {
            if (error instanceof PaletteValidationError) {
              return t(error.code === 'invalid-name' ? 'palettes.errInvalidName' : 'palettes.errDuplicateName');
            }
            throw error;
          }
        },
      });
      if (name === undefined) return;
      let change: ReturnType<typeof savePalette>;
      try {
        change = savePalette(getSettings(), name);
      } catch (error) {
        if (error instanceof PaletteValidationError) {
          void vscode.window.showErrorMessage(t(error.code === 'invalid-name' ? 'palettes.errInvalidName' : 'palettes.errDuplicateName'));
          return;
        }
        throw error;
      }
      await writePalette(change);
    }),
    vscode.commands.registerCommand('tagOntology.managePalettes', async () => {
      const settings = getSettings();
      if (!settings.savedHierarchyPalettes.length) {
        void vscode.window.showInformationMessage(t('palettes.empty'));
        return;
      }
      const picked = await vscode.window.showQuickPick(settings.savedHierarchyPalettes.map(palette => ({
        label: palette.name,
        description: tPlural('palettes.levelsCount', palette.colors.length),
      })), { title: t('palettes.myPalettes') });
      if (!picked) return;
      const latest = getSettings();
      const active = paletteSelection(latest) === 'saved:' + picked.label;
      const button = t('palettes.deleteButton');
      const answer = await vscode.window.showWarningMessage(
        t('palettes.deleteTitle', { name: picked.label }),
        { modal: true, detail: t(active ? 'palettes.deleteDescActive' : 'palettes.deleteDescInactive') },
        button,
      );
      if (answer === button) await writePalette(deletePalette(latest, picked.label), 'notice.deletePaletteFailed');
    }),
  );
}
