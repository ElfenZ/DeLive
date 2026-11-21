import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'path'
import { readFileSync } from 'fs'

const pkg = JSON.parse(readFileSync(resolve(__dirname, '..', 'package.json'), 'utf-8'))

export default defineConfig({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  // Electron 打包时使用相对路径
  base: './',
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:23456',
        changeOrigin: true,
      },
    },
  },
  build: {
    // 确保资源路径正确
    assetsDir: 'assets',
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        caption: resolve(__dirname, 'caption.html'),
      },
      output: {
        // 拆分体积较大且很少变动的第三方依赖，改善缓存命中与首屏解析。
        manualChunks(id) {
          if (!id.includes('node_modules')) return
          const match = /node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)/.exec(id)
          const pkg = match?.[1].replace(/\\/g, '/')
          if (!pkg) return
          if (pkg === 'react' || pkg === 'react-dom' || pkg === 'scheduler') return 'vendor-react'
          if (pkg === 'lucide-react') return 'vendor-icons'
          if (pkg === 'highlight.js' || pkg === 'lowlight') return 'vendor-highlight'
          if (pkg === 'katex') return 'vendor-katex'
          if (pkg.startsWith('d3') || pkg === 'internmap') return 'vendor-d3'
          if (/^(markdown-it|markmap-|prismjs|yaml)/.test(pkg)) return 'vendor-markmap'
          if (/^(react-markdown|remark-|rehype-|micromark|mdast-|hast-|unified|vfile|unist-|property-information|style-to-object|parse-entities|character-entities|decode-named-character-reference|bail|trough|devlop|extend|is-plain-obj|ccount|zwitch|escape-string-regexp|longest-streak|markdown-table|html-url-attributes|inline-style-parser|space-separated-tokens|comma-separated-tokens|trim-lines|estree-util-is-identifier-name|estree-walker)/.test(pkg)) return 'vendor-markdown'
        },
      },
    },
  },
})
