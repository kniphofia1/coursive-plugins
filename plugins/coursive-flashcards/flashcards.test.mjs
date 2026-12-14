import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { day, fresh, review, recall, interval } from './fsrs.mjs';
import { parseBook, exportAnki } from './books.mjs';
import { register, due } from './index.mjs';

const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-7, actual);
test('inverse forgetting curve and initial FSRS-6 parameters', () => {
  for (const retention of [0.8, 0.9, 0.95]) close(recall(interval(4.3, retention), 4.3), retention);
  const choices = [1, 2, 3, 4].map(g => review(fresh(), g, 0));
  assert.deepEqual(choices.map(s => s.stability), [0.212, 1.2931, 2.3065, 8.2956]);
  assert.deepEqual(choices.map(s => s.due_ms), [60000, 600000, 2 * day, 8 * day]);
  assert.equal(choices[3].difficulty, 1);
  assert.throws(() => review(fresh(), 0));
  assert.throws(() => interval(1, 1));
});

test('recall, lapse, short-term learning and graduation have fixed numerical results', () => {
  const first = review(fresh(), 3, 0);
  close(first.difficulty, 2.1181039705);
  const good = review(first, 3, 3 * day);
  close(good.stability, 13.8269036944);
  assert.ok(review(first, 2, 3 * day).stability < good.stability);
  assert.ok(review(first, 4, 3 * day).stability > good.stability);
  const missed = review(good, 1, 11 * day);
  assert.equal(missed.state, 'relearning');
  close(missed.stability, 1.6324868433);
  close(missed.difficulty, 7.3922381323);
  const hard = review(missed, 2, missed.due_ms);
  assert.equal(hard.state, 'relearning');
  assert.equal(hard.stability, missed.stability);
  const easy = review(hard, 4, 15 * day);
  close(easy.stability, 7.8725080207);
  assert.equal(easy.due_ms, 23 * day);
  assert.equal(easy.state, 'review');
  assert.throws(() => review(easy, 2, 0));
});

test('long histories stay chronological, bounded and compatible with the portable facet', () => {
  let s = fresh();
  for (let i = 0; i < 4200; i++) s = review(s, (i % 4) + 1, i * day);
  assert.equal(s.history.length, 4096);
  assert.equal(s.history[0].at_ms, 104 * day);
  assert.ok(s.difficulty >= 1 && s.difficulty <= 10 && s.stability > 0 && s.stability <= 36500);
  assert.deepEqual(JSON.parse(JSON.stringify(s)), s);
});

test('CSV quoted fields, JSON aliases and Anki import/export preserve the two faces', () => {
  const csv = parseBook('word,tag,translation\r\nword,exam,"a, ""term""\nline"');
  assert.equal(csv[0].back, 'a, "term"\nline');
  assert.deepEqual(parseBook(exportAnki(csv)), csv);
  assert.deepEqual(parseBook('[{"word":"x","translation":"y"}]'), parseBook('x\ty\ttag'));
  assert.deepEqual(parseBook('{"x":"y"}'), parseBook('x,y'));
  assert.throws(() => parseBook('word,translation\nmissing'));
});

const scope = 'e'.repeat(64);
const args = { scope, card_id: 'word', title: 'page', text: '页', type: 'text', edit: 1, sources: [
  { kind: 'selection', selection: { kind: 'pdf', quote: 'page', card_id: 'paper', page: 14, rects: [[0, 0, 1, 1]], utf16_range: [0, 4] } },
  { kind: 'selection', selection: { kind: 'subtitle', quote: 'page', card_id: 'cue', sentence: 'Turn the page.', media_ref: 'video.1', start_ms: 258000, end_ms: 260000 } },
] };
function fixture(root) {
  const data = new Map(), actions = new Map();
  const storage = { get: k => structuredClone(data.get(k)), set: (k, v) => data.set(k, structuredClone(v)) };
  const load = () => register({ storage, action: (k, v) => actions.set(k, v) }, { root, clock: () => 1000 });
  load();
  const run = (name, args = {}, extra = {}) => actions.get(name)(args, { approved: 'ok', viewId: 'daily', ...extra });
  return { run, data, load };
}

test('queue persists across reloads, preserves both anchors and rejects stale grades', async () => {
  const { run, data, load } = fixture();
  await run('enroll', args);
  const state = (await run('start')).statePatch.patch;
  assert.equal((await run('jump', {}, { state })).viewPatch.patch.jump.selection.page, 14);
  const second = (await run('next_source', {}, { state })).statePatch.patch;
  assert.equal((await run('jump', {}, { state: second })).viewPatch.patch.jump.selection.start_ms, 258000);
  const back = (await run('flip', {}, { state })).statePatch.patch;
  const rate = () => run('rate', { ...back, rating: 3 }, { state: back });
  await rate();
  await assert.rejects(rate(), /已变更/);
  load();
  await run('enroll', args);
  assert.equal(data.get('cards').length, 1);
  assert.equal((await run('sync_card', args)).viewPatch.patch.study.srs.history[0].rating, 3);
  assert.equal((await run('start')).statePatch.patch.face, 'empty');
});

test('ink summaries deduplicate by trace, isolate canvases and never invoke assist', async () => {
  const { run, data } = fixture();
  await run('enroll', args);
  let calls = 0;
  for (const [id, workspace] of [['a', scope], ['a', scope], ['b', 'c'.repeat(64)]]) {
    await run('on_card_ink', { schema: 'canvas.card.ink@1', traceId: id, scope: workspace,
      cards: [{ card_id: 'word', added: 5, erased: 3, last_active_ms: 80 }] }, { assist: () => calls++ });
  }
  assert.equal(calls, 0);
  assert.equal(data.get('practice').byId[scope + ':word'].added, 5);
  assert.match((await run('start')).statePatch.patch.practice, /重点/);
  assert.deepEqual(data.get('cards')[0].srs.history, []);
});

test('a model is called only after approval, uncertain readings do not penalize, error schedules Again', async () => {
  const { run, data } = fixture();
  await run('enroll', args);
  let calls = 0;
  const grade = (word, approved = 'ok') => run('grade', { ...args, study_request: { png: 'fixture' } },
    { approved, assist: async () => { calls++; return word; } });
  assert.throws(() => grade('pge', ''), /批准/);
  assert.equal(calls, 0);
  await grade('page');
  await grade('UNKNOWN');
  assert.equal(data.get('cards')[0].srs.history.length, 0);
  await grade('pge');
  const [c] = data.get('cards');
  assert.equal(c.srs.history[0].rating, 1);
  assert.equal(due([c], 60999).length, 0);
  assert.equal(due([c], 61000).length, 1);
});

test('local file import requires checksum and export creates a new Anki TSV', async t => {
  const root = await mkdtemp(join(tmpdir(), 'book-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { run } = fixture(root);
  const bytes = 'learn,学习';
  await mkdir(join(root, 'inbox'));
  await writeFile(join(root, 'inbox', 'my.csv'), bytes);
  await assert.rejects(run('import_book', { file: 'my.csv', sha256: '0'.repeat(64) }));
  await run('import_book', { file: 'my.csv', sha256: createHash('sha256').update(bytes).digest('hex') });
  await run('export_anki');
  const out = (await readdir(root)).find(n => n.endsWith('.tsv'));
  assert.deepEqual(parseBook(await readFile(join(root, out), 'utf8')), parseBook(bytes));
});
