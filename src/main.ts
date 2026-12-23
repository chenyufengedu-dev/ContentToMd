import { createApp } from 'vue'
import App from './App.vue'
import './style.css'
import './components/picture.css'
import { captureEditTarget } from './components/editTarget'
import { installErrorReport } from './components/unexpectedError'
import { installContextMenu } from './components/contextMenu'
import { isMac } from './shell/platform'
import { onMenuHistory, onMenuPastePlain, onMenuSelectAll, readClipboard } from './shell/tauri'
import { runMenuHistory } from './editor/menuHistory'
import { runMenuPastePlain, runMenuSelectAll } from './editor/menuEdit'

document.documentElement.classList.toggle('mac', isMac)
installContextMenu()
if (isMac) {
  onMenuHistory(runMenuHistory).catch(() => {
    // 浏览器预览里没有系统菜单。
  })
  onMenuPastePlain(() => {
    const target = document.activeElement
    if (!(target instanceof HTMLElement)) return
    const unchanged = captureEditTarget(target).unchanged()
    const focus = new AbortController()
    target.addEventListener('blur', () => focus.abort(), { signal: focus.signal })
    readClipboard()
      .then(({ text }) => {
        if (!focus.signal.aborted && unchanged()) runMenuPastePlain(text)
      })
      .catch(() => {
        // 剪贴板读不到文字时和系统粘贴一样什么都不做。
      })
      .finally(() => focus.abort())
  }).catch(() => {
    // 浏览器预览里没有系统菜单。
  })
  onMenuSelectAll(runMenuSelectAll).catch(() => {
    // 浏览器预览里没有系统菜单。
  })
}
const app = createApp(App)
installErrorReport(app)
app.mount('#app')
