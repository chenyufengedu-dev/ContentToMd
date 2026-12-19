import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'

// 核心默认用 node；交互测试按文件声明 jsdom，外壳接口由测试替身隔离。
// 时间上限 20 秒：全量检查同时跑几百个测试和 Rust 编译时，加载 pdf.js、动态导入外壳接口会超过默认的 5 秒，
// 误判失败并拦下正常推送（2026-12-19 连续三次）。
export default defineConfig({
  plugins: [vue()],
  test: { include: ['src/**/*.test.ts'], environment: 'node', testTimeout: 20_000 },
})
