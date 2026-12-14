import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const defaultIndex = join(homedir(), '.coursive-dictionary', 'lexicon.sqlite');
export function key(text) {
  return String(text ?? '').normalize('NFKC').trim().toLowerCase()
    .replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, '').replace(/\s+/g, ' ');
}

const demo = new Map(JSON.parse(readFileSync(new URL('./demo.json', import.meta.url))).map(e => [e.word, e]));
export function dictionary(path = defaultIndex) {
  let db, get, last;
  return {
    async lookup(input) {
      const word = key(input);
      if (!word || word.length > 160) throw Error('请选择一个词或短语');
      if (!existsSync(path)) return demo.get(word) ?? { word };
      const stat = statSync(path);
      const version = [stat.ino, stat.size, stat.mtimeMs].join(':');
      if (!db || last !== version) {
        const { DatabaseSync } = await import('node:sqlite');
        db?.close();
        db = new DatabaseSync(path, { readOnly: true });
        get = db.prepare('SELECT entry FROM terms WHERE word=?');
        last = version;
      }
      const record = get.get(word);
      return record ? JSON.parse(record.entry) : demo.get(word) ?? { word };
    },
    close() { db?.close(); db = undefined; },
  };
}
