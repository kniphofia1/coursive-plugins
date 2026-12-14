# B 站看中学

在画布中选择「粘贴链接快速导入」和本来源，输入 BV 号或标准 HTTPS 视频地址。分集可用 `?p=2` 指定。仅导入你有权使用的内容。短链、直播、合集批量抓取和绕过权限限制均不支持。

## 数据与授权

- 仅申请 `source`。协议 1 的可选能力为 `url_import` 和 `subtitles`。需要支持这些能力的 Coursive 桌面端。插件不提供课表。
- `bilibili.com`、`www.bilibili.com`、`m.bilibili.com` 仅用于识别粘贴的链接。来源只向 `api.bilibili.com` 查询视频、字幕轨道和播放信息。不会提交粘贴地址里的跟踪参数。
- 公开内容可匿名访问。若确需登录，只在来源面板的密码框中输入自己的 SESSDATA 值。它经 `vault.put` 交给 daemon 的本地加密存储，仅向 API 域发送。登录状态表示已配置凭据，实际访问权限由平台决定。退出登录会删除该值。不要把凭据粘进链接、反馈或日志。
- 字幕文件仅从 `subtitle.bilibili.com` 或 `*.hdslb.com` 读取。拒绝重定向。轨道路径摘要只用于缓存校验，地址中的临时参数不会进入字幕卡。daemon 每次重查轨道，相同路径原地更新最多可能滞后十分钟。
- 默认优先现成字幕，英文优先。没有字幕时提供可用的 DASH 纯音频地址。daemon 的转写需要本地模型或用户明确允许云端转写。来源不读取媒体正文。播放和显式缓存由 daemon 访问 `*.bilivideo.com` 或 `*.bilivideo.cn`。仅提供单段完整视频作为缓存候选，纯视频轨与分段内容不作为完整视频。
- 仅保存 BV 号与分集 cid 组成的媒体标识，复读时重新解析。访问受限时停止，按 `rate_limited` 返回等待时间。请遵守平台限制。字幕、音频和视频可用性取决于平台，接口变动可能需要更新插件。

字段参考社区整理的[字幕信息](https://github.com/bilibili-plugins/bilibili-api-collect/blob/master/docs/video/player.md)与[播放地址](https://github.com/ylw1997/bilibili-API/blob/master/video/videostream_url.md)。测试使用合成数据。

## 本地验证

在插件仓库根目录使用 Go 运行独立测试。配齐 Coursive、词典和闪卡三个目录后，可用 Node 24、Go 和 Flutter 运行跨仓联测。请先在 Coursive 的 app 目录完成 Flutter 依赖安装。两个插件目录也可以指向各自解包后的 package 目录。

```sh
go test -count=1 -race ./plugins/coursive-bilibili
node plugins/coursive-bilibili/integration/run.mjs "$COURSIVE" "$DICTIONARY" "$FLASHCARDS"
```

联测只在临时构建中替换 HTTP 传输。真实 daemon 安装并启动独立的 provider 进程，调用链接导入路由。Flutter 读取英文字幕、划词，词典返回写入提案。画布合并 PDF 第 14 页和视频 04:18 两处来源，重开后验证幂等，再从闪卡翻面跳回两处。测试使用内存插件存储与模拟审批，不启动真实播放器或访问 B 站。发布包不包含测试代码，也不依赖另外两个插件。
