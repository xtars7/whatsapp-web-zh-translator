# WhatsApp 网页翻译助手

这款 Chrome 扩展在 WhatsApp Web 中使用 Google 翻译。点文字消息旁的「译」，可在原文旁查看整条简体中文译文。也支持划词翻译、中文回复和语音消息，无需付费账号或 API 密钥。

## 安装和更新

1. 使用 Chrome 135 或更新版本，从[最新发布页](https://github.com/xtars7/whatsapp-web-zh-translator/releases/latest)下载扩展 ZIP 并解压。
2. 在 Chrome 打开 `chrome://extensions`，开启「开发者模式」，点击「加载已解压的扩展程序」，选择含 `manifest.json` 的文件夹。
3. 打开或刷新 [WhatsApp Web](https://web.whatsapp.com/)，点击浏览器工具栏的扩展图标，勾选「在 WhatsApp Web 启用翻译」。

更新旧版时，把解压后的文件放入原扩展文件夹，在扩展管理页点击「重新加载」，再刷新 WhatsApp Web。安装包内含中文使用说明。

## 使用

- **整条翻译**可点击收发文字消息旁的「译」。Google 自动识别语种，简体中文译文显示在消息旁，可直接复制。
- **划词翻译**可在聊天里框选一句或多行，再点「译成中文」。
- **自动翻译来信**默认关闭。可在扩展面板开启「自动翻译可见来信」。中文译文显示在原文下方，优先翻译当前屏幕上最新的来信。
- **中文回复**在原输入框写好草稿，点「翻译草稿」。默认跟随最近已识别的来信语种，也可手动选择。核对预览后点「填入 WhatsApp」，由你确认发送。
- **语音消息**可点击播放键旁的「译」，在原语音下方查看中文译文和转写。首次联网下载约 77 MB 的 Whisper 模型。遇到 Google 限流，可先查看转写原文，再点「译」重试中文翻译。单条上限为 5 分钟或 9 MB。
- **本地翻译**在支持该功能的 Chrome 上，可通过聊天工具栏准备语言包，供当前会话的自动来信、草稿和语音转写文字使用。消息旁按钮及划词翻译继续使用 Google。

## 数据与限流

默认使用手动翻译。点击「译」或「译成中文」后，扩展才提交这次选择的文字。通过扩展向 Google 请求译文时，可识别的电话、网址和邮箱会先替换成占位符，再在浏览器内恢复。语音音频在浏览器内处理。

Google 的公开接口可能返回 HTTP 429。译文浮窗可以手动重试，也可以将本次待译文字带入 Google 翻译官网继续。

## 项目来源与测试

- 消息和回复流程参考 [ZerexaNet/whatsapp-translator](https://github.com/ZerexaNet/whatsapp-translator)（[Apache 2.0](LICENSE-ZerexaNet.txt)）。
- 本地语音转写参考 [RobertoReale/Voice-Message-Transcriber](https://github.com/RobertoReale/Voice-Message-Transcriber)（[MIT](LICENSE-RobertoReale.txt)）。
- Google 翻译接入参考 [xtars7/facebook-chinese-translator](https://github.com/xtars7/facebook-chinese-translator)（[MIT](LICENSE-xtars7.txt)）。运行时、模型许可及重建方式见[语音组件说明](speech/THIRD-PARTY.md)。

已在模拟 WhatsApp 会话中验证逐条翻译、划词翻译、回复语种跟随、语音转写和 Google 限流后的手动操作。
