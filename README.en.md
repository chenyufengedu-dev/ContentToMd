# ContentToMd

[简体中文](README.md) | English

**Stop letting saved content scatter. Turn what's worth keeping into your own knowledge base.**

Turn local videos, audio, screenshots, and documents into Markdown notes on Windows and Mac. Review the source alongside your note, then save it to Obsidian or a local folder.

[Download for Windows / Mac](https://github.com/chenyufengedu-dev/ContentToMd/releases/latest) · [Release notes](https://github.com/chenyufengedu-dev/ContentToMd/releases)

![Windows](https://img.shields.io/badge/Windows-10%2F11%20x64-0078D4)
![macOS](https://img.shields.io/badge/macOS-14.4%2B%20Apple%20silicon-1f2937)
[![Version](https://img.shields.io/github/v/release/chenyufengedu-dev/ContentToMd?color=5b5bd6)](https://github.com/chenyufengedu-dev/ContentToMd/releases/latest)
[![License](https://img.shields.io/badge/license-MIT-1f2937)](LICENSE)

![ContentToMd demo](assets/screenshots/demo.gif)

> The app interface is currently in Simplified Chinese only.

## What you can do

- Choose a clip from a local video or recording. Click a timestamped transcript to replay the original audio, or insert a related video frame into the note.
- Extract text from a selected area of a screenshot, review it against the original image, and save it.
- Turn text-based PDFs or Word documents into notes and save them to Obsidian or a local folder.
- Filter by date, file type, domain, or tag. Search the source text, transcript, or thoughts you saved with a note and click a match to jump to it.

## Why

People who like saving things rarely lack saved content. What's missing is the step that turns it into a knowledge base.

Platform bookmarks, phone albums, and local folders each hold a piece, with no single entry point. Moving things together by hand means summarizing, naming, and filing them yourself. The higher that cost, the faster saved content is forgotten.

ContentToMd shortens that distance: **drop scattered content in, let AI organize it, review it, and save it to one knowledge base.** Notes are plain Markdown files that work directly in Obsidian, where you can keep linking, searching, and building.

## Features

- **One entry point for many formats.** Video, audio, screenshots, text-based PDFs, Word (DOCX), and text files all go through the same window and come out as notes in a consistent format.
- **A knowledge base that grows its own structure.** Notes are filed by domain and can carry tags. When no domain fits, AI suggests a new one; it's created only if you approve.
- **Review before saving.** The source and the note sit side by side. Edit, then save, so everything in your library is something you've checked.
- **Works directly with Obsidian.** Notes are plain Markdown plus attachments. Save them into an Obsidian vault and keep linking, searching, and organizing. No ContentToMd account, no server of ours; your files stay yours.
- **Save now, organize later.** Save text, images, document text, and original audio and video files without an API key. Open a saved note in your library and click “AI 整理” when you're ready to organize it.
- **Track your library and usage.** Settings shows a heatmap, a breakdown of your library, and AI usage counts. Enter model prices to see monthly cost estimates.
- **Extract text from images.** Select the part you want and compare the extracted text with the original image.
- **Capture key frames from video.** Save frames with your note. Keep the original video if you want to capture more later.
- **Keep editing in your library.** Filter and search notes by domain and tag. Annotate the text (highlight, underline, or wavy line), and insert, paste, or drag images. If a file was changed elsewhere, or you have unsaved edits from last time, compare the two versions before choosing one.

![ContentToMd note editor](assets/screenshots/note.png)

## How to use

1. **Install.** Download the installer from [Releases](https://github.com/chenyufengedu-dev/ContentToMd/releases/latest). On Windows 10/11 x64, run `ContentToMd_x.y.z_x64-setup.exe`. On a Mac with Apple silicon (macOS 14.4 or later), open `ContentToMd_x.y.z_aarch64.dmg` and drag ContentToMd into Applications.

   **The first time you open it on a Mac, macOS blocks it** because Apple can't verify it. Click "Done", then open System Settings → Privacy & Security, scroll down, and click "Open Anyway". You only need to do this once.

2. **Choose a library folder.** You can skip AI setup. In Settings, choose separate services for text, images, and transcription. Transcription options include SiliconFlow and Tencent Cloud. Providers may charge for connection tests, verification when saving settings, and actual use.
3. **Add content.** Drag in files or paste content, then review and save. With AI off, you can keep text and original images, extract text from PDFs and DOCX files, or save full audio and video files as attachments without transcribing them.
4. **Organize when you're ready.** Enable “AI 整理” when adding content or open a locally saved note and do it later. For audio or video, you can select a clip first. Choose “提取内容” to keep the full transcript of the selected range.

**From phone to computer.** From an iPhone to a Mac, use AirDrop. Otherwise use a messaging app (send images in original quality), a USB cable, or cloud storage, then drag the files into the app.

**Upgrading.** When a new version is available, the app tells you and installs it in one click. Your settings, keys, and library are kept.

## Data and privacy

Saving with AI off sends no material to AI providers. When you use AI, the app sends the text, audio, compressed images, or video frames needed for the task to your chosen providers. It may also send file names, pasted share text, instructions, domain names, and tags. It excludes the text of other notes, thoughts saved with the note, file paths, folder structure, and device information.

Before sending text, the app replaces recognized local paths with `local-file` or a numbered placeholder. Check images and recordings for private information yourself. Keys are stored only on your computer, in Windows Credential Manager or encrypted in the app's settings folder on Mac.

Notes and attachments live in the library you choose. App settings are in `%APPDATA%\ContentToMd\` on Windows and `~/Library/Application Support/ContentToMd/` on Mac. Upgrading keeps your data. Uninstalling on Windows keeps your library and removes the app's own data and keys. On Mac, move the app to the Trash; the settings folder is not removed automatically, so delete it yourself if you no longer need it.

## FAQ

**Can it download videos from platforms?** No. Save the audio or video file locally first, then drag it in.

**Is there a Mac version?** Yes, for Apple silicon Macs on macOS 14.4 or later.

**macOS says Apple could not verify ContentToMd.** The Mac app is not notarized by Apple yet. Click "Done" (not "Move to Trash"), then open System Settings → Privacy & Security, scroll down, and click "Open Anyway". You only need to do this once.

**Windows says "Windows protected your PC" during install.** The installer does not have a Windows code signature. After checking where the installer came from, click "More info → Run anyway".

## Feedback

Report problems or suggestions via **Settings → About → Feedback**, or open a [GitHub Issue](https://github.com/chenyufengedu-dev/ContentToMd/issues). Include a screenshot and the app version; never include keys or private notes.

## License

Code is licensed under [MIT](LICENSE), by **Caraxes**. The bundled Noto Sans SC subset is licensed under [SIL OFL 1.1](src/assets/fonts/OFL.txt).
