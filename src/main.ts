import { createApp } from 'vue'
import App from './App.vue'
import './style.css'
import './components/picture.css'
import { installContextMenu } from './components/contextMenu'
import { isMac } from './shell/platform'

document.documentElement.classList.toggle('mac', isMac)
installContextMenu()
createApp(App).mount('#app')
