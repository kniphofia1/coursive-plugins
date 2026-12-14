import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, lstat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { normalize, parseBook, exportAnki } from './books.mjs';
import { fresh, review } from './fsrs.mjs';

const note = text => ({ notification: { text } });
const patch = (viewId, patch) => ({ viewPatch: { viewId, patch } });
const state = (viewId, patch) => ({ statePatch: { viewId, patch } });
const local = join(homedir(), '.coursive-flashcards');
const scopeOK = id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
const cardOK = id => typeof id === 'string' && /^[a-zA-Z0-9._:-]{1,100}$/.test(id);
const identity = (scope, id) => scope + ':' + id;

function fromCanvas(args) {
  const { scope, card_id, title, text, sources } = args;
  if (!scopeOK(scope) || !cardOK(card_id) || typeof title !== 'string' || typeof text !== 'string') throw Error('卡片信息无效');
  const front = title.trim() || text.split('\n')[0].trim();
  if (!front) throw Error('请先为卡片添加标题');
  return { id: identity(scope, card_id), front, back: text.trim() || '请回到原卡片查看', scope, card_id,
    sources: Array.isArray(sources) ? sources.slice(0, 32) : [], srs: args.srs ?? fresh() };
}

function merge(cards, rows) {
  const byId = new Map(cards.map(c => [c.id, c]));
  for (const row of rows) {
    const old = byId.get(row.id);
    byId.set(row.id, { ...row, srs: old?.srs ?? row.srs, generation: (old?.generation ?? 0) + 1 });
  }
  return [...byId.values()];
}

export function due(cards, now, ink = {}) {
  const priority = c => {
    const erased = ink[c.id]?.erased ?? 0;
    if (c.srs.state === 'relearning' || c.srs.state === 'learning') return 0;
    if (erased >= 3) return 1;
    return c.srs.state === 'new' ? 3 : 2;
  };
  return cards.filter(c => c.srs.due_ms <= now)
    .sort((a, b) => priority(a) - priority(b) || a.srs.due_ms - b.srs.due_ms);
}

function display(c, count, ink, revealed = false, source = 0) {
  if (!c) return { id: null, generation: null, front: '今天的复习已完成', back: '', face: 'empty', revealed: false,
    progress: '没有到期卡片', practice: '', source: 0, contextLabel: '' };
  const activity = ink[c.id];
  const a = c.sources[source], s = a?.selection;
  const passage = a?.text ?? s?.sentence ?? s?.quote ?? a?.quote ?? '';
  const label = s?.kind === 'subtitle' ? Math.floor(s.start_ms / 60000) + ':' + String(Math.floor(s.start_ms / 1000) % 60).padStart(2, '0')
    : (s?.page ?? a?.page) ? 'p. ' + (s?.page ?? a.page) : '';
  return { id: c.id, generation: c.generation, front: c.front, back: revealed ? c.back : '按 F 翻卡',
    face: c.id + (revealed ? ':back' : ':front'), revealed, progress: '待复习 ' + count, source,
    contextLabel: a ? [source + 1 + '/' + c.sources.length, label, passage].filter(Boolean).join(' · ') : '',
    practice: activity ? '练习笔画 ' + activity.added + ' · 擦除 ' + activity.erased + (activity.erased >= 3 ? ' · 重点复习' : '') : '' };
}

async function bookInput({ data, file, sha256 }, root) {
  if (!file) return data;
  if (!/^[^/\\:\0]{1,160}\.(csv|json|tsv|txt)$/i.test(file) || !/^[a-f0-9]{64}$/i.test(sha256 ?? '')) throw Error('请填写收件箱中的文件名及 SHA-256');
  const path = join(root, 'inbox', file);
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw Error('词表须为不超过 8 MiB 的普通文件');
  const raw = await readFile(path);
  if (createHash('sha256').update(raw).digest('hex') !== sha256.toLowerCase()) throw Error('SHA-256 不符，未导入');
  return raw.toString('utf8');
}

export function register(coursive, { clock = Date.now, root = local } = {}) {
  const { storage } = coursive;
  const cards = async () => (await storage.get('cards')) ?? [];
  const ink = async () => (await storage.get('practice')) ?? { seen: [], byId: {} };
  // Serialize read/modify/write pairs across views, including background ink.
  let tail = Promise.resolve();
  function action(id, fn, write = false) {
    coursive.action(id, (args, ctx = {}) => {
      if (write && !ctx.approved) throw Error('需要先批准本次修改');
      const run = tail.then(() => fn(args, ctx));
      tail = run.catch(() => {});
      return run;
    });
  }
  async function current(ctx) {
    const all = await cards();
    const card = all.find(c => c.id === ctx.state?.id);
    if (!card || card.generation !== ctx.state.generation) throw Error('卡片已变更，请重新开始');
    return { card, all };
  }
  async function next(all, viewId) {
    const { byId } = await ink();
    const queue = due(all, clock(), byId);
    return state(viewId, display(queue[0], queue.length, byId));
  }
  action('open', () => ({ navigation: { route: 'daily', title: '每日复习' } }));
  action('import_book', async args => {
    const rows = parseBook(await bookInput(args, root));
    const all = merge(await cards(), rows);
    await storage.set('cards', all);
    return note('已导入 ' + rows.length + ' 条，共 ' + all.length + ' 张卡');
  }, true);
  action('export_anki', async () => {
    const all = await cards();
    if (!all.length) return note('还没有卡片');
    await mkdir(root, { recursive: true, mode: 0o700 });
    const name = 'review-' + randomUUID() + '.tsv';
    await writeFile(join(root, name), exportAnki(all), { flag: 'wx', mode: 0o600 });
    return note('已导出到 ~/.coursive-flashcards/' + name);
  }, true);
  action('enroll', async args => {
    const row = fromCanvas(args);
    const all = merge(await cards(), [row]);
    await storage.set('cards', all);
    return note('已加入每日复习，共 ' + all.length + ' 张卡');
  }, true);
  action('sync_card', async (args, { viewId }) => {
    const c = (await cards()).find(c => c.id === identity(args.scope, args.card_id));
    if (!c) return note('请先加入每日复习');
    if (args.type?.includes('.')) return note('插件卡片的复习记录保存在复习队列中');
    return patch(viewId, { study: { card_id: c.card_id, edit: args.edit, srs: c.srs } });
  }, true);
  action('start', async (_, ctx) => next(await cards(), ctx.viewId));
  action('flip', async (_, ctx) => {
    if (!ctx.state?.id) return note('请先开始今日复习');
    const { card, all } = await current(ctx);
    const { byId } = await ink();
    return state(ctx.viewId, display(card, due(all, clock()).length, byId, !ctx.state.revealed, ctx.state.source));
  });
  action('rate', async ({ rating, id, generation }, ctx) => {
    if (!ctx.state?.revealed) return note('请先翻卡核对答案');
    const { card, all } = await current(ctx);
    if (id !== card.id || generation !== card.generation) throw Error('评分目标已变更');
    card.srs = review(card.srs, rating, clock());
    card.generation++;
    await storage.set('cards', all);
    return next(all, ctx.viewId);
  }, true);
  action('next_source', async (_, ctx) => {
    const { card, all } = await current(ctx);
    if (!card.sources.length) return note('没有更多来源');
    return state(ctx.viewId, display(card, due(all, clock()).length, (await ink()).byId, ctx.state.revealed,
      (ctx.state.source + 1) % card.sources.length));
  });
  action('jump', async (_, ctx) => {
    const { card } = await current(ctx);
    if (!card.card_id) return note('词表卡片没有画布来源');
    const a = card.sources[ctx.state.source];
    const target = a?.selection ? { selection: a.selection } : a?.object_id ? a : { card_id: card.card_id };
    return patch(ctx.viewId, { jump: { ...target, scope: card.scope } });
  });
  action('on_card_ink', async ({ schema, scope, traceId, cards: delta }) => {
    if (schema !== 'canvas.card.ink@1' || !scopeOK(scope) || !traceId || !Array.isArray(delta)) throw Error('笔迹摘要无效');
    const data = await ink();
    if (data.seen.includes(traceId)) return note('已记录');
    data.seen = [...data.seen.slice(-127), traceId];
    for (const c of delta) {
      if (!cardOK(c.card_id) || ![c.added, c.erased, c.last_active_ms].every(v => Number.isSafeInteger(v) && v >= 0)) continue;
      const id = identity(scope, c.card_id);
      const old = data.byId[id] ?? { added: 0, erased: 0, last: 0 };
      data.byId[id] = { added: old.added + c.added, erased: old.erased + c.erased, last: Math.max(old.last, c.last_active_ms) };
    }
    if (Object.keys(data.byId).length > 10000) {
      data.byId = Object.fromEntries(Object.entries(data.byId).sort((a, b) => b[1].last - a[1].last).slice(0, 10000));
    }
    await storage.set('practice', data);
    return note('已记录');
  });
  action('grade', async (args, { assist }) => {
    if (!assist || !args.study_request?.png) throw Error('请预览并批准本次手写区域');
    const row = fromCanvas(args);
    const all = await cards();
    const card = all.find(c => c.id === row.id);
    if (!card || normalize(card.front) !== normalize(row.front)) return note('请先将当前词卡加入复习');
    const read = (await assist()).trim();
    if (!/^[\p{L}\p{M}’'-]+$/u.test(read) || read === 'UNKNOWN' || !/^[\p{L}\p{M}’'-]+$/u.test(row.front)) {
      return note('无法确定单词，未计分');
    }
    if (normalize(read) === normalize(row.front)) return note('拼写正确');
    card.srs = review(card.srs, 1, clock());
    card.generation++;
    await storage.set('cards', all);
    return note('识别为「' + read.slice(0, 100) + '」，已记为重来，1 分钟后复习');
  }, true);
}

export function activate(coursive) { register(coursive); }
export default function extension() {}
