import { defineComponent, h } from 'vue'
import type { Component } from 'vue'
import './icons.css'

/**
 * 项目里所有图标的唯一入口：默认 18 格，线宽 1.5；陪衬的线条用浅色（深浅线），
 * 少数图标悬停时有动画（样式在 icons.css）。没重画的几个仍用 lucide，也从这里导出。
 * 下面的 SVG 片段都是源码里写死的常量，不含用户内容。
 */
/** 默认小图标使用单色；需要保持深浅线的编辑提示可明确指定 duotone。 */
const DUO_MIN_SIZE = 20

function icon(name: string, inner: string, grid = 18): Component {
  return defineComponent({
    name,
    // outline：只要线条、不要浅色填充（一排图标里有的有面、有的没有时，统一成纯线条）
    props: { size: { type: [Number, String], default: 16 }, duotone: Boolean, outline: Boolean },
    setup(props) {
      return () =>
        h('svg', {
          class: [
            'ai',
            props.duotone || Number(props.size) >= DUO_MIN_SIZE ? '' : 'ai-mono',
            props.outline ? 'ai-outline' : '',
          ],
          xmlns: 'http://www.w3.org/2000/svg',
          viewBox: `0 0 ${grid} ${grid}`,
          width: props.size,
          height: props.size,
          'aria-hidden': 'true',
          innerHTML: inner,
        })
    },
  })
}

export {
  SlidersHorizontal,
  ImageOff,
  ExternalLink,
  Coins,
  Quote,
  CircleAlert as ErrorCircle,
  RefreshCw,
  LoaderCircle,
} from 'lucide-vue-next'

export const Trash2 = icon(
  'Trash2',
  '\n        <path class="soft a trash-body part" d="M4.5 6.75l.45 7.1a1.5 1.5 0 0 0 1.5 1.4h5.1a1.5 1.5 0 0 0 1.5-1.4l.45-7.1"/>\n        <path class="a trash-body part" d="M7.5 9.25v3.5M10.5 9.25v3.5"/>\n        <g class="a trash-lid"><path d="M2.75 4.75h12.5"/><path d="M7 4.75V3.25a.75.75 0 0 1 .75-.75h2.5a.75.75 0 0 1 .75.75v1.5"/></g>',
)
export const Search = icon(
  'Search',
  '<g class="a search-all part"><circle class="soft" cx="8" cy="8" r="5"/><path class="search-glint" d="M5.6 7.4a2.6 2.6 0 0 1 1.8-1.8"/><path d="M11.75 11.75l3.5 3.5"/></g>',
)
export const CircleAlert = icon(
  'CircleAlert',
  '<g class="a warn-all"><path class="soft" d="M7.7 3.5a1.5 1.5 0 0 1 2.6 0l5.5 9.5a1.5 1.5 0 0 1-1.3 2.25H3.5A1.5 1.5 0 0 1 2.2 13z"/><path d="M9 7v3.25M9 12.6h.01"/></g>',
)
export const ChevronDown = icon('ChevronDown', '<path d="M4.5 7l4.5 4.5L13.5 7"/>')
export const FilePlus2 = icon(
  'FilePlus2',
  '<g stroke-width="1.06"><g transform="rotate(-10 8 8)"><rect x="2" y="1.4" width="10.5" height="13" rx="1.9" fill="currentColor" fill-opacity="0.22" stroke="none"/></g>' +
    '<rect x="4.4" y="3.25" width="10.3" height="12" rx="1.9" fill="currentColor" fill-opacity="0.15" stroke="none"/>' +
    '<rect x="4.4" y="3.25" width="10.3" height="12" rx="1.9"/>' +
    '<path d="M7.2 9.2H11.8M9.5 6.9V11.5"/></g>',
  17,
)
export const Upload = icon(
  'Upload',
  '<g transform="translate(.4 -.1) scale(.95)"><path d="M1.6 10.65H5.3L6.35 12.35H10.65L11.7 10.65H15.4V13Q15.4 15 13.4 15H3.6Q1.6 15 1.6 13Z" stroke="none" fill="currentColor"/>' +
    '<path class="upload-arrow" d="M7.35 10.5V5.85H4.65Q4.15 5.85 4.55 5.4L8 1.7Q8.5 1.15 9 1.7L12.45 5.4Q12.85 5.85 12.35 5.85H9.65V10.5Z" stroke="none" fill="currentColor"/></g>',
  17,
)
export const User = icon(
  'User',
  '<circle class="soft" cx="9" cy="6" r="2.75"/><path class="soft" d="M3.75 15.25a5.25 5.25 0 0 1 10.5 0"/>',
)
export const X = icon('X', '<g class="a part x-all"><path d="M4.75 4.75l8.5 8.5M13.25 4.75l-8.5 8.5"/></g>')
export const ChevronRight = icon(
  'ChevronRight',
  '<g stroke-width="1.72"><path class="forward" d="M6.5 3.5L12 9l-5.5 5.5"/></g>',
)
export const ArrowUpRight = icon('ArrowUpRight', '<g class="a shoot"><path d="M5 13L13 5M6.5 5H13v6.5"/></g>')
export const Minus = icon('Minus', '<path d="M4.5 9h9"/>')
export const Square = icon('Square', '<rect x="4" y="4" width="10" height="10" rx="2.5"/>')
export const Unorganized = icon(
  'Unorganized',
  '<path stroke-width="1.55" d="M2 2l14 14M7.2 4.7l.45-1.83q.15-.7.66-.7t.68.7l.74 2.84q.38 1.56 1.99 1.97l2.7.72q.69.16.69.66t-.69.7l-1.69.42M10 12.7l-.95 3.23q-.15.55-.68.55t-.68-.55l-.82-3.1q-.39-1.64-2.02-2L1.93 10q-.61-.15-.61-.69t.61-.69l3.36-.96M13.9 1.25v3.5M12.15 3h3.5"/>',
)
export const Check = icon('Check', '<path class="check-mark" pathLength="1" d="M4.25 9.5l3.25 3.25 6.25-7.5"/>')
export const Circle = icon('Circle', '<circle cx="9" cy="9" r="7"/>')
export const Undo2 = icon(
  'Undo2',
  '<g class="a undo-head"><path d="M6.5 4.5L3.5 7.5l3 3"/></g><path class="a undo-shaft" d="M3.5 7.5h7"/><path d="M10.5 7.5a3.75 3.75 0 0 1 0 7.5H8"/>',
)
export const Redo2 = icon(
  'Redo2',
  '<g class="a redo-head"><path d="M11.5 4.5l3 3-3 3"/></g><path class="a redo-shaft" d="M14.5 7.5h-7"/><path d="M7.5 7.5a3.75 3.75 0 0 0 0 7.5H10"/>',
)
export const Bold = icon(
  'Bold',
  '<g stroke-width="1.85"><path class="soft" d="M5.75 3.5h4a2.5 2.5 0 0 1 0 5h-4z"/>' +
    '<path class="soft" d="M5.75 8.5h4.75a2.5 2.5 0 0 1 0 5H5.75z"/></g>',
)
export const Highlighter = icon(
  'Highlighter',
  '<path class="soft" d="m6.25 7.75 5-5a1.5 1.5 0 0 1 2.1 0l1.9 1.9a1.5 1.5 0 0 1 0 2.1l-5 5z"/><path d="m6.25 7.75-2 2v2.5h2.5l2-2M3.5 15h11"/>',
)
export const ListOrdered = icon(
  'ListOrdered',
  '<path d="M8.5 4.5H16M8.5 9H16M8.5 13.5H16"/>' +
    '<path stroke-width="1.3" d="M2.5 4L4 3V7M2.3 11.3C2.6 9.5 5.5 9.65 5.2 11.5Q5 12.5 2.3 14.7H5.4"/>',
)
export const CircleCheck = icon(
  'CircleCheck',
  '<circle class="soft l2 a check-ring part" cx="9" cy="9" r="7"/><path class="check-mark" pathLength="1" d="M5.75 9.25l2.25 2.25 4.25-4.5"/>',
)
export const Plus = icon(
  'Plus',
  '<rect class="soft l2 a plus-box part" x="2.75" y="2.75" width="12.5" height="12.5" rx="4"/><path class="a plus-mark part" d="M9 5.75v6.5M5.75 9h6.5"/>',
)
export const ChevronLeft = icon(
  'ChevronLeft',
  '<circle cx="9" cy="9" r="7" class="soft"/>' +
    '<path class="back-chev" d="M10.3 5.6L6.9 9L10.3 12.4"/>' +
    '<path class="back-shaft" d="M5.5 9H12.8" opacity="0"/>',
)
export const Info = icon(
  'Info',
  '<circle class="soft l2" cx="9" cy="9" r="7"/><path class="a info-stem" d="M9 8.25v3.5"/><path class="a info-dot" d="M9 5.7h.01"/>',
)
export const Folder = icon(
  'Folder',
  '<g stroke-width="1.65"><path fill="currentColor" fill-opacity=".11" d="M1.45 13.4V5.2Q1.45 3.7 3 3.7H6.2L8.2 5.5H13.5Q15 5.5 15 7V13.4Q15 15 13.5 15H3Q1.45 15 1.45 13.4Z"/>' +
    '<g class="folder-paper" opacity="0"><rect x="4.3" y="5.9" width="8.5" height="7.6" rx="1.15" fill="var(--card)"/>' +
    '<path d="M6.6 8.65H10.5" stroke-width="1.2"/></g>' +
    '<path class="folder-flap" d="M1.45 8.7H15V13.45Q15 15 13.45 15H3Q1.45 15 1.45 13.45Z" fill="var(--card)"/></g>',
  17,
)
export const ImportNote = icon(
  'ImportNote',
  '<g transform="translate(-.2 0)"><path d="M4.75 4.3V4Q4.75 2 6.75 2H12.25Q14.25 2 14.25 4V13Q14.25 15 12.25 15H6.75Q4.75 15 4.75 13V12.7"/>' +
    '<path class="import-arrow" d="M1.9 8.5H10.2M7.25 5.55L10.2 8.5 7.25 11.45"/></g>',
  17,
)
export const FileText = icon(
  'FileText',
  '<g transform="translate(1.32 1.32) scale(.64)" style="stroke-width:2.34"><path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path class="l2" d="M14 2v5a1 1 0 0 0 1 1h5"/><path class="a txt-line" d="M10 9H8"/><path class="l2 a txt-line txt-line2" d="M16 13H8"/><path class="l2 a txt-line txt-line3" d="M16 17H8"/></g>',
)
export const ImageIcon = icon(
  'ImageIcon',
  '<rect class="soft l2" x="2.5" y="3" width="13" height="12" rx="3"/>' +
    '<circle class="img-sun" cx="6" cy="6.4" r="1" fill="currentColor" stroke="none"/>' +
    '<path class="img-hills" d="M3 13L6.6 10L9 12L12.5 8.6L15.5 11.5"/>',
)
export const Link2 = icon(
  'Link2',
  '<path class="l2" d="M7.75 10.25a3 3 0 0 0 4.25 0l2.5-2.5a3 3 0 0 0-4.25-4.25l-.75.75"/><path d="M10.25 7.75a3 3 0 0 0-4.25 0l-2.5 2.5a3 3 0 0 0 4.25 4.25l.75-.75"/>',
)
export const Clock = icon(
  'Clock',
  '<circle class="soft l2" cx="9" cy="9" r="7"/><g class="a clock-hands"><path d="M9 5.5V9l2.25 1.5"/></g>',
)
export const Globe = icon(
  'Globe',
  '<circle class="soft" cx="9" cy="9" r="6.5"/><path class="l2" d="M2.5 9h13M9 2.5c2 1.9 2.9 4 2.9 6.5S11 13.6 9 15.5C7 13.6 6.1 11.5 6.1 9S7 4.4 9 2.5z"/>',
)
export const Video = icon(
  'Video',
  '<rect class="soft l2" x="2.5" y="4.5" width="8.6" height="9" rx="2.5"/>' +
    '<path d="M11.1 7.75l3.65-2a.5.5 0 0 1 .75.43v5.64a.5.5 0 0 1-.75.43l-3.65-2"/>',
)
export const AudioLines = icon(
  'AudioLines',
  '<path class="a part bar1" d="M4.5 7.5v3"/><path class="l2 a part bar2" d="M7.25 4.75v8.5"/><path class="a part bar3" d="M10 6.5v5"/><path class="l2 a part bar4" d="M12.75 8v2"/><path class="a part bar5" d="M15.25 7v4"/>',
)
export const Mic = icon(
  'Mic',
  '<rect class="soft a part mic-cap" x="6.5" y="2.5" width="5" height="8" rx="2.5"/><path class="l2" d="M4 8.5a5 5 0 0 0 10 0M9 13.5v2"/>',
)
export const CalendarDays = icon(
  'CalendarDays',
  '<rect class="soft l2" x="2.75" y="3.75" width="12.5" height="11.5" rx="2.5"/><path d="M2.75 7.75h12.5M6.25 2.5v2.5M11.75 2.5v2.5"/>',
)
export const TextInput = icon(
  'TextInput',
  '<path class="input-pen" d="M2.5 13.95L3.35 10.2 10.4 3.15 13.7 6.45 6.65 13.5ZM11.4 2.15L12.05 1.5Q13.1 .45 14.2 1.55L15.25 2.6Q16.35 3.7 15.3 4.75L14.7 5.45Z" stroke="none" fill="currentColor"/>' +
    '<path d="M8.8 14.45h6" stroke-width="2"/>',
  17,
)
export const Pencil = icon(
  'Pencil',
  '<path class="l2" d="M8.5 3.5H6A2.5 2.5 0 0 0 3.5 6v6A2.5 2.5 0 0 0 6 14.5h6a2.5 2.5 0 0 0 2.5-2.5V9.5"/><path class="soft" d="M13.2 2.9a1.5 1.5 0 0 1 2.1 2.1L10 10.3l-2.5.6.6-2.5z"/>',
)
export const Hash = icon(
  'Hash',
  '<g stroke-width="1.72"><path d="M6.5 3L5 15M13 3l-1.5 12M3.5 6.25H16M2 11.75h12.5"/></g>',
)
export const ModeKeyPoints = icon(
  'ModeKeyPoints',
  '<path stroke="none" fill="currentColor" d="M3.1 2.09l1.86 1.86-1.86 1.86-1.86-1.86ZM3.1 6.64l1.86 1.86-1.86 1.86-1.86-1.86ZM3.1 11.19l1.86 1.86-1.86 1.86-1.86-1.86Z"/>' +
    '<g stroke-width="2.1"><path class="txt-line mode-line" d="M7 3.95h7.6"/>' +
    '<path class="txt-line mode-line" d="M7 8.5h7.6"/>' +
    '<path class="txt-line mode-line" d="M7 13.05h5.3"/></g>',
  17,
)
export const ModeRefine = icon(
  'ModeRefine',
  '<path class="part refine-cross" d="M4.15 1.9V6M2.1 3.95H6.2" stroke-width="1.42"/>' +
    '<path class="refine-pen" d="M3 13.1L3.75 9.95 11.65 2.05Q12.6 1.1 13.6 2.05L14.5 2.95Q15.45 3.9 14.5 4.85L6.6 12.75Z M10.3 3.4L13.15 6.2"/>' +
    '<path class="txt-line mode-line" d="M8.6 14.45h6.1" stroke-width="1.55"/>',
  17,
)
export const ModeVisual = icon(
  'ModeVisual',
  '<g stroke-width="1.36" transform="translate(.46 .4) scale(.95)"><path d="M1.85 10.5V4.4Q1.85 2 4.25 2H10.5" stroke-width="1.37"/>' +
    '<rect x="4.45" y="4.6" width="10.7" height="10.25" rx="2.1"/>' +
    '<circle class="img-sun" cx="7.5" cy="7.65" r="1.14" stroke="none" fill="currentColor"/>' +
    '<path class="img-hills" d="M5 13.45l2.5-2.3 1.65 1.3 3.05-3.25 2.6 2.55" stroke-width="1.32"/></g>',
  17,
)
export const ModeExtract = icon(
  'ModeExtract',
  '<g class="a part extract-frame" style="stroke-width:1.75"><path d="M3 6V5a2 2 0 0 1 2-2h1M12 3h1a2 2 0 0 1 2 2v1M15 12v1a2 2 0 0 1-2 2h-1M6 15H5a2 2 0 0 1-2-2v-1"/></g><path class="a txt-line extract-l1" pathLength="1" style="stroke-width:1.75" d="M6.25 7.5h5.5"/><path class="l2 a txt-line extract-l2" pathLength="1" style="stroke-width:1.75" d="M6.25 10.5h3.5"/><path class="part extract-scan" d="M4.5 9h9"/>',
)
export const Play = icon(
  'Play',
  '<path class="soft" d="M5.55 4.6a1 1 0 0 1 1.52-.85l7.05 4.4a1 1 0 0 1 0 1.7l-7.05 4.4A1 1 0 0 1 5.55 13.4z"/>',
)
export const Pause = icon(
  'Pause',
  '<rect class="soft a part pause-1" x="4.75" y="4" width="3" height="10" rx="1"/><rect class="soft a part pause-2" x="10.25" y="4" width="3" height="10" rx="1"/>',
)
const speaker =
  '<path class="soft" d="M2.75 7.5a1 1 0 0 1 1-1h1.75l3.35-2.6a.6.6 0 0 1 .97.47v9.26a.6.6 0 0 1-.97.47L5.5 11.5H3.75a1 1 0 0 1-1-1z"/>'
export const Volume = icon(
  'Volume',
  speaker +
    '<path class="a vol-w1" d="M12.25 6.75a3.2 3.2 0 0 1 0 4.5"/><path class="l2 a vol-w2" d="M14.5 4.75a6 6 0 0 1 0 8.5"/>',
)
export const VolumeMute = icon(
  'VolumeMute',
  speaker + '<g class="a part x-all"><path d="M12.5 7.25l3.5 3.5M16 7.25l-3.5 3.5"/></g>',
)
export const Expand = icon(
  'Expand',
  '<path class="a ex-1" d="M3 6.75V5a2 2 0 0 1 2-2h1.75"/><path class="a ex-2" d="M11.25 3H13a2 2 0 0 1 2 2v1.75"/><path class="a ex-3" d="M15 11.25V13a2 2 0 0 1-2 2h-1.75"/><path class="a ex-4" d="M6.75 15H5a2 2 0 0 1-2-2v-1.75"/>',
)
export const Camera = icon(
  'Camera',
  '<path class="soft l2" d="M2.5 7.25a2 2 0 0 1 2-2h1.4l.9-1.35a1 1 0 0 1 .83-.45h2.74a1 1 0 0 1 .83.45l.9 1.35h1.4a2 2 0 0 1 2 2v5.5a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2z"/><circle class="a part cam-lens" cx="9" cy="10" r="2.4"/><circle class="cam-flash" cx="13" cy="7.75" r=".3" style="stroke-width:1.6"/>',
)
export const List = icon(
  'List',
  '<path stroke-width="1.91" d="M2.25 3.75h.01M2.25 9h.01M2.25 14.25h.01"/>' +
    '<path d="M6 3.75h9.75M6 9h9.75M6 14.25h9.75"/>',
)
export const LayoutGrid = icon(
  'LayoutGrid',
  '<rect class="soft" x="2.75" y="2.75" width="5.1" height="5.1" rx="1.75"/>' +
    '<rect class="soft l2" x="10.15" y="2.75" width="5.1" height="5.1" rx="1.75"/>' +
    '<rect class="soft l2" x="2.75" y="10.15" width="5.1" height="5.1" rx="1.75"/>' +
    '<rect class="soft l2" x="10.15" y="10.15" width="5.1" height="5.1" rx="1.75"/>',
)
export const Inbox = icon(
  'Inbox',
  '<path class="soft l2" d="M2.75 10.5l1.9-5.6a1.5 1.5 0 0 1 1.4-1h5.9a1.5 1.5 0 0 1 1.4 1l1.9 5.6v3a1.5 1.5 0 0 1-1.5 1.5H4.25a1.5 1.5 0 0 1-1.5-1.5z"/><path d="M2.75 10.5H6.5l.75 1.75h3.5l.75-1.75h3.75"/>',
)
export const ListBullet = icon(
  'ListBullet',
  '<path stroke-width="1.95" d="M3.5 5h.01M3.5 9h.01M3.5 13h.01"/>' +
    '<path class="l2" d="M7.5 5h7.5M7.5 9h7.5M7.5 13h7.5"/>',
)

// 关于卡片的链接图标：按 lucide 的形状画成和其他图标一样的线宽（缩放到 18 格后有效线宽 1.5）
export const Github = icon(
  'Github',
  '<g transform="scale(.75)" style="stroke-width:2"><path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4"/><path d="M9 18c-4.51 2-5-2-7-2"/></g>',
)
export const MessageCircleMore = icon(
  'MessageCircleMore',
  '<g transform="scale(.75)" style="stroke-width:2"><path class="soft" d="M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719"/><path d="M8 12h.01M12 12h.01M16 12h.01" style="stroke-width:2.6"/></g>',
)

export { ImageIcon as Image }
