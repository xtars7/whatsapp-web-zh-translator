# WhatsApp 网页翻译助手

这款 Chrome 扩展在 WhatsApp Web 提供逐条翻译、划词翻译、中文回复和语音翻译。点消息旁的「译」，可在原文旁比较有道和 Google 的译文。无需付费账号或 API 密钥。

## 安装和更新

1. 使用 Chrome 135 或更新版本，从[最新发布页](https://github.com/xtars7/whatsapp-web-zh-translator/releases/latest)下载扩展 ZIP 并解压。
2. 在 Chrome 打开 `chrome://extensions`，开启「开发者模式」，点击「加载已解压的扩展程序」，选择含 `manifest.json` 的文件夹。
3. 打开或刷新 [WhatsApp Web](https://web.whatsapp.com/)，点击浏览器工具栏的扩展图标，勾选「在 WhatsApp Web 启用翻译」。

更新旧版时，把解压后的文件放入原扩展文件夹，在扩展管理页点击「重新加载」，再刷新 WhatsApp Web。安装包内含中文使用说明。

## 使用

- **整条翻译**可点击收发文字消息旁的「译」。有道排在前面，Google 排在后面，两份结果可分别复制。
- **划词翻译**可在聊天里框选一句或多行，再点「译成中文」。葡萄牙语等来信会尝试两家服务。某一家暂时不可用或该方向没有结果时，仍可查看另一家的译文。
- **自动翻译来信**默认关闭。可在扩展面板开启「自动翻译可见来信」。中文译文显示在原文下方，优先翻译当前屏幕上最新的来信。
- **中文回复**在原输入框写草稿，点「翻译草稿」。默认跟随最近已识别的来信语种，也可手动选择。中文回译葡萄牙语、英语、法语等受支持方向时，可比较两份译文并选择，再点「填入 WhatsApp」。
- **语音消息**可点击播放键旁的「译」，在原语音下方查看中文译文和转写。首次联网下载约 77 MB 的 Whisper 模型。单条上限为 5 分钟或 9 MB。
- **本地翻译**在支持该功能的 Chrome 上，可通过聊天工具栏准备语言包，供当前会话的自动来信、草稿和语音转写文字使用。消息旁的文字按钮和划词继续使用在线服务。

## 数据与限流

默认使用手动翻译，点击按钮才提交本次待译文字。双译文模式会把该文字分别提交给有道和 Google。扩展会先用占位符替换可识别的电话、网址和邮箱，再在浏览器内恢复。语音音频在浏览器内转写，在线服务只接收待译的转写文字。

有道使用简版网页表单，当前版本的单次上限为 700 个字符。有道和 Google 都可能因网络、限流或服务调整而暂时不可用。可手动重试，或将所选文字带入 Google 翻译官网。

## 项目来源与测试

- 消息和回复流程参考 [ZerexaNet/whatsapp-translator](https://github.com/ZerexaNet/whatsapp-translator)（[Apache 2.0](LICENSE-ZerexaNet.txt)）。
- 本地语音转写参考 [RobertoReale/Voice-Message-Transcriber](https://github.com/RobertoReale/Voice-Message-Transcriber)（[MIT](LICENSE-RobertoReale.txt)）。
- Google 翻译接入参考 [xtars7/facebook-chinese-translator](https://github.com/xtars7/facebook-chinese-translator)（[MIT](LICENSE-xtars7.txt)）。运行时、模型许可及重建方式见[语音组件说明](speech/THIRD-PARTY.md)。

葡萄牙语与简体中文双向翻译已用测试句实测。模拟 WhatsApp 会话覆盖了双译文显示、回复选择、单方限流以及语音播放器读取。
