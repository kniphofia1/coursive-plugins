import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { gzipSync } from 'node:zlib';
import { dictionary, key } from './lexicon.mjs';
import { importDictionary, csv } from './import.mjs';
import { register, wordCard } from './index.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dictionary-'));
  const path = join(dir, 'index.sqlite');
  const dict = dictionary(path);
  t.after(() => { dict.close(); rmSync(dir, { recursive: true, force: true }); });
  function file(name, data) { const f = join(dir, name); writeFileSync(f, data); return f; }
  function load(format, ...files) {
    return importDictionary(format, files, files.map(f => createHash('sha256').update(readFileSync(f)).digest('hex')), path);
  }
  return { file, path, load, dict };
}

test('ECDICT CSV works across chunk splits and reloads an open index', async t => {
  const { load, file, dict } = fixture(t);
  assert.deepEqual(await Array.fromAsync(csv(['a,"b"', '"c\n', 'd",e\r\n'])), [['a', 'b"c\nd', 'e']]);
  const f = file('demo.csv', '\uFEFFword,phonetic,translation,tag,frq\r\nOrbit,ɔːbɪt,"轨道,环绕",cet4 gre,25\r\n');
  assert.equal(await load('ecdict-csv', f), 1);
  const term = await dict.lookup(' “ORBIT” ');
  assert.equal(term.meaning, '轨道,环绕');
  assert.equal(term.phonetic, 'ɔːbɪt');
  assert.equal(term.frequency, 25);
  assert.deepEqual(term.tags, ['cet4', 'gre']);
  await load('json', file('new.json', '{"orbit":"路径"}'));
  assert.equal((await dict.lookup('orbit')).meaning, '路径');
});

test('SQLite ECDICT, JSON synsets, Kaikki and own JSON enrich one local record', async t => {
  const { file, dict, load } = fixture(t);
  const source = file('terms.db', '');
  const db = new DatabaseSync(source);
  db.exec("CREATE TABLE stardict(word, translation, phonetic, bnc); INSERT INTO stardict VALUES('learn','学习','test',5)");
  db.close();
  await load('ecdict-sqlite', source);
  await load('wordnet', file('syn.json', '{"synsets":[{"lemmas":["learn","study"],"antonyms":["forget"]}]}'));
  await load('kaikki', file('roots.jsonl', '{"word":"learn","derived":[{"word":"learner"}]}\n'));
  await load('json', file('terms.json', '[{"word":"learn","root":"learning"}]'));
  const e = await dict.lookup('Learn!');
  assert.equal(e.meaning, '学习');
  assert.deepEqual(e.synonyms, ['study']);
  assert.deepEqual(e.antonyms, ['forget']);
  assert.deepEqual(e.roots, ['learner', 'learning']);
  assert.equal(e.frequency, 5);
});

test('StarDict 64-bit index, dictzip, typed fields and invalid offsets', async t => {
  const { file, dict, load } = fixture(t);
  const data = Buffer.from('ipa\0a unit of text');
  const idx = Buffer.concat([Buffer.from('unit\0'), Buffer.alloc(12)]);
  idx.writeUInt32BE(data.length, idx.length - 4);
  const meta = file('sample.ifo', 'version=3.0.0\nidxoffsetbits=64\nwordcount=1\nidxfilesize=' + idx.length + '\nsametypesequence=tm');
  const words = file('sample.dict.dz', gzipSync(data));
  await load('stardict', meta, file('sample.idx.gz', gzipSync(idx)), words);
  const e = await dict.lookup('unit');
  assert.equal(e.phonetic, 'ipa');
  assert.equal(e.meaning, 'a unit of text');
  idx.writeUInt32BE(999, idx.length - 4);
  await assert.rejects(load('stardict', meta, file('sample.idx', idx), words), /offset/);
});

test('bad checksum and broken late record never replace the live dictionary', async t => {
  const { file, path, dict, load } = fixture(t);
  const good = file('good.json', '{"term":"original"}');
  await load('json', good);
  await assert.rejects(importDictionary('json', [good], ['0'.repeat(64)], path), /mismatch/);
  await assert.rejects(load('kaikki', file('broken.jsonl', '{"word":"term","meaning":"changed"}\n{')));
  assert.equal((await dict.lookup('term')).meaning, 'original');
  assert.equal(key(' Ｔｅｒｍ！'), 'term');
});

test('one approved model call across simultaneous taps, reload and repeated card renders', async t => {
  const { dict } = fixture(t);
  const actions = new Map(), cached = new Map();
  const host = { action: (k, f) => actions.set(k, f), storage: { get: k => cached.get(k), set: (k, v) => cached.set(k, v) } };
  register(host, dict);
  let calls = 0;
  const ctx = { viewId: 'word', approved: 'proposal', assist: async () => { calls++; return 'Remember the page'; } };
  const object = { id: 'object', createdBy: { pluginId: 'coursive-dictionary' }, revision: 1,
    content: wordCard(await dict.lookup('page')), sourceAnchors: [{ kind: 'selection' }] };
  const args = { object, revision: 5 };
  const run = () => actions.get('mnemonic')(args, ctx);
  await assert.rejects(actions.get('mnemonic')(args, { ...ctx, approved: '' }));
  const [result] = await Promise.all([run(), run()]);
  const next = result.viewPatch.patch.canvas.objects[0];
  assert.equal(next.content.data.mnemonic, 'Remember the page');
  assert.deepEqual(next.sourceAnchors, object.sourceAnchors);
  assert.equal(next.revision, 2);
  register(host, dict);
  await run();
  await actions.get('mnemonic')({ object: next, revision: 6 }, ctx);
  assert.equal(calls, 1);
});

test('initial demo fits the resource limit and a missing term can be collected', async t => {
  const { dict } = fixture(t);
  assert.ok(readFileSync(new URL('./demo.json', import.meta.url)).length < 100000);
  const e = await dict.lookup('Hyperspace');
  assert.equal(e.word, 'hyperspace');
  assert.equal(wordCard(e).data.renderer, 'word');
});
