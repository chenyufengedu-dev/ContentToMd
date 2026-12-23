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

- 把本地教程视频或录音转成 Markdown 笔记，核对转写稿，并手动截取视频中的关键画面。
- 提取截图中指定范围的文字，逐张对照原图，确认后保存。
- 把可提取文字的 PDF 或 Word 文档整理成笔记，保存到 Obsidian 或本地文件夹。
- 在收藏库里按领域、标签找回笔记，继续标注重点、插图和修改。

## 为什么做它

喜欢保存内容的人，往往不缺收藏，缺的是把收藏变成知识库的那一步。

平台收藏夹、手机相册、本地文件夹各存一份，没有统一入口；手动搬到一起，还要自己提炼、命名、分类。整理成本越高，存下来的内容就越容易被遗忘。

ContentToMd 想缩短这段距离：**把散落的内容放进来，让 AI 帮忙整理，核对后存进同一个知识库。** 笔记是普通 Markdown 文件，可以直接接入 Obsidian，继续链接、搜索和积累，让外界的信息逐渐沉淀为自己的知识。

## 主要特点

- **一个入口，收多种内容。** 视频、音频、截图、可提取文字的 PDF、Word（DOCX）和文本，都能从同一个窗口导入，整理成统一格式的笔记。
- **知识库会自己长结构。** 笔记按领域归档，也能添加标签；没有合适的领域时，AI 会建议新领域，你点头才创建。
- **核对后才入库。** 原文和笔记并排，改好再存，库里留下的是你确认过的东西。
- **直接接上 Obsidian。** 笔记是普通 Markdown 加附件，存进 Obsidian 库就能用，可以继续链接、搜索、整理。不用注册 ContentToMd 账号，软件没有自己的服务器，文件永远是你的。
- **用自己的密钥，按量付费。** 软件免费，AI 服务按用量计费，费用取决于所选模型和素材长度。
- **提取图片文字。** 框选想保留的范围，提取后逐张对照原图。
- **手动截取视频画面。** 截图随笔记保存。选择保留原视频后，重开笔记还可以补截。
- **收藏库里继续编辑。** 按领域、标签筛选和搜索笔记；正文可以标注重点（高亮、下划线或波浪线），插入、粘贴和拖动图片。文件在别处被改过、或有上次没保存的修改时，可以对比两版再决定留哪一版。

![ContentToMd 笔记编辑界面](assets/screenshots/note.png)

## 怎么用

1. **安装。** 从 [Releases](https://github.com/chenyufengedu-dev/ContentToMd/releases/latest) 下载安装包。Windows 10/11 x64 用 `ContentToMd_x.y.z_x64-setup.exe`，运行即可；Mac（Apple 芯片，macOS 14.4 起）用 `ContentToMd_x.y.z_aarch64.dmg`，打开后把 ContentToMd 拖进「应用程序」文件夹。

   **Mac 第一次打开会被系统拦住**，提示无法验证。点「完成」，然后打开「系统设置」→「隐私与安全性」，往下拉，点「仍要打开」。只需要一次。

2. **配置。** 跟随引导选择收藏库、填写 AI 密钥。[DeepSeek](https://platform.deepseek.com/api_keys) 用于文字和看图，[硅基流动](https://cloud.siliconflow.cn/account/ak) 用于音视频转写：注册登录 → 按需充值 → 创建并复制密钥。也可在设置中配置其他兼容服务。
3. **整理。** 拖入、粘贴或选择内容，选用要点提炼、原文精修、视觉收藏或提取内容，检查后保存。支持图片、音视频、MD/TXT、可提取文字的 PDF 和 DOCX。

**从手机传到电脑。** 苹果手机传到 Mac 用隔空投送；其他情况用微信的文件传输助手（图片选原图）、数据线或网盘，再把文件拖进软件。

**升级。** 有新版本时，软件里会提示，点一下就能下载安装，设置、密钥和收藏库都会保留。

## 数据与隐私

处理时，本次内容、文件名、整理要求和领域、标签名称会发给你配置的 AI 服务；不发送其他笔记正文。密钥只保存在本机：Windows 存在凭据管理器里，Mac 加密后存在软件自己的配置文件夹里。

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
Use your own API keys for compatible AI services, with usage billed by your provider.
Full English README: [README.en.md](README.en.md).

## 许可证

代码采用 [MIT](LICENSE)，作者 **Caraxes**；内置思源黑体子集采用 [SIL OFL 1.1](src/assets/fonts/OFL.txt)。
