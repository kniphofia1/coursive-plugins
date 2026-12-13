# 离线词典

选中英文单词后点「查词」「发音」或「收进单词卡」。同一画布内同一规范化词形共用一张卡。卡片下的语境由宿主绘制，点按可跳回 PDF、文本或字幕片段。未命中也可先收藏。按键发音需要可用的本地英语语音。

插件通过 `library.read` 读取当前选区和自己的词卡，通过 `library.write` 提议可撤销的卡片变更。词典查询不联网。只有点击助记按钮、预览并批准后，宿主才会把词头和提示交给已配置的模型。结果同时缓存在卡片和插件本地存储中。正常重复使用不再推理，清空所有缓存后需重新生成。

## 导入自己的词表

随包只有五条自编样例。完整数据由用户自行取得、检查许可证和校验值，在桌面端插件目录以 Node 24 运行导入器。可从 [ECDICT 项目](https://github.com/skywind3000/ECDICT) 获取 CSV 或数据库，也可以从 [Kaikki](https://kaikki.org/dictionary/) 选择语言数据。先核对可信发布方的 SHA-256。自制文件可用 `shasum -a 256 file` 记录校验值。不要将他人的词表提交到本仓库。

```sh
node import.mjs ecdict-csv /path/ecdict.csv --sha256 "$HASH"
node import.mjs ecdict-sqlite /path/stardict.db --sha256 "$HASH"
node import.mjs wordnet /path/synsets.json --sha256 "$HASH"
node import.mjs kaikki /path/english.jsonl --sha256 "$HASH"
node import.mjs json /path/words.json --sha256 "$HASH"
node import.mjs stardict data.ifo data.idx data.dict.dz --sha256 "$IFO" "$IDX" "$DICT"
```

- ECDICT 使用带表头的 CSV 或含 stardict、ecdict、words 表之一的 SQLite。保留音标、释义、词频名次和考纲标签。
- WordNet JSON 接收带 word、synonyms、antonyms 的记录，或 synsets 数组中的 lemmas、words、members 及 gloss。使用转换好的 JSON，不读取原始 Prolog 或 data.* 文件。
- Kaikki 支持每行一条记录的 .jsonl 及 JSON 数组，读取 derived、related、forms、senses 和 sounds。派生词根表也可用词头到词列表的 JSON 映射。
- 普通 JSON 支持词头到释义的映射或 [示例格式](demo.json)。StarDict 支持 UTF-8 文本、音标、32/64 位索引、.idx.gz 及 .dict.dz。跳过嵌入的二进制字段。大 JSON 和 StarDict 需要足够内存，CSV、SQLite 和 JSONL 逐行读取。

导入器在用户目录的 `.coursive-dictionary/lexicon.sqlite` 建立索引。同一词的关系合并，后导入的非空释义优先。每批导入为一个事务。可在关闭应用后备份或移除这个文件，恢复内置样例。插件包不含任何第三方词典数据。
