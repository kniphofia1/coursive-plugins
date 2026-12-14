import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

const { DICT, FLASH, IMPORT_FIXTURE } = process.env;
const input = JSON.parse(process.argv[3]);
const storage = new Map();
const actions = new Map();
const host = {
  action: (id, fn) => actions.set(id, fn),
  storage: { get: k => structuredClone(storage.get(k)), set: (k, v) => storage.set(k, structuredClone(v)) },
};
const ctx = { approved: true, viewId: 'daily' };
const run = (id, args = {}) => actions.get(id)(args, ctx);
const load = (dir, file = 'index.mjs') => import(pathToFileURL(join(dir, file)));

if (process.argv[2] === 'collect') {
  const { dictionary } = await load(DICT, 'lexicon.mjs');
  (await load(DICT)).register(host, dictionary(join(IMPORT_FIXTURE, 'absent.sqlite')));
  const merges = [];
  for (const selection of input) {
    assert.match((await run('lookup', { selection })).notification.text, /页，页面/);
    merges.push((await run('collect', { selection })).viewPatch.patch.merge);
  }
  console.log(JSON.stringify(merges));
} else {
  (await load(FLASH)).register(host, { clock: () => 1700000000000 });
  const scope = createHash('sha256').update('nb:fixture').digest('hex');
  await run('enroll', { scope, ...input });
  for (const id of ['start', 'flip', 'next_source']) {
    ctx.state = (await run(id)).statePatch.patch;
    if (id === 'flip') {
      assert.match(ctx.state.back, /页，页面/);
      assert.equal((await run('jump')).viewPatch.patch.jump.selection.page, 14);
    }
  }
  const jump = (await run('jump')).viewPatch.patch.jump;
  assert.equal(jump.scope, scope);
  console.log(JSON.stringify(jump.selection));
}
