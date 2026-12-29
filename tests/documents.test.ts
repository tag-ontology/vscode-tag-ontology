import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { OVERLAY_FILES, collectDocuments, rewriteOverlayTags, type DocumentInfo } from '../src/host/documents.ts';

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

test('rewriteOverlayTags leaves unrelated, malformed and missing overlay files alone', () => {
  withTempWorkspace(({ root, writeText }) => {
    assert.deepEqual(rewriteOverlayTags(root, 'rag', 'x', ['a.md']), []);
    const other = '{ "a.md": { "tags": ["llm"] } }', broken = '{ "a.md": { "tags": "rag" } }';
    writeText('.tow/documents.json', other);
    writeText('.tow/documents.local.json', broken);
    assert.deepEqual(rewriteOverlayTags(root, 'rag', 'x', ['a.md']), []);
    assert.equal(readFileSync(join(root, '.tow/documents.json'), 'utf8'), other);
    assert.equal(readFileSync(join(root, '.tow/documents.local.json'), 'utf8'), broken);
  });
});

test('rewriteOverlayTags does not write through a link that leads out of the project', { skip: process.platform === 'win32' }, () => {
  withTempWorkspace(({ root, mkdir }) => {
    const outside = `${root}-outside.json`, text = '{"a.md": {"tags": ["rag"]}}';
    writeFileSync(outside, text);
    try {
      mkdir('.tow');
      symlinkSync(outside, join(root, '.tow/documents.json'));
      assert.deepEqual(rewriteOverlayTags(root, 'rag', 'x', ['a.md']), ['a.md']);
      assert.equal(readFileSync(outside, 'utf8'), text);
      assert.deepEqual(JSON.parse(readFileSync(join(root, '.tow/documents.json'), 'utf8')), { 'a.md': { tags: ['x'] } });
    } finally {
      rmSync(outside);
    }
  });
});
