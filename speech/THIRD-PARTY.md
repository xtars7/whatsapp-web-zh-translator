# 本地语音识别的第三方组件

- `whisper.js` 中的 Whisper 语言检测改编自 Roberto Reale 的 [Voice Message Transcriber](https://github.com/RobertoReale/Voice-Message-Transcriber)，原项目采用 MIT 许可，完整文本在 `LICENSE-voice-message-transcriber.txt`。
- `runtime/asr.js` 使用 [Transformers.js 3.8.1](https://github.com/huggingface/transformers.js)（Apache 2.0）、[Hugging Face Jinja](https://github.com/huggingface/jinja)（MIT）和 [ONNX Runtime Web](https://github.com/microsoft/onnxruntime)（MIT）。许可证和 ONNX 第三方声明位于 `runtime/`。
- `runtime/opus.js` 是独立动态加载的 [Ogg Opus Decoder 1.7.5](https://github.com/eshaz/wasm-audio-decoders/tree/ogg-opus-decoder/1.7.5) 模块。上游解码器代码采用 MIT。模块还包含 [codec-parser 2.5.0](https://github.com/eshaz/codec-parser)（LGPL 3.0）、Xiph Opus 与 libopusfile（BSD 3-Clause）及 zlib。相关许可文本和未修改的 codec-parser 对应源码包在 `runtime/` 中。
- 首次识别使用 HTTPS 从 Hugging Face 获取 [Whisper Base 的 ONNX 模型](https://huggingface.co/onnx-community/whisper-base)（Apache 2.0），按固定版本下载并缓存在浏览器中。语音识别在本机进行。

## 替换或重建本地模块

`runtime/opus.js` 可独立替换。扩展运行时按路径加载实现 `OggOpusDecoder` 导出的模块。此处所附 `runtime/sources/codec-parser-2.5.0.tgz` 为来自 [npm](https://registry.npmjs.org/codec-parser/-/codec-parser-2.5.0.tgz) 的原版源码包。

在 `speech` 文件夹运行 `pnpm install --frozen-lockfile --ignore-scripts` 和 `pnpm run build` 即可重建本地模块。要测试修改后的 codec-parser，可在副本中将它作为 `pnpm` 的本地包替换项后重新构建。结果写入 `runtime/`。原有第三方许可适用于组件及其修改版本。
