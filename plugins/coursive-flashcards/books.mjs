import { createHash } from 'node:crypto';
import { fresh } from './fsrs.mjs';

const cell = value => String(value ?? '').trim();
export const normalize = value => cell(value).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');

function rows(text, separator) {
  const out = [];
  let row = [], quoted = false, field = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') { field += c; i++; }
      else quoted = false;
    } else if (c === '"' && !field) quoted = true;
    else if (c === separator || c === '\n') {
      row.push(field);
      field = '';
      if (c === '\n') { out.push(row); row = []; }
    } else if (c !== '\r') field += c;
  }
  if (quoted) throw Error('词表引号不完整');
  if (field || row.length) out.push([...row, field]);
  return out.filter(r => r.some(cell) && !r[0].startsWith('#'));
}

export function parseBook(input) {
  const text = cell(input);
  if (!text || Buffer.byteLength(text) > 8 * 1024 * 1024) throw Error('请提供不超过 8 MiB 的词表');
  let records;
  if (/^[\[{]/.test(text)) {
    const obj = JSON.parse(text);
    records = Array.isArray(obj) ? obj : Array.isArray(obj.cards) ? obj.cards : Object.entries(obj);
  } else {
    records = rows(text, text.includes('\t') ? '\t' : ',');
    const headers = records[0]?.map(normalize) ?? [];
    const front = headers.findIndex(k => ['word', 'front', 'term', '单词', '正面'].includes(k));
    const back = headers.findIndex(k => ['back', 'translation', 'meaning', 'definition', '释义', '背面'].includes(k));
    if (front >= 0 && back >= 0) records = records.slice(1).map(r => [r[front], r[back]]);
  }
  if (!records.length || records.length > 30000) throw Error('词表为空或超过三万条');
  return records.map((r, index) => {
    const front = cell(r.front ?? r.word ?? r.term ?? r[0]);
    const back = cell(r.back ?? r.translation ?? r.meaning ?? r.definition ?? r[1]);
    if (!front || !back || front.length > 240 || back.length > 4096) throw Error('请检查词条 ' + (index + 1));
    const id = 'book:' + createHash('sha256').update(normalize(front)).digest('hex');
    return { id, front, back, sources: [], srs: fresh() };
  });
}

export function exportAnki(cards) {
  const escape = s => '"' + s.replaceAll('"', '""') + '"';
  return '#separator:tab\n#html:false\n' + cards.map(c => [escape(c.front), escape(c.back)].join('\t')).join('\n') + '\n';
}
