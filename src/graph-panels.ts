import * as vscode from 'vscode';
import { Ontology } from 'tag-ontology';
import {
  ancestorsToExpand,
  choosePalette,
  coerceLayout,
  editPalette,
  getLocale,
  pruneExpanded,
  t,
  toggleExpandedList,
  type ViewSettings,
} from 'tag-ontology/view';
import { asGraphWebviewMessage } from './host/messages.ts';
import type { Snapshot, Source } from './host/snapshot.ts';
import { mergeGraphState, sanitizeGraphState, type GraphMode, type GraphState, type GraphStatePatch } from './host/state.ts';
import type { DatedNote, GraphHostMessage, GraphSettingsPatch, HostMessage } from './messages.ts';

const GRAPH_STATE_KEY = 'tagOntology.graphState';

export type PendingSidebarView =
  | { kind: 'tag'; tag: string }
  | { kind: 'check' }
  | { kind: 'note'; path: string }
  | { kind: 'group'; tag: string; notes: DatedNote[] };

export interface GraphSession {
  panel: vscode.WebviewPanel;
  ready: boolean;
  mode: GraphMode;
  mindmapExpanded: string[];
  explorerGroups: Record<string, DatedNote[]>;
}

const emptyGroups = (): Record<string, DatedNote[]> => Object.create(null) as Record<string, DatedNote[]>;

/** Return the localized panel title for a graph layout mode. */
export const panelTitleFor = (mode: GraphMode): string =>
  mode === 'explorer' ? t('views.explorerTitle') : mode === '3d' ? t('views.graph3dTitle') : t('commands.openGraph');

export interface GraphPanelDeps {
  context: vscode.ExtensionContext;
  getSettings: () => ViewSettings;
  getShownSnapshot: () => Snapshot | undefined;
  getWebviewSnapshot: () => { snapshot: Snapshot; vault: string | null } | undefined;
  getSelectedTag: () => string | null;
  setSelectedTag: (tag: string | null) => void;
  tryOntology: (snapshot: Snapshot | undefined) => Ontology | undefined;
  webviewHtml: (webview: vscode.Webview, scriptFile: string, styleFile: string, bodyClass: string) => string;
  postSidebar: (message: HostMessage) => void;
  isSidebarReady: () => boolean;
  setPendingSidebarView: (pending: PendingSidebarView) => void;
  revealSidebar: () => Promise<void>;
  openDocument: (source: Source, path: string) => Promise<void>;
  writeSettingsPatch: (patch: GraphSettingsPatch) => Promise<void>;
  writePalette: (change: Partial<ViewSettings> | undefined) => Promise<void>;
  showError: (error: unknown) => void;
}

/** Coordinates open graph webview panels, persisted graph state, and sidebar synchronization. */
export class GraphPanelManager implements vscode.Disposable {
  readonly ready: Promise<void>;
  private resolveReady: (() => void) | undefined;
  private readonly panels = new Set<GraphSession>();
  private active: GraphSession | undefined;
  private state: GraphState;
  private pendingCenterTag: string | undefined;

  constructor(private readonly deps: GraphPanelDeps) {
    const initial = sanitizeGraphState(deps.context.workspaceState.get(GRAPH_STATE_KEY));
    this.state = { ...initial, layout: coerceLayout(initial.layout, deps.getSettings()) };
    this.ready = new Promise<void>(resolve => {
      this.resolveReady = resolve;
    });
  }

  graphState(): GraphState {
    return this.state;
  }

  currentSession(): GraphSession | undefined {
    return this.active && this.panels.has(this.active)
      ? this.active
      : [...this.panels].find(session => session.panel.active) ?? [...this.panels].at(-1);
  }

  firstSession(): GraphSession | undefined {
    return [...this.panels][0];
  }

  postTo(session: GraphSession, message: GraphHostMessage): void {
    if (session.ready) {
      void Promise.resolve(session.panel.webview.postMessage(message)).catch(() => undefined);
    }
  }

  broadcast(message: GraphHostMessage): void {
    for (const session of this.panels) {
      this.postTo(session, message);
    }
  }

  postStatus(): void {
    const current = this.currentSession();
    this.deps.postSidebar({
      type: 'graph-status',
      open: this.panels.size > 0,
      expanded: current?.mode === 'mindmap' ? current.mindmapExpanded : this.state.expanded,
      ...(current !== undefined && { mode: current.mode }),
    });
  }

  postExplorerGroups(): void {
    const groups = emptyGroups();
    for (const session of this.panels) {
      if (session.mode === 'explorer' && session !== this.active) {
        Object.assign(groups, session.explorerGroups);
      }
    }
    if (this.active && this.panels.has(this.active) && this.active.mode === 'explorer') {
      Object.assign(groups, this.active.explorerGroups);
    }
    this.deps.postSidebar({ type: 'update-groups', groups });
  }

  async updateState(patch: GraphStatePatch, originSession?: GraphSession): Promise<void> {
    const settings = this.deps.getSettings();
    const merged = mergeGraphState(this.state, patch);
    this.state = { ...merged, layout: coerceLayout(merged.layout, settings) };
    let groupsChanged = false;
    if (patch.layout !== undefined && originSession) {
      const wasExplorer = originSession.mode === 'explorer';
      originSession.mode = coerceLayout(patch.layout, settings);
      originSession.panel.title = panelTitleFor(originSession.mode);
      if (wasExplorer && originSession.mode !== 'explorer') {
        originSession.explorerGroups = emptyGroups();
        groupsChanged = true;
      }
    }
    await this.deps.context.workspaceState.update(GRAPH_STATE_KEY, this.state);
    for (const session of this.panels) {
      this.postTo(session, { type: 'state', state: { ...this.state, layout: session.mode } });
    }
    if (groupsChanged) {
      this.postExplorerGroups();
    }
    this.postStatus();
  }

  async open(options?: { layout?: GraphMode; newTab?: boolean; revealTag?: string }): Promise<void> {
    const settings = this.deps.getSettings();
    const existing = !options?.newTab ? this.currentSession() : undefined;
    if (options?.layout && !options.newTab) {
      await this.updateState({ layout: options.layout }, existing);
    }
    if (options?.revealTag) {
      this.deps.setSelectedTag(options.revealTag);
      await this.expandAncestors(options.revealTag);
      this.pendingCenterTag = options.revealTag;
    }
    if (existing) {
      this.active = existing;
      existing.panel.reveal();
      if (existing.ready && options?.revealTag) {
        this.postTo(existing, { type: 'selection', tag: this.deps.getSelectedTag() });
        this.postTo(existing, { type: 'center-tag', tag: options.revealTag });
        this.pendingCenterTag = undefined;
      }
      this.postStatus();
      return;
    }
    const mode = coerceLayout(options?.layout ?? this.state.layout, settings);
    const panel = vscode.window.createWebviewPanel(
      'tagOntology.graph',
      panelTitleFor(mode),
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(this.deps.context.extensionUri, 'dist')],
      },
    );
    panel.iconPath = vscode.Uri.joinPath(this.deps.context.extensionUri, 'media', 'tags.svg');
    const session: GraphSession = { panel, ready: false, mode, mindmapExpanded: [], explorerGroups: emptyGroups() };
    this.panels.add(session);
    this.active = session;
    panel.webview.html = this.deps.webviewHtml(panel.webview, 'graph/graph.js', 'graph.css', 'tag-ontology-graph-body');
    const listener = panel.webview.onDidReceiveMessage((raw: unknown) => {
      void this.handleMessage(session, raw).catch(this.deps.showError);
    });
    const viewStateListener = panel.onDidChangeViewState(event => {
      if (event.webviewPanel.active) {
        this.active = session;
        this.postStatus();
        this.postExplorerGroups();
      }
    });
    panel.onDidDispose(() => {
      const hadExplorer = session.mode === 'explorer' || Object.keys(session.explorerGroups).length > 0;
      listener.dispose();
      viewStateListener.dispose();
      this.panels.delete(session);
      if (this.active === session) {
        this.active = [...this.panels].find(s => s.panel.active) ?? [...this.panels].at(-1);
      }
      if (hadExplorer) {
        this.postExplorerGroups();
      }
      this.postStatus();
    });
    this.postStatus();
  }

  async expandAncestors(tag: string): Promise<void> {
    const model = this.deps.tryOntology(this.deps.getShownSnapshot());
    if (!model || !model.entries.has(tag)) return;
    const expanded = ancestorsToExpand(model, this.state.expanded, tag);
    if (expanded.length !== this.state.expanded.length || expanded.some((item, i) => item !== this.state.expanded[i])) {
      await this.updateState({ expanded });
    }
  }

  async pruneForModel(model: Ontology): Promise<void> {
    const pruned = pruneExpanded(model, this.state.expanded);
    if (pruned.length !== this.state.expanded.length) {
      await this.updateState({ expanded: pruned });
    }
  }

  async onTagRenamed(from: string, to: string): Promise<void> {
    for (const session of this.panels) {
      session.mindmapExpanded = [...new Set(session.mindmapExpanded.map(tag => (tag === from ? to : tag)))];
    }
    this.state = {
      ...this.state,
      expanded: [...new Set(this.state.expanded.map(tag => (tag === from ? to : tag)))],
    };
    await this.deps.context.workspaceState.update(GRAPH_STATE_KEY, this.state);
    this.broadcast({ type: 'tag-renamed', from, to });
  }

  onConfigChanged(): void {
    const settings = this.deps.getSettings();
    const nextLayout = coerceLayout(this.state.layout, settings);
    let modeChanged = nextLayout !== this.state.layout;
    let groupsChanged = false;
    for (const session of this.panels) {
      const coerced = coerceLayout(session.mode, settings);
      if (coerced !== session.mode) {
        if (session.mode === 'explorer') {
          session.explorerGroups = emptyGroups();
          groupsChanged = true;
        }
        session.mode = coerced;
        modeChanged = true;
      }
      session.panel.title = panelTitleFor(session.mode);
    }
    if (groupsChanged) {
      this.postExplorerGroups();
    }
    if (modeChanged) {
      void this.updateState({ layout: nextLayout });
    }
  }

  async toggleExpand(tag: string): Promise<void> {
    const current = this.currentSession();
    if (current?.mode === 'mindmap') {
      this.postTo(current, { type: 'toggle-expand', tag });
    } else {
      await this.updateState({ expanded: toggleExpandedList(this.state.expanded, tag) });
    }
  }

  takeOutNotes(tag: string, paths: string[]): void {
    const current = this.currentSession();
    const target =
      (current?.mode === 'explorer' && Object.hasOwn(current.explorerGroups, tag) ? current : undefined) ??
      [...this.panels].find(s => s.mode === 'explorer' && Object.hasOwn(s.explorerGroups, tag)) ??
      [...this.panels].find(s => s.mode === 'explorer');
    if (target) {
      this.postTo(target, { type: 'take-out-notes', tag, paths });
    }
  }

  async handleMessage(session: GraphSession | undefined, raw: unknown): Promise<void> {
    const message = asGraphWebviewMessage(raw);
    if (!message) {
      return;
    }
    switch (message.type) {
      case 'graph-ready':
        if (session) {
          session.ready = true;
          this.active = session;
          this.resolveReady?.();
          this.resolveReady = undefined;
          this.postTo(session, { type: 'settings', settings: this.deps.getSettings(), locale: getLocale() });
          const viewSnapshot = this.deps.getWebviewSnapshot();
          if (viewSnapshot) {
            this.postTo(session, { type: 'snapshot', snapshot: viewSnapshot.snapshot, vault: viewSnapshot.vault });
          }
          this.postTo(session, { type: 'state', state: { ...this.state, layout: session.mode } });
          this.postTo(session, { type: 'selection', tag: this.deps.getSelectedTag() });
          if (this.pendingCenterTag !== undefined) {
            const tag = this.pendingCenterTag;
            this.pendingCenterTag = undefined;
            this.postTo(session, { type: 'center-tag', tag });
          }
          this.postStatus();
        }
        return;
      case 'save-state':
        if (session) this.active = session;
        await this.updateState(message.patch, session);
        return;
      case 'update-settings':
        if (session) this.active = session;
        await this.deps.writeSettingsPatch(message.patch);
        return;
      case 'mindmap-expanded':
        if (session) {
          this.active = session;
          session.mindmapExpanded = [...new Set(message.expanded)];
          this.postStatus();
        }
        return;
      case 'click-tag':
        if (session) this.active = session;
        this.deps.setSelectedTag(message.tag);
        if (message.double) {
          await this.updateState({ expanded: toggleExpandedList(this.state.expanded, message.tag) });
        }
        this.broadcast({ type: 'selection', tag: this.deps.getSelectedTag() });
        if (this.deps.isSidebarReady()) {
          this.deps.postSidebar({ type: 'select-tag', tag: message.tag });
        } else {
          this.deps.setPendingSidebarView({ kind: 'tag', tag: message.tag });
        }
        await this.deps.revealSidebar();
        return;
      case 'open-document':
        if (session) this.active = session;
        await this.deps.openDocument(message.source, message.path);
        return;
      case 'open-check':
        if (session) this.active = session;
        if (this.deps.isSidebarReady()) {
          this.deps.postSidebar({ type: 'open-check' });
        } else {
          this.deps.setPendingSidebarView({ kind: 'check' });
        }
        await this.deps.revealSidebar();
        return;
      case 'show-note':
        if (session) this.active = session;
        if (this.deps.isSidebarReady()) {
          this.deps.postSidebar({ type: 'show-note', path: message.path });
        } else {
          this.deps.setPendingSidebarView({ kind: 'note', path: message.path });
        }
        await this.deps.revealSidebar();
        return;
      case 'show-group':
        if (session) {
          this.active = session;
          session.explorerGroups[message.tag] = message.notes;
          this.postExplorerGroups();
        }
        if (this.deps.isSidebarReady()) {
          this.deps.postSidebar({ type: 'show-group', tag: message.tag, notes: message.notes });
        } else {
          this.deps.setPendingSidebarView({ kind: 'group', tag: message.tag, notes: message.notes });
        }
        await this.deps.revealSidebar();
        return;
      case 'update-groups':
        if (session) {
          this.active = session;
          session.explorerGroups = message.groups;
          this.postExplorerGroups();
        }
        return;
      case 'choose-palette':
        await this.deps.writePalette(choosePalette(this.deps.getSettings(), message.key));
        return;
      case 'set-palette-color': {
        const settings = this.deps.getSettings();
        const trimmed = message.color.trim();
        const next = [...settings.hierarchyPalette];
        if (/^#[0-9a-f]{6}$/i.test(trimmed) && message.depth >= 0 && message.depth < next.length && next[message.depth] !== trimmed) {
          next[message.depth] = trimmed;
          await this.deps.writePalette(editPalette(settings, next));
        }
        return;
      }
      case 'save-palette':
        await vscode.commands.executeCommand('tagOntology.savePaletteAs');
        return;
      case 'open-graph':
        await this.open({
          ...(message.layout !== undefined && { layout: message.layout }),
          ...(message.newTab !== undefined && { newTab: message.newTab }),
        });
        return;
    }
  }

  dispose(): void {
    for (const session of this.panels) {
      session.panel.dispose();
    }
    this.panels.clear();
  }
}
