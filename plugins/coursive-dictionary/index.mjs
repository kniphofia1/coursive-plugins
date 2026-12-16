import { dictionary, key } from './lexicon.mjs';

const note = text => ({ notification: { text: [...text].slice(0, 500).join('') } });
const patch = (viewId, data) => ({ viewPatch: { viewId, patch: data } });
const related = (label, values) => values?.length ? label + values.slice(0, 12).join(' · ') : '';

export function wordCard(e) {
  const ipa = e.phonetic ? '/' + e.phonetic + '/' : '';
  const meaning = e.meaning || '本地词典暂无释义';
  const family = [
    related('同根词  ', e.roots), related('近义词  ', e.synonyms), related('反义词  ', e.antonyms),
  ].filter(Boolean).join('\n');
  const tags = [e.frequency && '词频排名 ' + e.frequency, ...(e.tags ?? [])].filter(Boolean).join(' · ');
  return {
    title: e.word,
    text: [ipa, meaning, family, tags].filter(Boolean).join('\n'),
    data: { renderer: 'word', ipa, meaning, family, tags, mnemonic: '' },
  };
}

export function register(coursive, dict) {
  const pending = new Map();
  coursive.action('lookup', async ({ selection }) => {
    const card = wordCard(await dict.lookup(selection.quote));
    return note(card.title + '  ' + card.text);
  });
  coursive.action('speak', async ({ selection, word }, { viewId }) => {
    const text = key(selection?.quote ?? word);
    if (!text || text.length > 160) return note('请选择一个词或短语');
    return patch(viewId, { speech: { text, language: 'en-US' } });
  });
  coursive.action('collect', async ({ selection }, { approved, viewId }) => {
    if (!approved) throw Error('请先批准收藏');
    const content = wordCard(await dict.lookup(selection.quote));
    return patch(viewId, { merge: { key: content.title, content, selection } });
  });
  coursive.action('mnemonic', async ({ object, revision }, { viewId, approved, assist }) => {
    if (!approved || object?.createdBy?.pluginId !== 'coursive-dictionary' ||
        object.content?.data?.renderer !== 'word' || !Number.isSafeInteger(revision)) throw Error('无效词卡');
    const { content } = object;
    if (content.data.mnemonic) return note(content.data.mnemonic);
    const id = 'hint:' + key(content.title);
    async function once() {
      const previous = await coursive.storage.get(id);
      if (previous) return previous;
      if (!assist) throw Error('请先批准本次学习请求');
      const result = [...(await assist()).trim()].slice(0, 300).join('');
      if (!result) throw Error('没有生成助记');
      await coursive.storage.set(id, result);
      return result;
    }
    if (!pending.has(id)) pending.set(id, once().finally(() => pending.delete(id)));
    const mnemonic = await pending.get(id);
    const next = { ...object, revision: object.revision + 1,
      content: { ...content, text: content.text + '\n' + mnemonic, data: { ...content.data, mnemonic } } };
    return patch(viewId, { canvas: { revision, label: '保存词根助记', objects: [next] } });
  });
}

export function activate(coursive) {
  const dict = dictionary();
  coursive.effect(() => dict.close());
  register(coursive, dict);
}

export default function extension() {}
