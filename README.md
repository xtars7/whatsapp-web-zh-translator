# WhatsApp 网页翻译助手

这款 Chrome 扩展把 WhatsApp Web 的外语来信和语音消息译成简体中文，也可以把中文回复草稿译成对方的语言。文字使用 Google 翻译，语音由浏览器内的 Whisper 转写。无需付费账号或 API 密钥。

## 安装

1. 使用 Chrome 135 或更新版本，下载 [v1.0.0 发布页](https://github.com/xtars7/whatsapp-web-zh-translator/releases/tag/v1.0.0)中的扩展 ZIP 并解压。
2. 在 Chrome 打开 `chrome://extensions`，开启「开发者模式」，点击「加载已解压的扩展程序」，选择含 `manifest.json` 的文件夹。
3. 打开或刷新 [WhatsApp Web](https://web.whatsapp.com/)，在 Chrome 工具栏点击扩展图标，勾选「在 WhatsApp Web 启用翻译」。

## 使用

- **外语来信**在原文下方自动显示简体中文译文。
- **中文回复**在 WhatsApp 输入框写好草稿，点「翻译草稿」。默认跟随当前会话最近来信的识别语种，也可手动选择语言。核对并编辑预览后，点「填入 WhatsApp」，再由你手动发送。
- **语音消息**点对应消息旁的「语音翻译」，可查看中文译文和原文转写。首次联网下载约 77 MB 的 Whisper Base 模型，此后复用缓存。单条语音最长 5 分钟、最大 9 MB。语音尚未载入时，先播放再重试。

## 数据与使用限制

语音音频在浏览器内处理。启用后，需要翻译的来信正文、回复草稿和语音转写文字会发送给 Google。可识别的电话号码、网址和邮箱会先替换为占位符，得到译文后在浏览器内恢复。

使用的是 Google 的公开翻译接口。若出现 HTTP 429，表示暂时限流，稍后可重试。这个第三方扩展仅用于 WhatsApp 网页版。

## 项目来源与测试

- 消息和回复流程参考 [ZerexaNet/whatsapp-translator](https://github.com/ZerexaNet/whatsapp-translator)（[Apache 2.0](LICENSE-ZerexaNet.txt)）。
- 本地语音转写参考 [RobertoReale/Voice-Message-Transcriber](https://github.com/RobertoReale/Voice-Message-Transcriber)（[MIT](LICENSE-RobertoReale.txt)）。
- Google 翻译接入参考 [xtars7/facebook-chinese-translator](https://github.com/xtars7/facebook-chinese-translator)（[MIT](LICENSE-xtars7.txt)）。运行时、模型许可及重建方式见 [语音组件说明](speech/THIRD-PARTY.md)。

已在 Chromium 的模拟 WhatsApp 会话中验证来信译文位置、切换会话后的回复语种、手动填稿和限流提示。Whisper 实际转写了合成 WAV 和 Ogg/Opus 语音。
