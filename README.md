# ContentToMd

简体中文 | [English](README.en.md)

**收藏不再散落，让值得留下的内容进入自己的知识库。**

把本地视频、音频、截图和文档整理成 Markdown 笔记。对照原文核对后，保存到 Obsidian 或本地文件夹，之后也能在软件里浏览、搜索和编辑。

[下载 Windows / Mac 正式版](https://github.com/chenyufengedu-dev/ContentToMd/releases/latest) · [更新说明](https://github.com/chenyufengedu-dev/ContentToMd/releases)

![Windows](https://img.shields.io/badge/Windows-10%2F11%20x64-0078D4)
![macOS](https://img.shields.io/badge/macOS-14.4%2B%20Apple%20芯片-1f2937)
[![Version](https://img.shields.io/github/v/release/chenyufengedu-dev/ContentToMd?color=5b5bd6)](https://github.com/chenyufengedu-dev/ContentToMd/releases/latest)
[![License](https://img.shields.io/badge/license-MIT-1f2937)](LICENSE)

![ContentToMd 使用演示](assets/screenshots/demo.gif)

## 可以用它做什么

- 选取一段视频或录音整理成笔记。转写稿带有时间戳时，点击文字就能回听原声。还可以把相关视频画面插入正文。
- 提取截图中指定范围的文字，逐张对照原图，确认后保存。
- 把可提取文字的 PDF 或 Word 文档整理成笔记，保存到 Obsidian 或本地文件夹。
- 按时间、素材类型、领域或标签筛选笔记。搜原文、转写稿或收藏时的想法，点击匹配的句子回到原处。

## 为什么做它

喜欢保存内容的人，往往不缺收藏，缺的是把收藏变成知识库的那一步。

平台收藏夹、手机相册、本地文件夹各存一份，没有统一入口；手动搬到一起，还要自己提炼、命名、分类。整理成本越高，存下来的内容就越容易被遗忘。

ContentToMd 想缩短这段距离：**把散落的内容放进来，让 AI 帮忙整理，核对后存进同一个知识库。** 笔记是普通 Markdown 文件，可以直接接入 Obsidian，继续链接、搜索和积累，让外界的信息逐渐沉淀为自己的知识。

## 主要特点

- **一个入口，收多种内容。** 视频、音频、截图、可提取文字的 PDF、Word（DOCX）和文本，都能从同一个窗口导入，整理成统一格式的笔记。
- **知识库会自己长结构。** 笔记按领域归档，也能添加标签；没有合适的领域时，AI 会建议新领域，你点头才创建。
- **核对后才入库。** 原文和笔记并排，改好再存，库里留下的是你确认过的东西。
- **直接接上 Obsidian。** 笔记是普通 Markdown 加附件，存进 Obsidian 库就能用，可以继续链接、搜索、整理。不用注册 ContentToMd 账号，软件没有自己的服务器，文件永远是你的。
- **先收藏，后整理。** 没有 API 密钥也能保存文字、图片、文档内容和完整的音视频。以后从收藏库打开笔记，点击「AI 整理」即可继续。
- **查看收藏和用量。** 设置页可以查看收藏热力图、收藏分布和 AI 调用次数。填写模型单价后，可按月查看预估费用。
- **提取图片文字。** 框选想保留的范围，提取后逐张对照原图。
- **手动截取视频画面。** 截图随笔记保存。选择保留原视频后，重开笔记还可以补截。
- **收藏库里继续编辑。** 按领域、标签筛选和搜索笔记；正文可以标注重点（高亮、下划线或波浪线），插入、粘贴和拖动图片。文件在别处被改过、或有上次没保存的修改时，可以对比两版再决定留哪一版。

![ContentToMd 笔记编辑界面](assets/screenshots/note.png)

## 怎么用

1. **安装。** 从 [Releases](https://github.com/chenyufengedu-dev/ContentToMd/releases/latest) 下载安装包。Windows 10/11 x64 用 `ContentToMd_x.y.z_x64-setup.exe`，运行即可；Mac（Apple 芯片，macOS 14.4 起）用 `ContentToMd_x.y.z_aarch64.dmg`，打开后把 ContentToMd 拖进「应用程序」文件夹。

   **Mac 第一次打开会被系统拦住**，提示无法验证。点「完成」，然后打开「系统设置」→「隐私与安全性」，往下拉，点「仍要打开」。只需要一次。

2. **选择保存位置。** 可以跳过 AI 配置。需要时，在设置中分别选择文字整理、看图理解和语音转写服务。转写可选硅基流动、腾讯云等。测试连接、保存时的验证和实际使用都可能产生费用。
3. **添加内容。** 拖入文件或粘贴内容，核对后保存。关闭「AI 整理」可保留文字和原图、提取 PDF 和 DOCX 中的文字，或把完整音视频保存到收藏库附件中，暂不转写。
4. **按需整理。** 新增时可开启「AI 整理」，也可稍后打开本地收藏的笔记再整理。录音和视频可以只整理选定的片段。选择「提取内容」可保留该范围内的完整转写稿。

**从手机传到电脑。** 苹果手机传到 Mac 用隔空投送；其他情况用微信的文件传输助手（图片选原图）、数据线或网盘，再把文件拖进软件。

**升级。** 有新版本时，软件里会提示，点一下就能下载安装，设置、密钥和收藏库都会保留。

## 数据与隐私

本地收藏不会把素材发给 AI。使用 AI 整理时，软件按需向选定的服务商发送文字、音频、压缩图片或视频截图，以及文件名、分享文字、整理要求、领域和标签名称。不会附带其他笔记的正文、「收藏时的想法」、文件路径、文件夹结构或设备信息。

文字中识别出的本机路径会在发送前替换为 `local-file` 或编号。图片和录音中的隐私信息请自行检查。密钥只保存在本机。Windows 使用凭据管理器，Mac 加密后保存在软件的配置文件夹里。

笔记和附件在你选择的收藏库。软件配置在 Windows 的 `%APPDATA%\ContentToMd\`、Mac 的 `~/Library/Application Support/ContentToMd/`。升级会保留数据。Windows 卸载时保留收藏库，清除软件自身数据和密钥；Mac 把软件移到废纸篓即可，配置文件夹不会自动删除，不再需要时可以手动删掉。

## 常见问题

**能直接下载平台视频吗？** 不能。请先准备本地音视频文件，再拖入软件。

**有 Mac 版吗？** 有，支持 Apple 芯片、macOS 14.4 起。

**Mac 打开时提示“Apple 无法验证”怎么办？** Mac 版还没有苹果认证。点「完成」（不要点「移到废纸篓」），然后打开「系统设置」→「隐私与安全性」，往下拉，点「仍要打开」。只需要一次。

**安装时提示“已保护你的电脑”怎么办？** Windows 安装包尚未做 Windows 代码签名。核对安装包来源后，点“更多信息 → 仍要运行”。

## 反馈

遇到问题或有建议，请通过 **设置 → 关于 → 反馈问题**，或提交 [GitHub Issue](https://github.com/chenyufengedu-dev/ContentToMd/issues)。请附截图和软件版本，不要附密钥或私人笔记。

## English

ContentToMd is a desktop tool for Windows and Mac that turns saved content into Markdown notes.
It supports local video and audio files, screenshots, text-based PDFs, DOCX documents, and Markdown or plain text files.
Review and edit the generated notes alongside the source before saving them.
Save notes and attachments directly to an Obsidian vault or a local folder.
You can save text, images, document text, and original audio and video files without an API key. You can organize saved notes later with AI. Providers may charge for these services.
Full English README: [README.en.md](README.en.md).

## 许可证

代码采用 [MIT](LICENSE)，作者 **Caraxes**；内置思源黑体子集采用 [SIL OFL 1.1](src/assets/fonts/OFL.txt)。
