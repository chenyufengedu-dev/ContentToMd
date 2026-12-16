# 桌面图标

| 资源 | 用途 |
|---|---|
| icon.ico | Windows 安装程序、EXE 和默认桌面快捷方式 |
| icon.png、32x32.png、128x128.png、128x128@2x.png | Windows 预览与打包，运行窗口使用 128x128.png |
| icon.icns | macOS 应用和程序坞，白色底板占画布宽度的 80% |
| window.png、window.ico | 透明白色备选资源，当前未启用 |

标题栏、首次引导、设置页和桌面图标共用 `src/assets/about-art.json` 中的羽笔路径和 M 笔迹截面。修改图形后须重新生成资源，包括 `assets/app-icon.svg` 和 `src/assets/app-mark.svg`。

安装项目依赖后，在项目根目录运行 `python3 scripts/generate_icons.py`（Windows 可用 `python`）。脚本使用本地 Tauri CLI 从矢量图直接生成各档 PNG。在 Mac 上运行还会用系统 iconutil 生成 ICNS，其他系统保留现有 ICNS。

ICO 包含 16、20、24、30、32、36、40、48、64、128、256 像素。ICNS 包含 16、32、128、256、512 点的普通和 Retina 版本。已安装的程序和快捷方式需更新安装后才能显示新图标，系统可能暂时保留旧缓存。
