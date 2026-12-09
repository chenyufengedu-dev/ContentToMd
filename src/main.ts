import { createApp } from 'vue'
import App from './App.vue'
import './style.css'
import './components/picture.css'
import { installContextMenu } from './components/contextMenu'
import { isMac } from './shell/platform'
import { onMenuHistory } from './shell/tauri'
import { runMenuHistory } from './editor/menuHistory'

document.documentElement.classList.toggle('mac', isMac)
installContextMenu()
if (isMac) {
  onMenuHistory(runMenuHistory).catch(() => {
    // 浏览器预览里没有系统菜单。
  })
}
createApp(App).mount('#app')
