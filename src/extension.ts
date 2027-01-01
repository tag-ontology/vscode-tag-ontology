import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import * as vscode from 'vscode';
import { Ontology, isWellFormed } from 'tag-ontology';
import { SettingsError, isInside, leadsOutMessage, pathWithin, shownPath } from 'tag-ontology/vault';
import { getLocale, resolveLocale, setLocale, t, tPlural, type ViewSettings } from 'tag-ontology/view';
import { GraphPanelManager, type PendingSidebarView } from './graph-panels.ts';
import { importChanges, missingBroader, saveChanges } from './host/dictionary.ts';
import { planTagRewrite, saveRename, type TagRewrite } from './host/documents.ts';
import { asWebviewMessage } from './host/messages.ts';
import { paletteUpdates, readSettings, settingUpdates } from './host/settings.ts';
import { ensureDictionary, setUpProject } from './host/setup.ts';
import {
  documentFile,
  isWatched,
  isWatchedWithoutSnapshot,
  readSnapshot,
  vaultNoteFile,
  type Snapshot,
  type Source,
} from './host/snapshot.ts';
import type { GraphState } from './host/state.ts';
import { errorMessage } from './host/vault.ts';
import { vt } from './i18n.ts';
import type { GraphSettingsPatch, HostMessage } from './messages.ts';
import { registerPaletteCommands } from './palette-commands.ts';

/** URI scheme of the read-only virtual documents that show connected-vault notes. */
const VAULT_SCHEME = 'tag-ontology-vault';
const SELF_WRITE_GRACE_MS = 1000;

/** The documents at `paths` that the last scan found; the webview can't name others. */
function planNotes(snapshot: Snapshot, { from, to, paths }: { from: string; to: string; paths: readonly string[] }): TagRewrite {
  return planTagRewrite(snapshot.root, from, to, paths.filter(path => documentFile(snapshot, path) !== null));
}

function showError(error: unknown): void {
  void vscode.window.showErrorMessage(`Tag Ontology: ${errorMessage(error)}`);
}

function sayRewritten(snapshot: Snapshot, { left, outside }: TagRewrite, updated: readonly string[], from: string, to: string): void {
  if (outside.length > 0) {
    showError(new Error(leadsOutMessage(snapshot.root, outside.map(path => join(snapshot.root, path)))));
  }
  if (updated.length > 0) {
    void vscode.window.showInformationMessage(tPlural('sidebar.renameNotesUpdated', updated.length, { from, to }));
  }
  if (left.length > 0) {
    void vscode.window.showWarningMessage(vt('vscode.notesLeft', { paths: left.join(', ') }));
  }
}

function tryOntology(snapshot: Snapshot | undefined): Ontology | undefined {
  if (!snapshot?.dictionary.exists || snapshot.raw === undefined) {
    return undefined;
  }
  try {
    return new Ontology(snapshot.raw, snapshot.documents);
  } catch {
    return undefined;
  }
}

function stripHostPaths(text: string, root: string, vault: string | null): string {
  let out = text;
  const targets: Array<[string, string]> = [[root, '']];
  if (vault) targets.push([vault, basename(vault)]);
  for (const [base, replacement] of targets) {
    for (const variant of new Set([base, base.replaceAll('\\', '/'), base.replaceAll('/', '\\')])) {
      if (!variant) continue;
      out = out.replaceAll(`${variant}/`, replacement ? `${replacement}/` : '');
      out = out.replaceAll(`${variant}\\`, replacement ? `${replacement}\\` : '');
      out = out.replaceAll(variant, replacement || '.');
    }
  }
  return out;
}

/** Strip host filesystem paths before sending a snapshot to either webview. */
function webviewSnapshot(snapshot: Snapshot): Snapshot {
  const rootKey = createHash('sha256').update(snapshot.root).digest('hex').slice(0, 12);
  return {
    source: snapshot.source,
    root: rootKey,
    dictionary: {
      file: shownPath(snapshot.root, snapshot.dictionary.file),
      exists: snapshot.dictionary.exists,
    },
    raw: snapshot.raw,
    hash: snapshot.hash,
    documents: snapshot.documents,
    issues: snapshot.issues,
    errors: snapshot.errors.map(line => stripHostPaths(line, snapshot.root, snapshot.vault)),
    configured: snapshot.configured,
    vault: snapshot.vault ? basename(snapshot.vault) : null,
  };
}

function webviewHtml(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
  scriptFile = 'webview.js',
  styleFile = 'webview.css',
  bodyClass?: string,
): string {
  const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'dist', scriptFile));
  const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'dist', styleFile));
  const isGraph = scriptFile === 'graph/graph.js';
  const imgSrc = isGraph ? ' img-src data:;' : '';
  const csp = `default-src 'none'; base-uri 'none'; form-action 'none'; script-src ${webview.cspSource}; style-src ${webview.cspSource};${imgSrc}`;
  const bodyTag = bodyClass ? `<body class="${bodyClass}">` : '<body>';
  const scriptTag = isGraph
    ? `  <script type="module" src="${scriptUri.toString()}"></script>`
    : `  <script src="${scriptUri.toString()}"></script>`;
  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '  <meta charset="UTF-8">',
    `  <meta http-equiv="Content-Security-Policy" content="${csp}">`,
    '  <meta name="viewport" content="width=device-width, initial-scale=1.0">',
    `  <link rel="stylesheet" href="${styleUri.toString()}">`,
    '  <title>Tag Ontology</title>',
    '</head>',
    bodyTag,
    '  <div id="root"></div>',
    scriptTag,
    '</body>',
    '</html>',
  ].join('\n');
}

/** Extension public API exposed from `activate` for integration and smoke tests. */
export interface Api {
  snapshot(): Snapshot | undefined;
  reload(): Promise<Snapshot | undefined>;
  webviewReady: Promise<void>;
  /** Handle a raw sidebar webview message as the webview would send it. For smoke tests. */
  receive(raw: unknown): Promise<void>;
  graphReady: Promise<void>;
  graphState(): GraphState;
  /** Handle a raw graph webview message as the graph webview would send it. For smoke tests. */
  receiveGraph(raw: unknown): Promise<void>;
}

let activeDebounce: ReturnType<typeof setTimeout> | undefined;

function clearDebounce(): void {
  if (activeDebounce !== undefined) {
    clearTimeout(activeDebounce);
    activeDebounce = undefined;
  }
}

/** Activate the Tag Ontology extension for the first open workspace folder. */
export function activate(context: vscode.ExtensionContext): Api {
  clearDebounce();

  const readConfig = () => {
    const config = vscode.workspace.getConfiguration('tagOntology');
    return readSettings(key => {
      if (key === 'focusMode') {
        const inspected = config.inspect<unknown>(key);
        return inspected?.workspaceFolderValue ?? inspected?.workspaceValue ?? inspected?.globalValue;
      }
      return config.get(key);
    });
  };
  let settings = readConfig();
  const applyLocale = (): void => {
    setLocale(resolveLocale(settings.language, vscode.env.language));
  };
  applyLocale();

  const configTargetFor = (config: vscode.WorkspaceConfiguration, key: string): vscode.ConfigurationTarget => {
    const inspected = config.inspect(key);
    if (inspected?.workspaceFolderValue !== undefined) return vscode.ConfigurationTarget.WorkspaceFolder;
    if (inspected?.workspaceValue !== undefined) return vscode.ConfigurationTarget.Workspace;
    return vscode.ConfigurationTarget.Global;
  };

  /** Write graph display settings updates to VS Code config; the configuration listener re-reads and syncs open views. */
  const writeSettingsPatch = async (patch: GraphSettingsPatch): Promise<void> => {
    const entries = Object.entries(settingUpdates(patch));
    if (entries.length === 0) return;
    const config = vscode.workspace.getConfiguration('tagOntology');
    try {
      for (const [key, value] of entries) {
        await config.update(key, value, configTargetFor(config, key));
      }
    } catch (error) {
      showError(error);
    }
  };

  /** Write a core palette change to the user settings; the configuration listener then re-reads and reposts them. */
  const writePalette = async (change: Partial<ViewSettings> | undefined, failure?: 'notice.deletePaletteFailed'): Promise<void> => {
    if (!change) return;
    const config = vscode.workspace.getConfiguration('tagOntology');
    try {
      for (const [key, value] of Object.entries(paletteUpdates(change))) {
        await config.update(key, value, vscode.ConfigurationTarget.Global);
      }
    } catch (error) {
      if (failure) void vscode.window.showErrorMessage(t(failure, { error: errorMessage(error) }));
      else showError(error);
    }
  };

  let folder = vscode.workspace.workspaceFolders?.[0];
  const folderItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left);
  const syncFolderStatus = (): void => {
    const folders = vscode.workspace.workspaceFolders ?? [];
    folder = folders[0];
    if (folders.length > 1 && folder) {
      folderItem.text = `$(info) ${vt('vscode.firstFolderOnly')}`;
      folderItem.tooltip = vt('vscode.firstFolderTooltip', { name: folder.name });
      folderItem.show();
    } else {
      folderItem.hide();
    }
  };
  syncFolderStatus();
  context.subscriptions.push(folderItem);

  let project: Snapshot | undefined;
  let vaultSnapshot: Snapshot | undefined;
  let shown: Source = 'project';
  let shownSnapshot: Snapshot | undefined;
  let selectedTag: string | null = null;
  const selfWrites = new Map<string, number>();

  const markSelfWrite = (root: string, files: readonly string[]): void => {
    const until = Date.now() + SELF_WRITE_GRACE_MS;
    for (const file of files) {
      const rel = isAbsolute(file) ? shownPath(root, file) : file.replaceAll('\\', '/');
      selfWrites.set(rel, until);
    }
  };

  let currentView: vscode.WebviewView | undefined;
  let viewReady = false;
  let resolveWebviewReady: (() => void) | undefined;
  const webviewReady = new Promise<void>(resolve => {
    resolveWebviewReady = resolve;
  });
  let pendingSidebarView: PendingSidebarView | undefined;

  // Counts saved replies, so a request that ends without one can still be answered.
  let savedPosts = 0;
  const postMessage = (message: HostMessage): void => {
    if (message.type === 'saved') {
      savedPosts += 1;
    }
    if (currentView && viewReady) {
      void Promise.resolve(currentView.webview.postMessage(message)).catch(() => undefined);
    }
  };

  const getWebviewSnapshot = (): { snapshot: Snapshot; vault: string | null } | undefined => {
    if (!shownSnapshot) return undefined;
    return {
      snapshot: webviewSnapshot(shownSnapshot),
      vault: project?.vault ? basename(project.vault) : null,
    };
  };

  const revealSidebar = async (): Promise<void> => {
    if (!currentView || !currentView.visible) {
      await vscode.commands.executeCommand('tagOntology.sidebar.focus');
    }
  };

  const openDocument = async (source: Source, path: string): Promise<void> => {
    // Only paths listed in the visible snapshot open; anything else (../x.md, absolute, excluded) is refused.
    const visible = shownSnapshot?.source === source ? shownSnapshot : undefined;
    const file = visible ? documentFile(visible, path) : null;
    if (!visible || !file || !isInside(visible.root, file) || !(statSync(file, { throwIfNoEntry: false })?.isFile() ?? false)) {
      void vscode.window.showWarningMessage(t('notice.noteMissing'));
      return;
    }
    const uri = vscode.Uri.file(file);
    try {
      await vscode.window.showTextDocument(source === 'vault' ? uri.with({ scheme: VAULT_SCHEME }) : uri, {
        preview: true,
      });
    } catch (error) {
      void vscode.window.showErrorMessage(t('notice.openNoteFailed', { error: errorMessage(error) }));
    }
  };

  const graphPanels = new GraphPanelManager({
    context,
    getSettings: () => settings,
    getShownSnapshot: () => shownSnapshot,
    getWebviewSnapshot,
    getSelectedTag: () => selectedTag,
    setSelectedTag: tag => { selectedTag = tag; },
    tryOntology,
    webviewHtml: (webview, scriptFile, styleFile, bodyClass) =>
      webviewHtml(webview, context.extensionUri, scriptFile, styleFile, bodyClass),
    postSidebar: postMessage,
    isSidebarReady: () => viewReady,
    setPendingSidebarView: pending => { pendingSidebarView = pending; },
    revealSidebar,
    openDocument,
    writeSettingsPatch,
    writePalette,
    showError,
  });

  const postSettings = (): void => {
    const locale = getLocale();
    postMessage({ type: 'settings', settings, locale });
    graphPanels.broadcast({ type: 'settings', settings, locale });
  };

  const postSnapshot = (reply = false): void => {
    const viewSnapshot = getWebviewSnapshot();
    if (!viewSnapshot) return;
    postMessage({ type: 'snapshot', snapshot: viewSnapshot.snapshot, vault: viewSnapshot.vault, ...(reply && { reply }) });
    graphPanels.broadcast({ type: 'snapshot', snapshot: viewSnapshot.snapshot, vault: viewSnapshot.vault });
  };

  const reload = async (): Promise<Snapshot | undefined> => {
    clearDebounce();
    if (!folder) {
      project = undefined;
      vaultSnapshot = undefined;
      shownSnapshot = undefined;
      syncVaultWatcher();
      return undefined;
    }
    const activeFolder = folder;
    return vscode.window.withProgress(
      { location: vscode.ProgressLocation.Window, title: vt('vscode.scanning') },
      async () => {
        const nextProject = readSnapshot(activeFolder.uri.fsPath, 'project');
        let nextVault: Snapshot | undefined;
        if (shown === 'vault' && nextProject.vault) {
          nextVault = readSnapshot(nextProject.vault, 'vault');
        } else {
          shown = 'project';
        }
        project = nextProject;
        vaultSnapshot = nextVault;
        shownSnapshot = nextVault ?? nextProject;
        syncVaultWatcher();
        if (shown === 'project') {
          const model = tryOntology(nextProject);
          if (model) {
            await graphPanels.pruneForModel(model);
          }
        }
        postSnapshot();
        return shownSnapshot;
      },
    );
  };

  const requireFolder = (): vscode.WorkspaceFolder | undefined => {
    if (!folder) {
      void vscode.window.showInformationMessage(vt('vscode.openFolder'));
      return undefined;
    }
    return folder;
  };

  // Creating the dictionary (the sidebar button, the command, or importing into a folder without one) sets up what the
  // folder lacks, as tow project init does, so TOW need not be installed; the notice says what appeared.
  const ensureProjectDictionary = (target: Snapshot): void => {
    if (target.dictionary.exists) {
      return;
    }
    markSelfWrite(target.root, [
      target.dictionary.file,
      '.tow/.gitignore',
      '.tow/config.json',
      '.tow/documents.json',
      '.tow/tags.md',
    ]);
    const made = ensureDictionary(target.root, homedir(), target.vault, target.dictionary.file);
    if (made === 'project') {
      void vscode.window.showInformationMessage(vt('vscode.setUpDone'));
    } else if (made === 'dictionary') {
      void vscode.window.showInformationMessage(vt('vscode.dictionaryCreated', { path: shownPath(target.root, target.dictionary.file) }));
    }
  };

  const handleImportConcept = async (tag: string): Promise<void> => {
    if (!project || !project.vault) {
      void vscode.window.showErrorMessage(vt('vscode.noVault'));
      return;
    }
    const projectRaw: unknown = project.dictionary.exists ? project.raw : {};
    const dictionaryFile = project.dictionary.file;
    let targetVault: Snapshot;
    try {
      targetVault = vaultSnapshot ?? readSnapshot(project.vault, 'vault');
    } catch (error) {
      showError(error);
      return;
    }
    const vaultRaw: unknown = targetVault.raw;
    if (!isWellFormed(projectRaw) || !isWellFormed(vaultRaw)) {
      void vscode.window.showErrorMessage(vt('vscode.importNotWellFormed'));
      return;
    }

    const missing = missingBroader(projectRaw, vaultRaw, tag);
    let withBroader = false;
    if (missing.length > 0) {
      const withLabel = vt('vscode.importWithBroader');
      const choice = await vscode.window.showInformationMessage(
        vt('vscode.importBroaderTitle', { tag }),
        {
          modal: true,
          detail: vt('vscode.importBroaderDetail', { tags: missing.map(name => `#${name}`).join(', ') }),
        },
        withLabel,
        vt('vscode.importOnlyThis'),
      );
      if (choice === undefined) {
        return;
      }
      withBroader = choice === withLabel;
    }

    const planned = importChanges(projectRaw, vaultRaw, tag, withBroader);
    if (!planned.ok) {
      void vscode.window.showErrorMessage(planned.message);
      return;
    }
    ensureProjectDictionary(project);
    markSelfWrite(project.root, [dictionaryFile]);
    const result = saveChanges(project.root, dictionaryFile, planned.changes, projectRaw);
    try {
      await reload();
    } catch (error) {
      showError(error);
    }
    postMessage({ type: 'saved', result, imported: tag });
  };

  const handleWebviewMessage = async (raw: unknown): Promise<void> => {
    const message = asWebviewMessage(raw);
    if (!message) {
      return;
    }
    switch (message.type) {
      case 'ready':
        viewReady = true;
        resolveWebviewReady?.();
        resolveWebviewReady = undefined;
        postSettings();
        postSnapshot();
        graphPanels.postStatus();
        graphPanels.postExplorerGroups();
        if (pendingSidebarView) {
          const pending = pendingSidebarView;
          pendingSidebarView = undefined;
          if (pending.kind === 'check') {
            postMessage({ type: 'open-check' });
          } else if (pending.kind === 'tag') {
            postMessage({ type: 'select-tag', tag: pending.tag });
          } else if (pending.kind === 'note') {
            postMessage({ type: 'show-note', path: pending.path });
          } else {
            postMessage({ type: 'show-group', tag: pending.tag, notes: pending.notes });
          }
        }
        return;
      case 'save-change': {
        if (!project) {
          postMessage({ type: 'saved', result: { ok: false, reason: 'missing' } });
          return;
        }
        if (shown === 'vault') {
          postMessage({
            type: 'saved',
            result: { ok: false, reason: 'invalid', message: vt('vscode.cannotEditVault') },
          });
          return;
        }
        // Checked before the dictionary is saved, so that the notes and .tow/ can follow it.
        let rewrite: TagRewrite | undefined;
        try {
          rewrite = message.rewriteNotes && planNotes(project, message.rewriteNotes);
        } catch (error) {
          postMessage({ type: 'saved', result: { ok: false, reason: 'invalid', message: errorMessage(error) } });
          return;
        }
        const { root, dictionary: { file } } = project;
        markSelfWrite(root, [
          file,
          ...(message.rewriteNotes ? ['.tow/documents.json', '.tow/documents.local.json', ...message.rewriteNotes.paths] : []),
        ]);
        const { result, updated } = rewrite
          ? saveRename(root, file, [message.change], message.base, rewrite)
          : { result: saveChanges(root, file, [message.change], message.base), updated: [] };
        if (result.ok && rewrite && message.rewriteNotes) {
          sayRewritten(project, rewrite, updated, message.rewriteNotes.from, message.rewriteNotes.to);
        }
        if (result.ok && message.change.kind === 'edit' && message.change.tag !== message.change.draft.name) {
          const from = message.change.tag;
          const to = message.change.draft.name;
          if (selectedTag === from) {
            selectedTag = to;
          }
          await graphPanels.onTagRenamed(from, to);
        }
        try {
          await reload();
        } catch (error) {
          showError(error);
        }
        postMessage({ type: 'saved', result });
        return;
      }
      case 'rewrite-notes': {
        if (!project || shown !== 'project') return;
        const rewrite = planNotes(project, message);
        markSelfWrite(project.root, ['.tow/documents.json', '.tow/documents.local.json', ...message.paths]);
        sayRewritten(project, rewrite, rewrite.save(), message.from, message.to);
        await reload();
        return;
      }
      // The webview turns its button off until a reply. Some paths end with no reply (an error), so those get a fresh snapshot.
      case 'create-dictionary':
        try {
          await vscode.commands.executeCommand('tagOntology.createDictionary');
        } finally {
          postSnapshot();
        }
        return;
      case 'import-concept': {
        const before = savedPosts;
        try {
          await handleImportConcept(message.tag);
        } finally {
          if (savedPosts === before) {
            postSnapshot(true);
          }
        }
        return;
      }
      case 'show': {
        // A failed read keeps what was on screen, so `shown` goes back with it.
        const before = shown;
        shown = message.source;
        try {
          await reload();
        } catch (error) {
          shown = before;
          // The webview already shows the new source as pressed; this snapshot puts it back.
          postSnapshot();
          throw error;
        }
        return;
      }
      case 'open-document':
        await openDocument(message.source, message.path);
        return;
      case 'open-graph':
        await graphPanels.open({ ...(message.tag !== undefined && { revealTag: message.tag }) });
        return;
      case 'select-tag':
        selectedTag = message.tag;
        graphPanels.broadcast({ type: 'selection', tag: selectedTag });
        return;
      case 'reveal-tag': {
        selectedTag = message.tag;
        await graphPanels.expandAncestors(message.tag);
        graphPanels.broadcast({ type: 'selection', tag: selectedTag });
        graphPanels.broadcast({ type: 'center-tag', tag: message.tag });
        return;
      }
      case 'toggle-expand':
        await graphPanels.toggleExpand(message.tag);
        return;
      case 'fit-graph':
        graphPanels.broadcast({ type: 'fit' });
        return;
      case 'take-out-notes':
        graphPanels.takeOutNotes(message.tag, message.paths);
        return;
    }
  };

  const provider: vscode.WebviewViewProvider = {
    resolveWebviewView(webviewView) {
      currentView = webviewView;
      viewReady = false;
      webviewView.webview.options = {
        enableScripts: true,
        localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'dist')],
      };
      webviewView.webview.html = webviewHtml(webviewView.webview, context.extensionUri);

      const messageListener = webviewView.webview.onDidReceiveMessage((raw: unknown) => {
        void handleWebviewMessage(raw).catch(showError);
      });
      webviewView.onDidDispose(() => {
        messageListener.dispose();
        if (currentView === webviewView) {
          currentView = undefined;
          viewReady = false;
        }
      });
    },
  };

  const ensureProject = async (): Promise<Snapshot | undefined> => {
    if (!project) {
      await reload();
    }
    return project;
  };

  const reloadInBackground = (): void => {
    void reload().catch(showError);
  };

  const scheduleReload = (): void => {
    clearDebounce();
    activeDebounce = setTimeout(() => {
      activeDebounce = undefined;
      reloadInBackground();
    }, 300);
  };

  const isSelfWrite = (relPath: string): boolean => {
    const expiry = selfWrites.get(relPath);
    if (expiry === undefined) return false;
    if (expiry > Date.now()) return true;
    selfWrites.delete(relPath);
    return false;
  };

  const watchedPath = (root: string, uri: vscode.Uri, snapshot?: Snapshot): string | undefined => {
    let relPath = relative(root, uri.fsPath).split(sep).join('/');
    if (!relPath || relPath === '..' || relPath.startsWith('../') || isAbsolute(relPath)) {
      relPath = pathWithin(root, uri.fsPath) ?? '';
    }
    if (!relPath) return undefined;
    if (snapshot ? isWatched(relPath, snapshot) : isWatchedWithoutSnapshot(relPath)) return relPath;
  };

  const watchFiles = (root: vscode.WorkspaceFolder | string, onEvent: (uri: vscode.Uri) => void): vscode.Disposable => {
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(typeof root === 'string' ? vscode.Uri.file(root) : root, '**/*.{md,json}'),
    );
    return vscode.Disposable.from(watcher, watcher.onDidCreate(onEvent), watcher.onDidChange(onEvent), watcher.onDidDelete(onEvent));
  };

  let projectWatcher: vscode.Disposable | undefined;
  const rebindWatcher = (): void => {
    projectWatcher?.dispose();
    const watchedFolder = folder;
    projectWatcher = watchedFolder && watchFiles(watchedFolder, uri => {
      const relPath = watchedPath(watchedFolder.uri.fsPath, uri, project);
      if (relPath === undefined || isSelfWrite(relPath)) return;
      scheduleReload();
    });
  };

  let vaultWatcher: vscode.Disposable | undefined;
  let watchedVault: string | undefined;
  const syncVaultWatcher = (): void => {
    const root = vaultSnapshot?.root;
    if (root === watchedVault) return;
    vaultWatcher?.dispose();
    watchedVault = root;
    vaultWatcher = root === undefined ? undefined : watchFiles(root, uri => {
      if (watchedPath(root, uri, vaultSnapshot) !== undefined) scheduleReload();
    });
  };

  registerPaletteCommands(context, {
    getSettings: () => settings,
    writePalette,
  });

  context.subscriptions.push(
    // ponytail: the sidebar keeps its webview alive while hidden so history and an open form survive; drop this and restore from vscode.getState() if memory use matters.
    vscode.window.registerWebviewViewProvider('tagOntology.sidebar', provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.workspace.registerTextDocumentContentProvider(VAULT_SCHEME, {
      provideTextDocumentContent(uri) {
        if (!project?.vault) {
          throw new Error(t('notice.noteMissing'));
        }
        const real = vaultNoteFile(project.vault, uri.with({ scheme: 'file' }).fsPath, vaultSnapshot);
        if (real === null) {
          throw new Error(t('notice.noteMissing'));
        }
        return readFileSync(real, 'utf8');
      },
    }),
    vscode.workspace.onDidSaveTextDocument(document => {
      if (document.uri.scheme !== 'file' || !/\.(?:md|json)$/i.test(document.uri.path)) return;
      const snapshot = shownSnapshot;
      const root = snapshot?.root ?? folder?.uri.fsPath;
      if (!root) return;
      const relPath = watchedPath(root, document.uri, snapshot);
      if (relPath === undefined) return;
      if (snapshot?.source !== 'vault' && isSelfWrite(relPath)) return;
      scheduleReload();
    }),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (!event.affectsConfiguration('tagOntology')) {
        return;
      }
      settings = readConfig();
      applyLocale();
      graphPanels.onConfigChanged();
      postSettings();
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      const previousPath = folder?.uri.fsPath;
      syncFolderStatus();
      if (folder?.uri.fsPath !== previousPath) {
        project = undefined;
        vaultSnapshot = undefined;
        shownSnapshot = undefined;
        shown = 'project';
        selfWrites.clear();
        clearDebounce();
        rebindWatcher();
        syncVaultWatcher();
        reloadInBackground();
      }
    }),
    vscode.commands.registerCommand('tagOntology.openGraph', async () => {
      await graphPanels.open();
    }),
    vscode.commands.registerCommand('tagOntology.open3dGraph', async () => {
      if (!settings.enable3d) return;
      await graphPanels.open({ layout: '3d' });
    }),
    vscode.commands.registerCommand('tagOntology.openExplorer', async () => {
      if (!settings.enableExplorer) return;
      await graphPanels.open({ layout: 'explorer' });
    }),
    vscode.commands.registerCommand('tagOntology.reload', async () => {
      if (!requireFolder()) {
        return;
      }
      await reload();
    }),
    vscode.commands.registerCommand('tagOntology.setUpProject', async () => {
      const target = requireFolder();
      if (!target) {
        return;
      }
      const currentProject = await ensureProject();
      markSelfWrite(target.uri.fsPath, [
        '.tow/.gitignore',
        '.tow/config.json',
        '.tow/documents.json',
        '.tow/tag-dictionary.json',
        '.tow/tags.md',
      ]);
      try {
        setUpProject(target.uri.fsPath, homedir(), currentProject?.vault ?? null);
      } catch (error) {
        if (error instanceof SettingsError) {
          void vscode.window.showErrorMessage(error.message);
          return;
        }
        throw error;
      }
      await reload();
    }),
    vscode.commands.registerCommand('tagOntology.createDictionary', async () => {
      const target = requireFolder();
      if (!target) {
        return;
      }
      const currentProject = await ensureProject();
      if (!currentProject) {
        return;
      }
      if (currentProject.dictionary.exists) {
        void vscode.window.showInformationMessage(vt('vscode.dictionaryExists', { path: shownPath(currentProject.root, currentProject.dictionary.file) }));
        return;
      }
      ensureProjectDictionary(currentProject);
      await reload();
    }),
    { dispose: clearDebounce },
    { dispose: () => { projectWatcher?.dispose(); vaultWatcher?.dispose(); } },
    graphPanels,
  );

  rebindWatcher();
  reloadInBackground();

  return {
    snapshot: () => shownSnapshot,
    reload,
    webviewReady,
    receive: raw => handleWebviewMessage(raw),
    graphReady: graphPanels.ready,
    graphState: () => graphPanels.graphState(),
    receiveGraph: raw => graphPanels.handleMessage(graphPanels.firstSession(), raw),
  };
}

/** Clean up any pending reload timer when the extension deactivates. */
export function deactivate(): void {
  clearDebounce();
}
