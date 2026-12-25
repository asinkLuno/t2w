# t2w

离线翻译桌面应用：文本翻译与拍照识图翻译，翻译由本机运行的 [Hy-MT2-1.8B](https://modelscope.cn/models/Tencent-Hunyuan/Hy-MT2-1.8B-GGUF) 完成，不上传任何内容。

首次启动时应用会从 ModelScope 下载模型（约 1.1 GB），之后可完全离线使用。

## 开发

```sh
bun install
bun run tauri dev
```

## 功能

- 文本翻译：输入文字，选择目标语言，翻译结果可一键复制。内置常用目标语言，也可输入任意语言名称——翻译本质是 prompt 填空，什么语言都能翻。
- 拍照翻译：拍照或选择图片，识别图中文字并翻译（界面已就绪，识别后端开发中）。
