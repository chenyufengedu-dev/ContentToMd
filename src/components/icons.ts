import { defineComponent, h, useId } from 'vue'
import type { Component } from 'vue'
import './icons.css'

/**
 * 项目里所有图标的唯一入口：18 格线条图标，线宽 1.5；陪衬的线条用浅色（深浅线），
 * 少数图标悬停时有动画（样式在 icons.css）。没重画的几个仍用 lucide，也从这里导出。
 * 下面的 SVG 片段都是源码里写死的常量，不含用户内容。
 */
/** 默认小图标使用单色；需要保持深浅线的编辑提示可明确指定 duotone。 */
const DUO_MIN_SIZE = 20

function icon(name: string, inner: string): Component {
  return defineComponent({
    name,
    // outline：只要线条、不要浅色填充（一排图标里有的有面、有的没有时，统一成纯线条）
    props: { size: { type: [Number, String], default: 16 }, duotone: Boolean, outline: Boolean },
    setup(props) {
      const markup = inner.includes('{uid}') ? inner.replaceAll('{uid}', useId()) : inner
      return () =>
        h('svg', {
          class: [
            'ai',
            props.duotone || Number(props.size) >= DUO_MIN_SIZE ? '' : 'ai-mono',
            props.outline ? 'ai-outline' : '',
          ],
          xmlns: 'http://www.w3.org/2000/svg',
          viewBox: '0 0 18 18',
          width: props.size,
          height: props.size,
          'aria-hidden': 'true',
          innerHTML: markup,
        })
    },
  })
}

export { ImageOff, ExternalLink, List, Coins, Quote, CircleAlert as ErrorCircle } from 'lucide-vue-next'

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
// 三种投放状态共用纸张轮廓，切换时右下角的标记改变。
const documentIcon = (name: string, mark: string) =>
  icon(
    name,
    `<g transform="scale(.75)" style="stroke-width:1.6"><path class="soft" d="M11.35 22H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.706.706l3.588 3.588A2.4 2.4 0 0 1 20 8v5.35"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="M8 9h3M8 13h4"/>${mark}</g>`,
  )
export const FilePlus2 = documentIcon('FilePlus2', '<path class="a part plus-s" d="M14 19h6M17 16v6"/>')
export const DropFile = documentIcon(
  'DropFile',
  `<path class="part" data-mark="idle" d="M14 19h6M17 16v6"/>
   <path class="part" data-mark="upload" opacity="0" d="M17 22v-7m-3.5 3.5L17 15l3.5 3.5"/>
   <path class="part" data-mark="text" opacity="0" d="M14 22l.5-2.5 4.5-4.5a1.4 1.4 0 0 1 2 2l-4.5 4.5z"/>`,
)
export const Upload = icon(
  'Upload',
  '<path d="M9 11.25V2.75m-3.5 3.5L9 2.75l3.5 3.5M3 11v2.25a1.5 1.5 0 0 0 1.5 1.5h9a1.5 1.5 0 0 0 1.5-1.5V11"/>',
)
export const User = icon(
  'User',
  '<circle class="soft" cx="9" cy="6" r="2.75"/><path class="soft" d="M3.75 15.25a5.25 5.25 0 0 1 10.5 0"/>',
)
export const X = icon('X', '<g class="a part x-all"><path d="M4.75 4.75l8.5 8.5M13.25 4.75l-8.5 8.5"/></g>')
export const ChevronRight = icon('ChevronRight', '<path d="M7 4.5L11.5 9 7 13.5"/>')
export const ArrowUpRight = icon('ArrowUpRight', '<g class="a shoot"><path d="M5 13L13 5M6.5 5H13v6.5"/></g>')
export const Minus = icon('Minus', '<path d="M4.5 9h9"/>')
export const Square = icon('Square', '<rect x="4" y="4" width="10" height="10" rx="2.5"/>')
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
  '<path class="soft" d="M5.75 3.5h4a2.5 2.5 0 0 1 0 5h-4z"/><path class="soft" d="M5.75 8.5h4.75a2.5 2.5 0 0 1 0 5H5.75z"/>',
)
export const Highlighter = icon(
  'Highlighter',
  '<path class="soft" d="m6.25 7.75 5-5a1.5 1.5 0 0 1 2.1 0l1.9 1.9a1.5 1.5 0 0 1 0 2.1l-5 5z"/><path d="m6.25 7.75-2 2v2.5h2.5l2-2M3.5 15h11"/>',
)
export const ListOrdered = icon(
  'ListOrdered',
  '<g transform="scale(.75)" style="stroke-width:2"><path d="M11 5h10"/><path d="M11 12h10"/><path d="M11 19h10"/><path d="M4 4h1v5"/><path d="M4 9h2"/><path d="M6.5 20H3.4c0-1 2.6-1.925 2.6-3.5a1.5 1.5 0 0 0-2.6-1.02"/></g>',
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
  '<circle class="soft l2" cx="9" cy="9" r="7"/><path class="a back-chev" d="M10.25 5.75L7 9l3.25 3.25"/>',
)
export const Info = icon(
  'Info',
  '<circle class="soft l2" cx="9" cy="9" r="7"/><path class="a info-stem" d="M9 8.25v3.5"/><path class="a info-dot" d="M9 5.7h.01"/>',
)
export const Folder = icon(
  'Folder',
  '<defs><clipPath id="ai-folder-clip"><rect width="18" height="8.25"/></clipPath></defs><path class="soft l2" d="M2.75 5.25a1.5 1.5 0 0 1 1.5-1.5h2.6l1.4 1.5h5.5a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5H4.25a1.5 1.5 0 0 1-1.5-1.5z"/><g clip-path="url(#ai-folder-clip)"><rect class="a folder-paper" x="5.25" y="8.75" width="7.5" height="4" rx="1"/></g><path class="soft" d="M2.75 8.25h12.5v4.5a1.5 1.5 0 0 1-1.5 1.5H4.25a1.5 1.5 0 0 1-1.5-1.5z"/>',
)
export const FileText = icon(
  'FileText',
  '<g transform="translate(1.32 1.32) scale(.64)" style="stroke-width:2.34"><path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path class="l2" d="M14 2v5a1 1 0 0 0 1 1h5"/><path class="a txt-line" d="M10 9H8"/><path class="l2 a txt-line txt-line2" d="M16 13H8"/><path class="l2 a txt-line txt-line3" d="M16 17H8"/></g>',
)
export const ImageIcon = icon(
  'ImageIcon',
  '<rect class="soft l2" x="2.5" y="3" width="13" height="12" rx="3"/><circle class="a part img-sun" cx="6.5" cy="7" r="1.25"/><path class="a img-hills" d="M2.75 12.25l3.4-3.1a1.5 1.5 0 0 1 2 0l2.1 1.9 1.2-1a1.5 1.5 0 0 1 1.9 0l2.15 1.85"/>',
)
export const Link2 = icon(
  'Link2',
  '<path class="l2" d="M7.75 10.25a3 3 0 0 0 4.25 0l2.5-2.5a3 3 0 0 0-4.25-4.25l-.75.75"/><path d="M10.25 7.75a3 3 0 0 0-4.25 0l-2.5 2.5a3 3 0 0 0 4.25 4.25l.75-.75"/>',
)
export const Clock = icon(
  'Clock',
  '<circle class="soft l2" cx="9" cy="9" r="7"/><g class="a clock-hands"><path d="M9 5.5V9l2.25 1.5"/></g>',
)
export const Video = icon(
  'Video',
  '<rect class="soft l2" x="2.5" y="4.5" width="9" height="9" rx="2.5"/><path d="M11.5 7.75l3.25-2a.5.5 0 0 1 .75.43v5.64a.5.5 0 0 1-.75.43l-3.25-2"/>',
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
export const Pencil = icon(
  'Pencil',
  '<path class="l2" d="M8.5 3.5H6A2.5 2.5 0 0 0 3.5 6v6A2.5 2.5 0 0 0 6 14.5h6a2.5 2.5 0 0 0 2.5-2.5V9.5"/><path class="soft" d="M13.2 2.9a1.5 1.5 0 0 1 2.1 2.1L10 10.3l-2.5.6.6-2.5z"/>',
)
export const Hash = icon(
  'Hash',
  '<path d="M6.75 3.5L5.75 14.5M12.5 3.5l-1 11"/><path class="l2" d="M3.5 6.75h11.5M3 11.25h11.5"/>',
)
function cutout(base: string, cut: string): string {
  return `<mask id="{uid}" maskUnits="userSpaceOnUse" x="-2" y="-2" width="22" height="22"><rect x="-2" y="-2" width="22" height="22" fill="#fff" stroke="none"/><g stroke="#000">${cut}</g></mask><g mask="url(#{uid})">${base}</g>`
}
export const ModeKeyPoints = icon(
  'ModeKeyPoints',
  cutout(
    '<rect x="2" y="2" width="14" height="14" rx="3" fill="currentColor" stroke="none"/>',
    '<path d="M5.75 5.75h0M5.75 9h0M5.75 12.25h0" style="stroke-width:1.9"/><path class="a txt-line" d="M8.5 5.75h4.5" style="stroke-width:1.3"/><path class="a txt-line txt-line2" d="M8.5 9h4.5" style="stroke-width:1.3"/><path class="a txt-line txt-line3" d="M8.5 12.25h2.75" style="stroke-width:1.3"/>',
  ),
)
export const ModeRefine = icon(
  'ModeRefine',
  cutout(
    '<path fill="currentColor" stroke="none" d="M11.5 2H5a3 3 0 0 0-3 3v8a3 3 0 0 0 3 3h8a3 3 0 0 0 3-3V6.5a3.5 3.5 0 0 1-4.5-4.5z"/>',
    '<path class="a txt-line" d="M5.5 9.5h4"/><path class="a txt-line txt-line2" d="M5.5 12.5h6.5"/>',
  ) +
    '<path class="a part plus-s" fill="currentColor" stroke="none" d="M14.75.7l.68 1.87 1.87.68-1.87.68-.68 1.87-.68-1.87-1.87-.68 1.87-.68z"/>',
)
export const ModeVisual = icon(
  'ModeVisual',
  cutout(
    '<rect x="2.5" y="2.5" width="13" height="13" rx="3" fill="currentColor" stroke="none"/>',
    '<circle class="a part img-sun" cx="6.75" cy="6.75" r="1.3" fill="#000" stroke="none"/><path class="a img-hills" d="M2.5 13.5l3.65-3.2a1.25 1.25 0 0 1 1.65 0L9.75 12l1.2-1a1.25 1.25 0 0 1 1.6 0l3 2.6"/>',
  ),
)
export const ModeExtract = icon(
  'ModeExtract',
  '<g class="a part extract-frame" style="stroke-width:1.75"><path d="M3 6V5a2 2 0 0 1 2-2h1M12 3h1a2 2 0 0 1 2 2v1M15 12v1a2 2 0 0 1-2 2h-1M6 15H5a2 2 0 0 1-2-2v-1"/></g><path class="a txt-line extract-l1" pathLength="1" style="stroke-width:1.75" d="M6.25 7.5h5.5"/><path class="l2 a txt-line extract-l2" pathLength="1" style="stroke-width:1.75" d="M6.25 10.5h3.5"/><path class="part extract-scan" d="M4.5 9h9"/>',
)
export const Play = icon(
  'Play',
  '<path class="soft" d="M6 4.6a1 1 0 0 1 1.52-.85l6.6 4.4a1 1 0 0 1 0 1.7l-6.6 4.4A1 1 0 0 1 6 13.4z"/>',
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
export const LayoutGrid = icon(
  'LayoutGrid',
  '<rect class="soft" x="2.75" y="2.75" width="5.5" height="5.5" rx="1.75"/><rect class="soft l2" x="9.75" y="2.75" width="5.5" height="5.5" rx="1.75"/><rect class="soft l2" x="2.75" y="9.75" width="5.5" height="5.5" rx="1.75"/><rect class="soft l2" x="9.75" y="9.75" width="5.5" height="5.5" rx="1.75"/>',
)
export const Inbox = icon(
  'Inbox',
  '<path class="soft l2" d="M2.75 10.5l1.9-5.6a1.5 1.5 0 0 1 1.4-1h5.9a1.5 1.5 0 0 1 1.4 1l1.9 5.6v3a1.5 1.5 0 0 1-1.5 1.5H4.25a1.5 1.5 0 0 1-1.5-1.5z"/><path d="M2.75 10.5H6.5l.75 1.75h3.5l.75-1.75h3.75"/>',
)
export const ListBullet = icon(
  'ListBullet',
  '<path d="M3.5 5h.01M3.5 9h.01M3.5 13h.01"/><path class="l2" d="M7.5 5h7.5M7.5 9h7.5M7.5 13h7.5"/>',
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
