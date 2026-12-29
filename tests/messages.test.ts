import assert from 'node:assert/strict';
import test from 'node:test';
import { asGraphWebviewMessage, asWebviewMessage } from '../src/host/messages.ts';

test('asWebviewMessage validates rewrite-notes tag names and rejects empty or control characters', () => {
  assert.deepEqual(
    asWebviewMessage({ type: 'rewrite-notes', from: 'rag', to: 'retrieval', paths: ['a.md'] }),
    { type: 'rewrite-notes', from: 'rag', to: 'retrieval', paths: ['a.md'] },
  );
  for (const bad of [
    { from: '', to: 'retrieval', paths: ['a.md'] },
    { from: '   ', to: 'retrieval', paths: ['a.md'] },
    { from: 'rag', to: '', paths: ['a.md'] },
    { from: 'rag\nfoo', to: 'retrieval', paths: ['a.md'] },
    { from: 'rag', to: 'ret\rrieval', paths: ['a.md'] },
    { from: 'rag\0', to: 'retrieval', paths: ['a.md'] },
    { from: 'rag\t', to: 'retrieval', paths: ['a.md'] },
    { from: 'rag', to: 'ret\x1b[31m', paths: ['a.md'] },
  ]) {
    assert.equal(asWebviewMessage({ type: 'rewrite-notes', ...bad }), null);
  }
  const savedWithoutBadRewrite = asWebviewMessage({
    type: 'save-change',
    change: { kind: 'delete', tag: 'rag' },
    base: {},
    rewriteNotes: { from: 'rag\n', to: 'retrieval', paths: ['a.md'] },
  });
  assert.deepEqual(savedWithoutBadRewrite, {
    type: 'save-change',
    change: { kind: 'delete', tag: 'rag' },
    base: {},
  });
});

test('asGraphWebviewMessage uses null-prototype groups and rejects prototype-pollution keys', () => {
  const valid = asGraphWebviewMessage({
    type: 'update-groups',
    groups: { rag: [{ path: 'a.md', mtime: 123 }] },
  });
  assert.ok(valid && valid.type === 'update-groups');
  assert.equal(Object.getPrototypeOf(valid.groups), null);
  assert.deepEqual(valid.groups.rag, [{ path: 'a.md', mtime: 123 }]);

  for (const key of ['__proto__', 'constructor', 'prototype']) {
    const rawGroups = JSON.parse(`{"${key}": [{"path": "a.md", "mtime": 1}]}`) as unknown;
    assert.equal(asGraphWebviewMessage({ type: 'update-groups', groups: rawGroups }), null);
    assert.equal(asGraphWebviewMessage({ type: 'show-group', tag: key, notes: [{ path: 'a.md', mtime: 1 }] }), null);
  }
});

test('asGraphWebviewMessage validates state and settings patches and rejects malformed inputs', () => {
  assert.deepEqual(
    asGraphWebviewMessage({
      type: 'save-state',
      patch: { layout: '3d', showNotes: true, filters: { search: 'ai', orphans: false } },
    }),
    {
      type: 'save-state',
      patch: { layout: '3d', showNotes: true, filters: { search: 'ai', orphans: false } },
    },
  );
  assert.equal(asGraphWebviewMessage({ type: 'save-state', patch: null }), null);
  assert.equal(asGraphWebviewMessage({ type: 'open-graph', layout: 'bogus' }), null);
  assert.equal(asGraphWebviewMessage({ type: 'open-graph', newTab: 'yes' }), null);
  assert.deepEqual(
    asGraphWebviewMessage({ type: 'update-settings', patch: { tagSizeMode: 'cumulative', noteLinkSize: false } }),
    { type: 'update-settings', patch: { tagSizeMode: 'cumulative', noteLinkSize: false } },
  );
});
