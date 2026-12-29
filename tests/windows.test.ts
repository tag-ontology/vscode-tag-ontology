// What only Windows has: other spellings of a folder, drives that stand for one, and files that another program holds.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { draftOf } from 'tag-ontology';
import { planTagRewrite, saveRename } from '../src/host/documents.ts';
import { readSnapshot } from '../src/host/snapshot.ts';

const skip = process.platform !== 'win32';
const base = { rag: { description: 'R', broader: [] } }, note = '---\ntags: [rag]\n---\nx\n';

async function withVault(run: (root: string, home: string) => void | Promise<void>): Promise<void> {
  const at = mkdtempSync(join(tmpdir(), 'tow-win-')), root = join(at, 'a vault');
  mkdirSync(join(root, 'tow'), { recursive: true });
  writeFileSync(join(root, 'tow/config.json'), '{"kind": "vault", "scope": "vault"}');
  writeFileSync(join(root, 'tow/tag-dictionary.json'), JSON.stringify(base));
  for (const name of ['a.md', 'b.md']) writeFileSync(join(root, name), note);
  try {
    await run(root, join(at, 'home'));
  } finally {
    rmSync(at, { recursive: true, force: true, maxRetries: 10 });
  }
}

const rename = (root: string) => saveRename(
  root, join(root, 'tow/tag-dictionary.json'), [{ kind: 'edit', tag: 'rag', draft: { ...draftOf(base, 'rag'), name: 'new' } }], base,
  planTagRewrite(root, 'rag', 'new', ['a.md', 'b.md']),
);

test('an opened vault is not its own connected vault, by any spelling', { skip }, () => withVault((root, home) => {
  const long = realpathSync.native(root), other = long.replace(/^./, drive => drive === drive.toLowerCase() ? drive.toUpperCase() : drive.toLowerCase());
  for (const opened of [root, long, other]) {
    for (const connected of [root, long, other]) assert.equal(readSnapshot(opened, 'project', { TOW_VAULT: connected }, home).vault, null, `${opened} ${connected}`);
  }
}));

test('a project on a drive that stands for a folder is read and written through that drive', { skip }, () => withVault((root, home) => {
  execFileSync('subst', ['Q:', root]);
  try {
    assert.equal(readSnapshot('Q:\\', 'project', {}, home).root, 'Q:\\');
    assert.deepEqual(rename('Q:\\').updated, ['a.md', 'b.md']);
    assert.equal(readFileSync(join(root, 'a.md'), 'utf8'), note.replace('rag', 'new'));
  } finally {
    execFileSync('subst', ['Q:', '/d']);
  }
}));

test('a note that another program holds stops a rename, and nothing has changed', { skip }, () => withVault(async root => {
  const files = ['a.md', 'b.md', 'tow/tag-dictionary.json'].map(name => join(root, name)), read = () => files.map(file => readFileSync(file, 'utf8')), before = read();
  const holder = spawn('powershell', ['-NoProfile', '-Command', `$f = [IO.File]::Open($env:HELD, 'Open', 'Read', 'Read'); 'held'; Start-Sleep 60`], { env: { ...process.env, HELD: files[1] }, stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    await once(holder.stdout, 'data');
    const { result, updated } = rename(root);
    assert.deepEqual(updated, []);
    assert.match(!result.ok && result.reason === 'invalid' ? result.message : '', /^Nothing was changed: b\.md can't be written/);
    assert.deepEqual(read(), before);
  } finally {
    holder.kill();
    await once(holder, 'close');
  }
  assert.equal(rename(root).result.ok, true);
}));
