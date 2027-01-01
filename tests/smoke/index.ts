import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import * as vscode from 'vscode';
import type { RawDictionary } from 'tag-ontology';
import type { Api } from '../../src/extension.ts';

async function waitForWebviewReady(ready: Promise<void>, ms: number, message: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      ready,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(message));
        }, ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export async function run(): Promise<void> {
  const rawPkg: unknown = JSON.parse(readFileSync(join(__dirname, '../../package.json'), 'utf8'));
  assert.ok(
    typeof rawPkg === 'object' &&
      rawPkg !== null &&
      'publisher' in rawPkg &&
      'name' in rawPkg &&
      typeof rawPkg.publisher === 'string' &&
      typeof rawPkg.name === 'string',
    'package.json must declare string publisher and name',
  );
  const extension = vscode.extensions.getExtension<Api>(`${rawPkg.publisher}.${rawPkg.name}`);
  assert.ok(extension, 'extension must be registered');
  const api = await extension.activate();
  const s = (await api.reload())!;
  assert.equal(api.snapshot(), s);
  assert.equal(s.source, 'project');
  const vaultRoot = realpathSync(join(__dirname, '../../tests/fixtures/smoke-vault'));
  const projectRoot = realpathSync(join(__dirname, '../../tests/fixtures/smoke-project'));
  // Windows doesn't tell d: from D:.
  const isAt = (actual: string | null | undefined, file: string) => { assert.equal(relative(file, actual ?? ''), '', `${actual} is ${file}`); };
  isAt(s.vault, vaultRoot);
  assert.equal(vscode.workspace.getConfiguration('tagOntology').get('colors.mode'), 'default');
  assert.deepEqual(s.errors, []);
  assert.deepEqual(s.issues, []);
  assert.ok(typeof s.raw === 'object' && s.raw !== null && !Array.isArray(s.raw));
  assert.deepEqual(Object.keys(s.raw).sort(), ['rag', 'retrieval']);
  assert.deepEqual(
    s.documents.map(({ path, tags, links }) => ({ path, tags, links })),
    [
      { path: 'README.md', tags: ['rag'], links: ['docs/guide.md'] },
      { path: 'docs/guide.md', tags: ['retrieval'], links: ['README.md'] },
    ],
  );
  for (const doc of s.documents) {
    assert.ok(typeof doc.mtime === 'number' && doc.mtime > 0, doc.path);
  }
  const commands = await vscode.commands.getCommands(true);
  for (const id of [
    'tagOntology.reload',
    'tagOntology.setUpProject',
    'tagOntology.createDictionary',
    'tagOntology.openGraph',
    'tagOntology.open3dGraph',
    'tagOntology.openExplorer',
  ]) {
    assert.ok(commands.includes(id), id);
  }
  // The webview bundle loads under the CSP and its 'ready' message reaches the host.
  await vscode.commands.executeCommand('tagOntology.sidebar.focus');
  await waitForWebviewReady(api.webviewReady, 15_000, 'webview did not report ready');
  await api.receive({ type: 'open-document', source: 'project', path: 'docs/guide.md' });
  assert.ok(vscode.window.activeTextEditor);
  isAt(vscode.window.activeTextEditor.document.uri.fsPath, join(projectRoot, 'docs/guide.md'));
  // A project note inside the workspace must refresh after both editor saves and external edits.
  const projectNote = join(projectRoot, 'docs/guide.md');
  const originalProjectNote = readFileSync(projectNote, 'utf8');
  const projectNotesWithRag = () => api.snapshot()?.documents.filter(doc => doc.tags.includes('rag')).length;
  const waitForProjectRag = async (expected: number) => {
    const deadline = Date.now() + 5000;
    while (projectNotesWithRag() !== expected && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(projectNotesWithRag(), expected, 'project snapshot should reflect the note edit without Reload');
  };
  assert.equal(projectNotesWithRag(), 1);
  try {
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(projectNote));
    const editor = await vscode.window.showTextDocument(doc);
    assert.ok(await editor.edit(edit => { edit.insert(doc.positionAt(doc.getText().length), '\n#rag\n'); }));
    assert.ok(await doc.save());
    await waitForProjectRag(2);
    writeFileSync(projectNote, originalProjectNote);
    await waitForProjectRag(1);
  } finally {
    writeFileSync(projectNote, originalProjectNote);
  }
  await api.receive({ type: 'show', source: 'vault' });
  assert.equal(api.snapshot()?.source, 'vault');
  assert.deepEqual(Object.keys(api.snapshot()!.raw as object), ['llm']);
  // A connected vault outside the workspace must refresh after both editor saves and external edits.
  const vaultNote = join(vaultRoot, 'notes/llm.md');
  const originalVaultNote = readFileSync(vaultNote, 'utf8');
  const vaultNotesWithRag = () => api.snapshot()?.documents.filter(doc => doc.tags.includes('rag')).length;
  const waitForRag = async (expected: number) => {
    const deadline = Date.now() + 5000;
    while (vaultNotesWithRag() !== expected && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(vaultNotesWithRag(), expected, 'vault snapshot should reflect the note edit without Reload');
  };
  assert.equal(vaultNotesWithRag(), 0);
  try {
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(vaultNote));
    const editor = await vscode.window.showTextDocument(doc);
    assert.ok(await editor.edit(edit => { edit.insert(doc.positionAt(doc.getText().length), '\n#rag\n'); }));
    assert.ok(await doc.save());
    await waitForRag(1);
    writeFileSync(vaultNote, originalVaultNote);
    await waitForRag(0);
  } finally {
    writeFileSync(vaultNote, originalVaultNote);
  }
  await api.receive({ type: 'open-document', source: 'vault', path: 'notes/llm.md' });
  const opened = vscode.window.activeTextEditor.document;
  assert.equal(opened.uri.scheme, 'tag-ontology-vault');
  assert.match(opened.getText(), /# LLM/);
  await api.receive({ type: 'open-document', source: 'vault', path: '../smoke-project/README.md' });
  assert.equal(vscode.window.activeTextEditor.document, opened);
  // The content provider itself refuses a URI outside the vault, not only the open-document path check.
  await assert.rejects(
    Promise.resolve(
      vscode.workspace.openTextDocument(vscode.Uri.file(join(projectRoot, 'README.md')).with({ scheme: 'tag-ontology-vault' })),
    ),
  );
  const before = [
    readFileSync(join(vaultRoot, 'tow/tag-dictionary.json')),
    readFileSync(join(projectRoot, '.tow/tag-dictionary.json')),
  ];
  await api.receive({
    type: 'save-change',
    change: { kind: 'add', draft: { name: 'x', description: '', aliases: [], parents: [], children: [], related: [] } },
    base: {},
  });
  assert.deepEqual(
    [readFileSync(join(vaultRoot, 'tow/tag-dictionary.json')), readFileSync(join(projectRoot, '.tow/tag-dictionary.json'))],
    before,
  );
  await api.receive({ type: 'show', source: 'project' });
  assert.equal(api.snapshot()?.source, 'project');

  // The graph panel loads dist/graph.js + dist/graph.css under strict CSP, switches layouts, and persists workspace state.
  await vscode.commands.executeCommand('tagOntology.openGraph');
  await waitForWebviewReady(api.graphReady, 15_000, 'graph webview did not report ready');
  await api.receiveGraph({ type: 'save-state', patch: { layout: 'tree', expanded: ['rag'] } });
  assert.equal(api.graphState().layout, 'tree');
  assert.deepEqual(api.graphState().expanded, ['rag']);
  await api.receiveGraph({ type: 'save-state', patch: { layout: 'mindmap' } });
  assert.equal(api.graphState().layout, 'mindmap');
  await vscode.commands.executeCommand('tagOntology.open3dGraph');
  await api.receiveGraph({ type: 'save-state', patch: { layout: '3d', display: { perspectiveLabels: false } } });
  assert.equal(api.graphState().layout, '3d');
  assert.equal(api.graphState().display.perspectiveLabels, false);
  await vscode.commands.executeCommand('tagOntology.openExplorer');
  await api.receiveGraph({ type: 'save-state', patch: { layout: 'explorer' } });
  assert.equal(api.graphState().layout, 'explorer');
  await api.receiveGraph({ type: 'show-note', path: 'README.md' });
  await api.receiveGraph({ type: 'show-group', tag: 'rag', notes: [{ path: 'README.md', mtime: s.documents[0]!.mtime! }] });
  await api.receive({ type: 'take-out-notes', tag: 'rag', paths: ['README.md'] });
  await api.receiveGraph({ type: 'open-document', source: 'project', path: 'README.md' });
  isAt(vscode.window.activeTextEditor.document.uri.fsPath, join(projectRoot, 'README.md'));
  await api.receive({ type: 'show', source: 'vault' });
  await api.receiveGraph({ type: 'open-document', source: 'vault', path: 'notes/llm.md' });
  assert.equal(vscode.window.activeTextEditor.document.uri.scheme, 'tag-ontology-vault');
  assert.deepEqual(
    [readFileSync(join(vaultRoot, 'tow/tag-dictionary.json')), readFileSync(join(projectRoot, '.tow/tag-dictionary.json'))],
    before,
  );
  await api.receive({ type: 'show', source: 'project' });
  await api.receiveGraph({ type: 'save-state', patch: { layout: 'force', expanded: [], display: { perspectiveLabels: true } } });
  assert.equal(api.graphState().layout, 'force');
  assert.equal(api.graphState().display.perspectiveLabels, true);
  await api.receiveGraph({
    type: 'update-settings',
    patch: { tagSizeMode: 'cumulative', tagSizeBasis: 'link', noteLinkSize: false, focusMode: 'direct+notes' },
  });
  assert.equal(vscode.workspace.getConfiguration('tagOntology').get('tagSizeMode'), 'cumulative');
  assert.equal(vscode.workspace.getConfiguration('tagOntology').get('tagSizeBasis'), 'link');
  assert.equal(vscode.workspace.getConfiguration('tagOntology').get('noteLinkSize'), false);
  assert.equal(vscode.workspace.getConfiguration('tagOntology').get('focusMode'), 'direct+notes');
  await api.receiveGraph({
    type: 'update-settings',
    patch: { tagSizeMode: 'visible', tagSizeBasis: 'tag+link', noteLinkSize: true, focusMode: 'off' },
  });

  // Both requests of the sidebar that change the notes reach them: their text, and the tags they have in .tow/.
  const touched = ['.tow/documents.json', '.tow/tag-dictionary.json', 'docs/guide.md'].map(path => join(projectRoot, path));
  const originals = touched.map(file => readFileSync(file));
  const tagsOf = (path: string) => api.snapshot()?.documents.find(document => document.path === path)?.tags;
  const paths = ['README.md', 'docs/guide.md'];
  // A note in another encoding: bytes that are not UTF-8 must not be saved as something else.
  const latin1 = join(projectRoot, 'docs/latin1.md');
  const latin1Bytes = Buffer.from('---\ntags: [rag]\n---\ncaf\xe9\n', 'latin1');
  try {
    writeFileSync(latin1, latin1Bytes);
    await api.reload();
    assert.deepEqual(tagsOf('docs/latin1.md'), ['rag']);
    await api.receive({ type: 'rewrite-notes', from: 'rag', to: 'retrieval', paths: ['docs/latin1.md'] });
    assert.deepEqual(readFileSync(latin1), latin1Bytes);
    await api.receive({ type: 'rewrite-notes', from: 'rag', to: 'retrieval', paths });
    assert.deepEqual(tagsOf('README.md'), ['retrieval']);
    const base: unknown = JSON.parse(readFileSync(touched[1]!, 'utf8'));
    const draft = { name: 'search', description: 'x', aliases: [], parents: ['rag'], children: [], related: [] };
    await api.receive({
      type: 'save-change', change: { kind: 'edit', tag: 'retrieval', draft }, base,
      rewriteNotes: { from: 'retrieval', to: 'search', paths },
    });
    assert.deepEqual(paths.map(tagsOf), [['search'], ['search']]);
    assert.deepEqual(JSON.parse(readFileSync(touched[0]!, 'utf8')), { 'README.md': { tags: ['search'], sha256: '0' } });
    // Neither the notes nor .tow/ change when .tow/ leads out of the project.
    const tow = join(projectRoot, '.tow'), away = mkdtempSync(join(projectRoot, '..', 'away-'));
    renameSync(tow, join(away, 'tow'));
    symlinkSync(join(away, 'tow'), tow, 'junction');
    try {
      const files = [join(tow, 'documents.json'), touched[2]!], before = files.map(file => readFileSync(file, 'utf8'));
      await assert.rejects(api.receive({ type: 'rewrite-notes', from: 'search', to: 'rag', paths }), /\.tow, which is a link that leads out/);
      // A rename stops before the dictionary is saved.
      const dictionary = JSON.parse(readFileSync(touched[1]!, 'utf8')) as RawDictionary;
      await api.receive({
        type: 'save-change', change: { kind: 'edit', tag: 'search', draft: { ...draft, name: 'finding' } }, base: dictionary,
        rewriteNotes: { from: 'search', to: 'finding', paths },
      });
      assert.deepEqual(JSON.parse(readFileSync(touched[1]!, 'utf8')), dictionary);
      assert.deepEqual(files.map(file => readFileSync(file, 'utf8')), before);
    } finally {
      unlinkSync(tow);
      renameSync(join(away, 'tow'), tow);
      rmSync(away, { recursive: true, force: true });
    }
  } finally {
    rmSync(latin1, { force: true });
    for (const [i, file] of touched.entries()) writeFileSync(file, originals[i]!);
  }
}
