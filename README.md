# t2w

离线翻译桌面应用：文本翻译与拍照识图翻译，全部由本机模型完成，不上传任何内容——翻译用 [Hy-MT2-1.8B](https://modelscope.cn/models/Tencent-Hunyuan/Hy-MT2-1.8B-GGUF)，图片文字识别用 PaddleOCR（[RapidOCR](https://github.com/RapidAI/RapidOCR) 的 PP-OCRv6 ONNX 模型）。

在设置页下载模型后即可完全离线使用：翻译模型两个量化档位可选——标准版 Q4_K_M（约 1.1 GB，质量更高）与轻量版 2Bit（约 573 MB，更小更快）；识图模型 PaddleOCR 约 32 MB。各模型可分别下载、使用或清除。
## 开发

```sh
bun install
bun run tauri dev
```

## 功能

- 文本翻译：输入文字，选择目标语言，翻译结果可一键复制。内置常用目标语言，也可输入任意语言名称——翻译本质是 prompt 填空，什么语言都能翻。
- 拍照翻译：拍照或选择图片，PaddleOCR 先识别图中文字，再用 Hy-MT 翻译，译文逐字流式显示。
