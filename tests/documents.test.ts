import assert from 'node:assert/strict';
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { draftOf } from 'tag-ontology';
import { LinkError, OVERLAY_FILES, leadsOutMessage, planOverlayRename } from 'tag-ontology/vault';
import { saveChanges } from '../src/host/dictionary.ts';
import { ensureDictionary } from '../src/host/setup.ts';
import { readSnapshot } from '../src/host/snapshot.ts';
import { collectDocuments, planTagRewrite, saveRename, type DocumentInfo } from '../src/host/documents.ts';

/** Works the change out and writes it. */
function rewriteOverlayTags(...args: Parameters<typeof planOverlayRename>): string[] {
  const plan = planOverlayRename(...args);
  for (const write of plan.writes) write.save();
  return plan.paths;
}

interface TempWorkspace {
  root: string;
  note: (relativePath: string, content: string) => void;
  json: (relativePath: string, value: unknown) => void;
  writeText: (relativePath: string, text: string) => void;
  mkdir: (relativePath: string) => void;
  collect: (scope?: { exclude?: readonly string[]; docs?: readonly string[] }) => ReturnType<typeof collectDocuments>;
  doc: (path: string, scope?: { exclude?: readonly string[]; docs?: readonly string[] }) => DocumentInfo;
}

function withTempWorkspace(run: (ws: TempWorkspace) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'vscode-tow-docs-'));
  try {
    const writeText = (relativePath: string, text: string): void => {
      const target = join(root, relativePath);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, text, 'utf8');
    };
    const json = (relativePath: string, value: unknown): void => {
      writeText(relativePath, JSON.stringify(value));
    };
    const mkdir = (relativePath: string): void => {
      mkdirSync(join(root, relativePath), { recursive: true });
    };
    const collect = (scope?: { exclude?: readonly string[]; docs?: readonly string[] }) =>
      collectDocuments(root, {
        exclude: scope?.exclude ?? [],
        docs: scope?.docs ?? [],
      });
    const doc = (path: string, scope?: { exclude?: readonly string[]; docs?: readonly string[] }): DocumentInfo => {
      const found = collect(scope).documents.find(item => item.path === path);
      assert.ok(found, `expected document ${path}`);
      return found;
    };
    run({ root, note: writeText, json, writeText, mkdir, collect, doc });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('OVERLAY_FILES lists the shared and local overlay paths in precedence order', () => {
  assert.deepEqual(OVERLAY_FILES, ['.tow/documents.json', '.tow/documents.local.json']);
});

test('collectDocuments merges frontmatter, body and overlay tags in order without duplicates', () => {
  withTempWorkspace(({ note, json, collect }) => {
    note('a.md', '---\ntags: [x, y]\n---\n#y #z\n');
    json('.tow/documents.json', { 'a.md': { tags: ['w', 'x'], sha256: '0' } });
    json('.tow/documents.local.json', { 'a.md': { tags: ['v'] } });
    const result = collect();
    assert.deepEqual(result.issues, []);
    assert.deepEqual(result.errors, []);
    assert.deepEqual(
      result.documents.map(({ path, tags, links }) => ({ path, tags, links })),
      [{ path: 'a.md', tags: ['x', 'y', 'z', 'w', 'v'], links: [] }],
    );
    assert.ok(typeof result.documents[0]!.mtime === 'number' && result.documents[0]!.mtime > 0);
  });
});

test('collectDocuments applies exclude globs and docs prefixes', () => {
  withTempWorkspace(({ note, collect }) => {
    note('README.md', '');
    note('docs/a.md', '');
    note('node_modules/p/x.md', '');
    note('docs2/b.md', '');

    const paths = (result: ReturnType<typeof collectDocuments>): string[] => result.documents.map(d => d.path);
    assert.deepEqual(paths(collect({ exclude: ['node_modules'], docs: [] })), ['README.md', 'docs/a.md', 'docs2/b.md']);
    assert.deepEqual(paths(collect({ exclude: [], docs: ['docs'] })), ['docs/a.md']);
  });
});

test('collectDocuments resolves links among the collected documents', () => {
  withTempWorkspace(({ note, doc }) => {
    note('a.md', '[[b]] [t](sub/c.md) [[missing]] [[b]] [dup](b.md)\n');
    note('b.md', '');
    note('sub/c.md', '');
    assert.deepEqual(doc('a.md').links, ['b.md', 'sub/c.md']);
  });
});

test('collectDocuments drops links targeting excluded or out-of-docs notes', () => {
  withTempWorkspace(({ note, doc }) => {
    note('README.md', '');
    note('vendor/ignored.md', '');
    note('docs/a.md', '[[README]] [[ignored]] [[b]]\n');
    note('docs/b.md', '');
    assert.deepEqual(doc('docs/a.md', { exclude: ['vendor'], docs: ['docs'] }).links, ['docs/b.md']);
  });
});

test('collectDocuments keeps scanning when an overlay file is invalid', () => {
  withTempWorkspace(({ note, writeText, collect }) => {
    note('a.md', '---\ntags: [x]\n---\n');
    writeText('.tow/documents.json', '{');
    const result = collect();
    assert.deepEqual(result.documents[0]?.tags, ['x']);
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0]!, /documents\.json/);
  });

  withTempWorkspace(({ note, json, collect }) => {
    note('a.md', '---\ntags: [x]\n---\n');
    json('.tow/documents.json', { 'a.md': { tags: ['y'] } });
    json('.tow/documents.local.json', { '../escape.md': { tags: ['z'] } });
    const result = collect();
    assert.deepEqual(result.documents[0]?.tags, ['x']);
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0]!, /documents\.local\.json/);
  });
});

test('collectDocuments rethrows non-OverlayError exceptions when reading overlays', () => {
  withTempWorkspace(({ note, mkdir, collect }) => {
    note('a.md', '');
    mkdir('.tow/documents.json');
    assert.throws(() => collect(), error => error instanceof Error && 'code' in error && error.code === 'EISDIR');
  });
});

test('collectDocuments warns about overlay keys for missing files', () => {
  withTempWorkspace(({ note, json, collect }) => {
    note('README.md', '');
    json('.tow/documents.json', {
      'gone.md': { tags: ['x'] },
      'README.md': { tags: ['y'] },
    });
    const result = collect({ exclude: [], docs: ['docs'] });
    assert.deepEqual(
      result.issues.map(i => ({ code: i.code, path: i.path })),
      [{ code: 'overlay-missing-note', path: 'gone.md' }],
    );
  });
});

test('collectDocuments filters scan issues to notes inside docs scope', () => {
  withTempWorkspace(({ note, collect }) => {
    note('README.md', '---\n[\n---\n');
    note('docs/bad.md', '---\n[\n---\n');
    assert.deepEqual(
      collect({ exclude: [], docs: [] }).issues.map(i => ({ code: i.code, path: i.path })),
      [
        { code: 'invalid-frontmatter', path: 'README.md' },
        { code: 'invalid-frontmatter', path: 'docs/bad.md' },
      ],
    );
    assert.deepEqual(
      collect({ exclude: [], docs: ['docs'] }).issues.map(i => ({ code: i.code, path: i.path })),
      [{ code: 'invalid-frontmatter', path: 'docs/bad.md' }],
    );
  });
});

test('collectDocuments reads .tow/documents.local.json when .tow/documents.json is absent', () => {
  withTempWorkspace(({ note, json, collect }) => {
    note('a.md', '');
    json('.tow/documents.local.json', { 'a.md': { tags: ['local-only'] } });
    const result = collect();
    assert.deepEqual(result.issues, []);
    assert.deepEqual(result.errors, []);
    assert.deepEqual(
      result.documents.map(({ path, tags, links }) => ({ path, tags, links })),
      [{ path: 'a.md', tags: ['local-only'], links: [] }],
    );
  });
});

test('collectDocuments works without overlay files', () => {
  withTempWorkspace(({ note, collect }) => {
    note('a.md', '');
    const result = collect();
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.issues, []);
    assert.deepEqual(
      result.documents.map(({ path, tags, links }) => ({ path, tags, links })),
      [{ path: 'a.md', tags: [], links: [] }],
    );
  });
});

test('rewriteOverlayTags renames a tag in both overlay files and keeps the rest of each entry', () => {
  withTempWorkspace(({ root, note, json, writeText, doc }) => {
    for (const path of ['a.md', 'b.md', 'c.md', 'd.md', 'e.md']) note(path, '');
    json('.tow/documents.json', {
      'a.md': { tags: ['RAG', 'llm'], sha256: '0', updated: '2026-12-29' },
      './b.md': { tags: ['rag', 'retrieval'], sha256: '1' },
      'c.md': { tags: ['ragged'], sha256: '2' },
      'd.md': { tags: ['rag'], sha256: '3' },
      'e.md': { tags: ['Retrieval', 'rag'] },
    });
    writeText('.tow/documents.local.json', '{\r\n"a.md": {"tags": ["#rag"]}\r\n}\r\n');
    assert.deepEqual(rewriteOverlayTags(root, 'rag', 'retrieval', ['a.md', 'b.md', 'c.md', 'e.md']), ['a.md', 'b.md', 'e.md']);
    assert.deepEqual(JSON.parse(readFileSync(join(root, '.tow/documents.json'), 'utf8')), {
      'a.md': { tags: ['retrieval', 'llm'], sha256: '0', updated: '2026-12-29' },
      './b.md': { tags: ['retrieval'], sha256: '1' },
      'c.md': { tags: ['ragged'], sha256: '2' },
      'd.md': { tags: ['rag'], sha256: '3' },
      'e.md': { tags: ['Retrieval'] },
    });
    assert.equal(readFileSync(join(root, '.tow/documents.local.json'), 'utf8'), '{\r\n"a.md": {"tags": ["retrieval"]}\r\n}\r\n');
    assert.deepEqual(doc('a.md').tags, ['retrieval', 'llm']);
  });
});

test('rewriteOverlayTags leaves unrelated and missing overlay files alone, and stops at a malformed one', () => {
  withTempWorkspace(({ root, writeText }) => {
    assert.deepEqual(rewriteOverlayTags(root, 'rag', 'x', ['a.md']), []);
    const other = '{ "a.md": { "tags": ["llm"] } }', broken = '{ "a.md": { "tags": "rag" } }';
    writeText('.tow/documents.json', other);
    writeText('.tow/documents.local.json', broken);
    assert.throws(() => rewriteOverlayTags(root, 'llm', 'x', ['a.md']), /\.tow[\\/]documents\.local\.json: overlay entry a\.md must have/);
    assert.equal(readFileSync(join(root, '.tow/documents.json'), 'utf8'), other);
    assert.equal(readFileSync(join(root, '.tow/documents.local.json'), 'utf8'), broken);
  });
});

test('rewriteOverlayTags does not write through a link that leads out of the project', () => {
  withTempWorkspace(({ root, mkdir }) => {
    const outside = `${root}-outside.json`, text = '{"a.md": {"tags": ["rag"]}}';
    writeFileSync(outside, text);
    try {
      mkdir('.tow');
      const linkPath = join(root, '.tow/documents.json');
      symlinkSync(outside, linkPath);
      assert.throws(() => rewriteOverlayTags(root, 'rag', 'x', ['a.md']), error => error instanceof LinkError && /symbolic link/.test(error.message));
      assert.equal(readFileSync(outside, 'utf8'), text);
      assert.equal(fs.lstatSync(linkPath).isSymbolicLink(), true);
    } finally {
      rmSync(outside);
    }
  });
});

test('planTagRewrite changes the text and the .tow/ tags of a document together, or neither', () => {
  withTempWorkspace(({ root, note, json }) => {
    const text = '---\ntags: [rag]\n---\nx\n', latin1 = Buffer.from(`${text}caf\xe9\n`, 'latin1');
    const read = (path: string) => readFileSync(join(root, path), 'utf8'), tagsIn = (path: string) => (JSON.parse(read('.tow/documents.json')) as Record<string, { tags: string[] }>)[path]?.tags;
    note('a.md', text);
    note('only-tow.md', 'x');
    writeFileSync(join(root, 'other.md'), latin1);
    writeFileSync(join(root, 'closed.md'), text, { mode: 0o444 });
    const outside = `${root}-outside.md`;
    writeFileSync(outside, text);
    symlinkSync(outside, join(root, 'link.md'));
    const paths = ['a.md', 'only-tow.md', 'other.md', 'closed.md', 'link.md'];
    json('.tow/documents.json', Object.fromEntries(paths.map(path => [path, { tags: ['rag'], sha256: '0' }])));
    try {
      const before = read('.tow/documents.json');
      const plan = planTagRewrite(root, 'rag', 'new', paths);
      assert.deepEqual([read('a.md'), read('.tow/documents.json')], [text, before], 'nothing is written yet');
      assert.deepEqual([plan.left, plan.outside], [process.getuid?.() === 0 ? ['other.md'] : ['other.md', 'closed.md'], ['link.md']]);
      assert.equal(leadsOutMessage(root, [join(root, 'link.md')]), `Left as it is: link.md, which is a link that leads out of this folder. Replace the link with a file or folder of its own.`);
      assert.deepEqual(plan.save().slice(0, 2), ['a.md', 'only-tow.md'].slice(0, 2));
      assert.equal(read('a.md'), text.replace('rag', 'new'));
      assert.deepEqual(['a.md', 'only-tow.md', 'other.md', 'link.md'].map(tagsIn), [['new'], ['new'], ['rag'], ['rag']]);
      assert.ok(readFileSync(join(root, 'other.md')).equals(latin1));
      assert.equal(readFileSync(outside, 'utf8'), text);

      // One of the two files can't be read: neither they nor the notes change.
      const now = read('.tow/documents.json');
      writeFileSync(join(root, '.tow/documents.local.json'), Buffer.from('{"a.md": {"tags": ["new"], "x": "\xe9"}}', 'latin1'));
      assert.throws(() => planTagRewrite(root, 'new', 'rag', paths), /\.tow\/documents\.local\.json is not UTF-8 text/);
      assert.deepEqual([read('a.md'), read('.tow/documents.json')], [text.replace('rag', 'new'), now]);

    } finally {
      rmSync(outside);
    }
  });
});

test('a rename that fails while it writes leaves the dictionary, the notes and .tow/ as they were', () => {
  withTempWorkspace(({ root, note, json }) => {
    const text = '---\ntags: [rag]\n---\nx\n', base = { rag: { description: 'R', broader: [] } };
    for (const path of ['a.md', 'b.md']) note(path, text);
    json('.tow/tag-dictionary.json', base);
    for (const name of ['.tow/documents.json', '.tow/documents.local.json']) json(name, { 'a.md': { tags: ['rag'] } });
    const files = ['a.md', 'b.md', '.tow/tag-dictionary.json', '.tow/documents.json', '.tow/documents.local.json'].map(path => join(root, path));
    const read = () => files.map(file => readFileSync(file, 'utf8')), before = read();
    const draft = { ...draftOf(base, 'rag'), name: 'new' };
    const rename = () => saveRename(root, files[2]!, [{ kind: 'edit', tag: 'rag', draft }], base, planTagRewrite(root, 'rag', 'new', ['a.md', 'b.md']));

    // A full disk empties the note that was being written; the .tow/ files fail when they take the place of the old ones.
    const { writeSync: write, renameSync: rename_ } = fs;
    for (const failing of ['b.md', 'documents.json', 'documents.local.json']) {
      let failed = false;
      const fail = (file: unknown): boolean => !failed && String(file).endsWith(failing) && (failed = true);
      let notes = 0;
      fs.writeSync = ((handle: number, content: Uint8Array, at: number, length: number, position: number) => {
        // The second note, after a part of it.
        if (failing.endsWith('.md') && position === 0 && ++notes === 2 && fail(failing)) { write(handle, content, 0, 3, 0); throw new Error('ENOSPC'); }
        return write(handle, content, at, length, position);
      }) as typeof write;
      fs.renameSync = (from, to) => { if (fail(to)) throw new Error('EPERM'); rename_(from, to); };
      syncBuiltinESMExports();
      try {
        const { result, updated } = rename();
        assert.match(!result.ok && result.reason === 'invalid' ? result.message : 'saved', new RegExp(`^Nothing was changed: .*${failing}`));
        assert.deepEqual(updated, []);
      } finally {
        Object.assign(fs, { writeSync: write, renameSync: rename_ });
        syncBuiltinESMExports();
      }
      assert.deepEqual(read(), before, failing);
    }

    // When the dictionary can't be put back either, it stays whole.
    const { writeFileSync: writeFile } = fs;
    let full = false;
    fs.writeSync = ((handle: number, content: Uint8Array, at: number, length: number, position?: number) => {
      // Only notes are written at a position.
      if (typeof position === 'number') { full = true; throw new Error('ENOSPC'); }
      return write(handle, content, at, length, position);
    }) as typeof write;
    fs.writeFileSync = (...args) => {
      if (full) { writeFile(args[0], ''); throw new Error('ENOSPC'); }
      writeFile(...args);
    };
    syncBuiltinESMExports();
    try {
      const { result } = rename();
      assert.match(!result.ok && result.reason === 'invalid' ? result.message : 'saved', /could not be put back: \.tow\/tag-dictionary\.json/);
    } finally {
      Object.assign(fs, { writeSync: write, writeFileSync: writeFile });
      syncBuiltinESMExports();
    }
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(files[2]!, 'utf8')) as object), ['new']);
    json('.tow/tag-dictionary.json', base);
    assert.deepEqual(rename().updated, ['a.md', 'b.md']);
    assert.ok(read().every(content => content.includes('new')));
  });
});

test('nothing is written while the settings can not be read, since they say what to leave out', () => {
  const base = { rag: { description: 'R', broader: [] } }, draft = { ...draftOf(base, 'rag'), name: 'new' };
  const notUtf8 = (kind: string) => Buffer.from(`{"kind": "${kind}", "x": "\xb0\xa1"}`, 'latin1');
  for (const [file, content] of [
    ['.tow/config.json', '{"kind": "project",'], ['.tow/config.json', notUtf8('project')], ['.tow/config.json', '{"kind": "project", "docs": "x"}'],
    ['tow/config.json', '{"kind": "vault",'], ['tow/config.json', notUtf8('vault')], ['tow/config.json', '{"kind": "vault", "unknown": 1}'],
  ] as const) {
    withTempWorkspace(({ root, note, json }) => {
      note('private/a.md', '---\ntags: [rag]\n---\nx\n');
      json('.tow/tag-dictionary.json', base);
      json('tow/tags.json', {});
      writeFileSync(join(root, file), content);
      const dictionary = join(root, '.tow/tag-dictionary.json'), before = readFileSync(dictionary, 'utf8');
      assert.throws(() => planTagRewrite(root, 'rag', 'new', ['private/a.md']), /^Error: Nothing was changed: .*config/);
      const saved = saveChanges(root, dictionary, [{ kind: 'edit', tag: 'rag', draft }], base);
      assert.match(!saved.ok && saved.reason === 'invalid' ? saved.message : 'saved', /^Nothing was changed: .*config/);
      assert.equal(readFileSync(dictionary, 'utf8'), before);
      assert.throws(() => ensureDictionary(root, root, null, join(root, 'other.json')), /config/);
      assert.equal(existsSync(join(root, 'other.json')), false);
    });
  }
});

test('a file named tow or .tow, in the folder or above it, is no reason to stop', () => {
  for (const name of ['tow', '.tow', '../tow']) {
    withTempWorkspace(({ root: above, note }) => {
      const root = join(above, 'project');
      note('project/a.md', '---\ntags: [rag]\n---\nx\n');
      writeFileSync(join(root, name), '#!/bin/sh\n');
      const snapshot = readSnapshot(root, 'project', {}, above);
      assert.deepEqual(snapshot.documents.map(({ path }) => path), ['a.md'], name);
      assert.deepEqual(planTagRewrite(root, 'rag', 'new', ['a.md']).save(), ['a.md']);
    });
  }
});
