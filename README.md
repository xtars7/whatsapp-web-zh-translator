# WhatsApp 网页翻译助手

这款 Chrome 扩展在 WhatsApp Web 的外语来信下方显示简体中文，支持跟随来信语种翻译中文回复，也能翻译语音消息。默认使用 Google 翻译，语音由浏览器内的 Whisper 转写。无需付费账号或 API 密钥。

## 安装和更新

1. 使用 Chrome 135 或更新版本，从 [最新发布页](https://github.com/xtars7/whatsapp-web-zh-translator/releases/latest)下载扩展 ZIP 并解压。
2. 在 Chrome 打开 `chrome://extensions`，开启「开发者模式」，点击「加载已解压的扩展程序」，选择含 `manifest.json` 的文件夹。
3. 打开或刷新 [WhatsApp Web](https://web.whatsapp.com/)，点击浏览器工具栏的扩展图标，勾选「在 WhatsApp Web 启用翻译」。

更新旧版时，把解压后的文件放入原扩展文件夹，在 `chrome://extensions` 点击「重新加载」，再刷新 WhatsApp Web。安装包内含中文使用说明。

## 使用

- **外语来信**在原文下方自动显示简体中文。扩展优先翻译屏幕上最新的可见来信，复用相同原文的译文。
- **中文回复**在 WhatsApp 输入框写草稿，再点「翻译草稿」。默认跟随最近已识别的来信语种，也可手动选择。核对预览后点「填入 WhatsApp」，由你确认发送。
- **语音消息**点该条消息旁的「语音翻译」查看译文和原文转写。首次联网下载约 77 MB 的 Whisper 模型。语音尚未载入时，可先播放再重试。单条上限为 5 分钟或 9 MB。
- **本地翻译**在支持该功能的 Chrome 上，可在聊天工具栏点击「本地翻译」。首次准备语言包需要联网。如果扩展尚未识别语种，先从下拉框选择对应语言。成功后，当前会话的来信、草稿和语音转写文字在浏览器内翻译。点击「切回 Google」可恢复默认模式。

## 数据与使用限制

Google 模式会把待翻译的消息正文、草稿和语音转写文字提交给 Google。可识别的电话、网址和邮箱会先替换成占位符，再在浏览器内恢复。语音音频在浏览器内处理。

Google 的公开接口可能返回 HTTP 429。扩展会显示等待状态，并在限流结束后重试可见来信。也可切换到已准备的 Chrome 本地语言包。

## 项目来源与测试

- 消息和回复流程参考 [ZerexaNet/whatsapp-translator](https://github.com/ZerexaNet/whatsapp-translator)（[Apache 2.0](LICENSE-ZerexaNet.txt)）。
- 本地语音转写参考 [RobertoReale/Voice-Message-Transcriber](https://github.com/RobertoReale/Voice-Message-Transcriber)（[MIT](LICENSE-RobertoReale.txt)）。
- Google 翻译接入参考 [xtars7/facebook-chinese-translator](https://github.com/xtars7/facebook-chinese-translator)（[MIT](LICENSE-xtars7.txt)）。运行时、模型许可及重建方式见[语音组件说明](speech/THIRD-PARTY.md)。

已在模拟 WhatsApp 会话中验证译文位置、回复语种跟随、429 自动重试和 Chrome 本地英中双向翻译，并用合成语音验证 Whisper 转写及译文显示。
