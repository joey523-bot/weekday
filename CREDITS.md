# 图片来源

- `assets/themes/jay-theme.jpg`：周杰伦于 2023 年 7 月 3 日在上海参加活动的照片，来源为 Play大明星，经 Wikimedia Commons 提供；按 [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/) 使用并为主题背景做尺寸压缩。原始文件：[Jay Chou in Shanghai 2023 (4).jpg](https://commons.wikimedia.org/wiki/File:Jay_Chou_in_Shanghai_2023_(4).jpg)。

## 人像抠图

- [MODNet](https://github.com/ZHKKKe/MODNet) 的 [Xenova ONNX FP16 权重](https://huggingface.co/Xenova/modnet/blob/fa2fa546052fba4c08921230a26cc69a333fca12/onnx/model_fp16.onnx) 以原始内容保存在 `assets/portrait/v1/modnet-fp16.onnx`，使用 [Apache 2.0 许可](assets/portrait/v1/MODNet-LICENSE.txt)。权重 SHA-256 为 `25f165da9bfd30830a575f1f0490f1acd995975cb349bc02f3d79332e1fe5cf6`。
- [ONNX Runtime Web 1.22.0](https://github.com/microsoft/onnxruntime/tree/v1.22.0/js/web) 的 WASM 运行文件来自同版本 npm 包的 `dist` 目录。[MIT 许可](assets/portrait/v1/ORT-LICENSE.txt)和[第三方声明](assets/portrait/v1/ThirdPartyNotices.txt)随附。
