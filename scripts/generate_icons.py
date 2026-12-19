"""从同一矢量源生成桌面图标。使用项目自带 Tauri CLI 栅格化，在 Mac 上另用系统 iconutil 封装。"""

from pathlib import Path
import json
import shutil
import struct
import subprocess
import sys
import tempfile


ROOT = Path(__file__).resolve().parents[1]
ICONS = ROOT / "src-tauri" / "icons"
SIZES = (16, 20, 24, 30, 32, 36, 40, 48, 64, 128, 256, 512)


def export_png(source: Path, destination: Path, sizes=SIZES) -> None:
    cli = "tauri.cmd" if sys.platform == "win32" else "tauri"
    command = [str(ROOT / "node_modules" / ".bin" / cli), "icon", str(source), "--output", str(destination)]
    for size in sizes:
        command.extend(("--png", str(size)))
    subprocess.run(command, cwd=ROOT, check=True)


def pack_ico(source: Path, destination: Path) -> None:
    # Windows Vista 及以后支持 ICO 中的 PNG 帧；目录项保留各档精确像素大小。
    frames = [(size, (source / f"{size}x{size}.png").read_bytes()) for size in SIZES if size <= 256]
    offset = 6 + 16 * len(frames)
    entries = bytearray(struct.pack("<HHH", 0, 1, len(frames)))
    for size, data in frames:
        edge = 0 if size == 256 else size
        entries.extend(struct.pack("<BBBBHHII", edge, edge, 0, 0, 1, 32, len(data), offset))
        offset += len(data)
    destination.write_bytes(entries + b"".join(data for _, data in frames))


def mark_paths() -> str:
    art = json.loads((ROOT / "src/assets/about-art.json").read_text(encoding="utf-8"))
    # 与 brandMark.ts 的完整笔迹共用截面和坐标比例。
    pairs = art["mPairs"]

    def edge(points):
        return " ".join(f"{x / 40:.3f} {y / 40:.3f}" for x, y in points)

    outward = edge(a for a, _ in pairs)
    inward = edge(b for _, b in reversed(pairs))
    return f'<path d="M{outward} L{inward}Z"/><path fill-rule="evenodd" d="{art["pen"]}"/>'


def export_mac(work: Path, source: Path) -> None:
    png = work / "mac"
    iconset = work / "ContentToMd.iconset"
    iconset.mkdir()
    export_png(source, png, (16, 32, 64, 128, 256, 512, 1024))
    for size in (16, 32, 128, 256, 512):
        for factor, suffix in ((1, ""), (2, "@2x")):
            px = size * factor
            shutil.copyfile(png / f"{px}x{px}.png", iconset / f"icon_{size}x{size}{suffix}.png")
    subprocess.run(["iconutil", "-c", "icns", str(iconset), "-o", str(ICONS / "icon.icns")], check=True)


def main() -> None:
    paths = mark_paths()
    svg = '<svg xmlns="http://www.w3.org/2000/svg"'
    (ROOT / "src/assets/app-mark.svg").write_text(
        f'{svg} viewBox="0 0 24 28" fill="currentColor">{paths}</svg>\n', encoding="utf-8"
    )
    header = f'{svg} width="1024" height="1024" viewBox="0 0 100 100">'
    plate = '<rect width="100" height="100" rx="22.3" fill="white"/>'
    symbol = f'<g transform="translate(12.4 5.3) scale(3.17)" fill="#5b5bd6">{paths}</g>'
    source = ROOT / "assets/app-icon.svg"
    source.write_text(f"{header}{plate}{symbol}</svg>\n", encoding="utf-8")
    with tempfile.TemporaryDirectory(prefix=".icon-export-", dir=ROOT) as temporary:
        work = Path(temporary).resolve()
        assert work.parent == ROOT
        if sys.platform == "darwin":
            mac = work / "mac.svg"
            mac.write_text(
                f'{header}<g transform="translate(10 10) scale(.8)">{plate}{symbol}</g></svg>',
                encoding="utf-8",
            )
            export_mac(work, mac)
        transparent = work / "window.svg"
        transparent.write_text(f'{header}{symbol.replace("#5b5bd6", "white")}</svg>', encoding="utf-8")
        desktop = work / "desktop"
        window = work / "window"
        export_png(source, desktop)
        export_png(transparent, window)
        for source, target in (
            (desktop / "512x512.png", ICONS / "icon.png"),
            (desktop / "32x32.png", ICONS / "32x32.png"),
            (desktop / "128x128.png", ICONS / "128x128.png"),
            (desktop / "256x256.png", ICONS / "128x128@2x.png"),
            (window / "128x128.png", ICONS / "window.png"),
        ):
            shutil.copyfile(source, target)
        pack_ico(desktop, ICONS / "icon.ico")
        pack_ico(window, ICONS / "window.ico")


if __name__ == "__main__":
    main()
