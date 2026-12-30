# 图片来源

- `assets/themes/jay-theme.jpg`：周杰伦于 2023 年 7 月 3 日在上海参加活动的照片，来源为 Play大明星，经 Wikimedia Commons 提供；按 [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/) 使用并为主题背景做尺寸压缩。原始文件：[Jay Chou in Shanghai 2023 (4).jpg](https://commons.wikimedia.org/wiki/File:Jay_Chou_in_Shanghai_2023_(4).jpg)。

## 图片处理运行资源

- 本地运行库来自 Google [MediaPipe Tasks Vision 0.10.32](https://www.npmjs.com/package/@mediapipe/tasks-vision/v/0.10.32)，使用 npm 包的 vision_bundle.mjs（重命名为 vision.js）和 wasm/vision_wasm_internal.js、wasm/vision_wasm_internal.wasm。[Apache-2.0 许可证](assets/vision/LICENSE)。
- [Selfie Segmenter](https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/1/selfie_segmenter.tflite) 与 [Magic Touch](https://storage.googleapis.com/mediapipe-models/interactive_segmenter/magic_touch/float32/1/magic_touch.tflite) 来自 Google MediaPipe Models，均为官方第 1 版原文件。分别用于人像分割、交互式点选，保存在 assets/vision 下。
