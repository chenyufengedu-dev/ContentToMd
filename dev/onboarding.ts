import { createApp, h } from 'vue'
import '../src/style.css'
import { useAppearance } from '../src/components/appearance'
import OnboardingPreview from './OnboardingPreview.vue'

createApp({
  setup() {
    useAppearance()
    return () => h(OnboardingPreview)
  },
}).mount('#app')
