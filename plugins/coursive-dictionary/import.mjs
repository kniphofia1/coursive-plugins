import { createHash } from 'node:crypto';
import { createReadStream, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { defaultIndex, key } from './lexicon.mjs';

async function verify(path, expected) {
  if (!/^[a-f0-9]{64}$/i.test(expected ?? '')) throw Error('expected a SHA-256 digest');
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  if (hash.digest('hex') !== expected.toLowerCase()) throw Error('SHA-256 mismatch');
}

// RFC 4180 quoted cells, doubled quotes and embedded newlines. State survives
// UTF-8 stream boundaries so importing a large CSV does not load it into RAM.
export async function* csv(stream) {
  let quoted = false, closing = false, field = '', row = [];
  for await (const chunk of stream) for (const c of chunk) {
    if (closing) {
      closing = false;
      if (c === '"') { field += c; continue; }
      quoted = false;
      if (![',', '\n', '\r'].includes(c)) throw Error('invalid CSV quote');
    }
    if (quoted) {
      if (c === '"') closing = true;
      else field += c;
    } else if (c === '"' && !field) quoted = true;
    else if (c === ',' || c === '\n') {
      row.push(field);
      field = '';
      if (c === '\n') { yield row; row = []; }
    } else if (c !== '\r' && c !== '\uFEFF') field += c;
    if (field.length > 4_000_000 || row.length > 512) throw Error('oversized CSV row');
  }
  if (quoted && !closing) throw Error('unterminated CSV');
  if (field || row.length) yield [...row, field];
}

function list(v) {
  return (Array.isArray(v) ? v : v ? [v] : []).map(x => typeof x === 'string' ? x : x?.word ?? x?.lemma ?? x?.name)
    .filter(x => typeof x === 'string' && x.trim()).map(x => x.trim().slice(0, 160));
}

function normalize(e) {
  const word = key(e.word ?? e.lemma ?? e.term);
  if (!word || word.length > 160) return;
  const senses = e.senses ?? [];
  const meaning = [e.meaning, e.translation, e.definition, e.gloss, ...senses.flatMap(s => s.glosses ?? [])]
    .filter(x => typeof x === 'string' && x).map(x => x.replaceAll('\\n', '\n').trim());
  const freq = [e.frequency, e.frq, e.bnc].map(Number).find(n => Number.isFinite(n) && n > 0);
  const related = name => [...list(e[name]), ...senses.flatMap(s => list(s[name]))];
  return {
    word, phonetic: String(e.phonetic ?? e.sounds?.find(s => s.ipa)?.ipa ?? '').slice(0, 200),
    meaning: [...new Set(meaning)].join('\n').slice(0, 4096),
    frequency: freq, tags: [...list(e.tags), ...String(e.tag ?? '').split(/\s+/).filter(Boolean)],
    synonyms: related('synonyms'), antonyms: related('antonyms'),
    roots: [...list(e.root), ...list(e.roots), ...related('derived'), ...related('related'),
      ...list(e.derivatives), ...list(e.cognates), ...list(e.forms)],
  };
}

function* jsonEntries(data, format) {
  const entries = Array.isArray(data) ? data : data.synsets ?? data.entries ?? data;
  const rows = Array.isArray(entries) ? entries : Object.entries(entries).map(([word, v]) =>
    typeof v === 'string' ? { word, meaning: v } : Array.isArray(v) ? { word, roots: v } : { word, ...v });
  for (const row of rows) {
    if (format === 'wordnet' && (row.lemmas || row.words || row.members)) {
      const members = list(row.lemmas ?? row.words ?? row.members).map(x => x.replaceAll('_', ' '));
      for (const word of members) yield { ...row, word, synonyms: [...members, ...list(row.synonyms)] };
    } else yield row;
  }
}

// StarDict 2.4.2 / 3.0 index offsets are big-endian. Binary fields have a
// length prefix, text fields are NUL terminated except the last fixed field.
function* starDict([ifo, idx, dict]) {
  const meta = Object.fromEntries(readFileSync(ifo, 'utf8').split(/\r?\n/).filter(l => l.includes('=')).map(l => l.split('=')));
  const read = path => /\.(gz|dz)$/.test(path) ? gunzipSync(readFileSync(path)) : readFileSync(path);
  const index = read(idx), bytes = read(dict);
  if (+meta.idxfilesize !== index.length) throw Error('invalid StarDict index length');
  let count = 0;
  for (let pos = 0; pos < index.length;) {
    const nul = index.indexOf(0, pos);
    if (nul < pos) throw Error('bad StarDict headword');
    const word = index.toString('utf8', pos, nul);
    pos = nul + 1;
    const wide = meta.idxoffsetbits === '64';
    const start = wide ? Number(index.readBigUInt64BE(pos)) : index.readUInt32BE(pos);
    pos += wide ? 8 : 4;
    const end = start + index.readUInt32BE(pos);
    pos += 4;
    if (!Number.isSafeInteger(end) || end > bytes.length) throw Error('bad StarDict offset');
    const seq = meta.sametypesequence ?? '';
    const parts = [];
    let phonetic;
    for (let i = 0, at = start; at < end; i++) {
      const type = seq ? seq[i] : String.fromCharCode(bytes[at++]);
      const binary = /^[A-Z]$/.test(type);
      let stop = end;
      if (!seq || i !== seq.length - 1) {
        if (binary) { const size = bytes.readUInt32BE(at); at += 4; stop = at + size; }
        else stop = bytes.indexOf(0, at);
      }
      if (stop < at || stop > end) throw Error('bad StarDict field');
      if (!binary) {
        const text = bytes.toString('utf8', at, stop).replace(/<[^>]*>/g, '').trim();
        if (type === 't') phonetic = text;
        else parts.push(text);
      }
      at = stop + (binary ? 0 : 1);
    }
    count++;
    yield { word, phonetic, meaning: parts.join('\n') };
  }
  if (+meta.wordcount !== count) throw Error('StarDict word count mismatch');
}

async function* records(format, files) {
  const [path] = files;
  if (format === 'ecdict-csv') {
    let header;
    for await (const row of csv(createReadStream(path, 'utf8'))) {
      if (!header) {
        if (!row.includes('word')) throw Error('missing ECDICT word column');
        header = row; continue;
      }
      yield Object.fromEntries(header.map((k, i) => [k, row[i]]));
    }
  } else if (format === 'ecdict-sqlite') {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      db.exec('PRAGMA trusted_schema=OFF');
      const table = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('stardict','ecdict','words') LIMIT 1").get();
      if (!table) throw Error('missing ECDICT table');
      yield* db.prepare('SELECT * FROM ' + table.name).iterate();
    } finally { db.close(); }
  } else if (format === 'stardict') yield* starDict(files);
  else if (format === 'kaikki' && path.endsWith('.jsonl')) {
    for await (const line of createInterface({ input: createReadStream(path), crlfDelay: Infinity })) {
      if (line.trim()) yield JSON.parse(line);
    }
  } else if (['wordnet', 'kaikki', 'json'].includes(format)) yield* jsonEntries(JSON.parse(readFileSync(path, 'utf8')), format);
  else throw Error('unknown dictionary format');
}

export async function importDictionary(format, files, hashes, destination = defaultIndex) {
  if (files.length !== (format === 'stardict' ? 3 : 1) || hashes.length !== files.length) throw Error('one digest per input file is required');
  for (const [i, file] of files.entries()) {
    if (resolve(file) === resolve(destination)) throw Error('input and index must differ');
    await verify(file, hashes[i]);
  }
  mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(destination);
  let count = 0;
  try {
    db.exec('PRAGMA trusted_schema=OFF; CREATE TABLE IF NOT EXISTS terms(word TEXT PRIMARY KEY,entry TEXT NOT NULL) WITHOUT ROWID; BEGIN IMMEDIATE');
    const previous = db.prepare('SELECT entry FROM terms WHERE word=?');
    const put = db.prepare('INSERT OR REPLACE INTO terms VALUES (?, ?)');
    for await (const row of records(format, files)) {
      const next = normalize(row);
      if (!next) continue;
      const old = JSON.parse(previous.get(next.word)?.entry ?? '{}');
      for (const [name, value] of Object.entries(next)) {
        if (Array.isArray(value)) {
          const all = [...(old[name] ?? []), ...value];
          old[name] = [...new Set(all)].filter(x => key(x) !== next.word).slice(0, 48);
        } else if (value) old[name] = value;
      }
      put.run(next.word, JSON.stringify(old));
      count++;
    }
    if (!count) throw Error('empty dictionary');
    db.exec('COMMIT');
  } finally { db.close(); }
  return count;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [format, ...args] = process.argv.slice(2);
  const at = args.indexOf('--sha256');
  if (at < 1) throw Error('usage: node import.mjs FORMAT FILE... --sha256 HEX...');
  const total = await importDictionary(format, args.slice(0, at), args.slice(at + 1));
  console.log('Indexed', total, 'records.');
}
