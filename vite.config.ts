import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { analyticsId } from './src/services/analytics.ts'
import { pagePath, staticPageIds } from './src/services/routes.ts'
import tailwindcss from '@tailwindcss/vite'

const target = process.env.FINANCE_DEV_API_TARGET ?? 'http://127.0.0.1:8088'
const privateToken = process.env.FINANCE_PRIVATE_API_TOKEN
const privateTarget = target === 'http://127.0.0.1:3001'

// sonner injects its stylesheet through a runtime <style> element, which the CSP (style-src 'self') blocks.
// The same CSS is imported statically (src/main.tsx), so the runtime injection is turned into a no-op here.
function staticSonnerStyles(): Plugin {
  const marker = "function __insertCSS(code) {"
  return {
    name: 'finance-static-sonner-styles',
    enforce: 'pre',
    transform(code, id) {
      if (!/[\\/]node_modules[\\/]sonner[\\/]dist[\\/]index\.m?js/.test(id)) return
      if (!code.includes(marker)) this.error('sonner no longer defines __insertCSS: re-check the CSP workaround')
      return code.replace(marker, marker + ' return;')
    },
  }
}

// GitHub Pages has no rewrite rules: a deep link is answered with 404.html, so it is a copy of the built app.
// Fixed addresses also get their own file (`overview.html` answers /overview with 200); a stock page, whose address is
// not known at build time, still arrives through 404.html.
// Cloudflare Pages (PAGES_TARGET=cloudflare) is the opposite: it serves index.html for unknown paths only when
// there is no 404.html, and it can send response headers that a meta tag cannot express.
const cloudflareHeaders = `/*
  Strict-Transport-Security: max-age=31536000
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Content-Security-Policy: frame-ancestors 'none'
  Referrer-Policy: strict-origin-when-cross-origin
`

function pagesFallback(): Plugin {
  let outDir = 'dist'
  return {
    name: 'finance-pages-fallback',
    apply: 'build',
    configResolved(config) { outDir = resolve(config.root, config.build.outDir) },
    closeBundle() {
      if (process.env.PAGES_TARGET === 'cloudflare') writeFileSync(resolve(outDir, '_headers'), cloudflareHeaders)
      else for (const name of ['404', ...staticPageIds.map(pagePath)]) {
        const file = resolve(outDir, name + '.html')
        mkdirSync(dirname(file), { recursive: true })
        copyFileSync(resolve(outDir, 'index.html'), file)
      }
    },
  }
}

function browserPolicy(mode: string): Plugin {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  const origins = new Set<string>()
  // GA4 hosts are allowed only in a build that has analytics on; exact hosts, no wildcards.
  const analytics = env.VITE_DATA_MODE === 'api' && analyticsId(env.VITE_GA_ENABLED, env.VITE_GA_MEASUREMENT_ID)
  if (analytics) {
    origins.add('https://www.google-analytics.com')
    origins.add('https://region1.google-analytics.com')
  }
  const addOrigin = (name: string, value: string) => {
    let url: URL
    try {
      url = new URL(value)
    } catch {
      throw new Error(`${name} must be an HTTPS URL`)
    }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
      throw new Error(`${name} must be an HTTPS URL without credentials, query or fragment`)
    }
    origins.add(url.origin)
  }
  for (const name of ['VITE_API_BASE_URL', 'VITE_SUPABASE_URL']) {
    const value = env[name]?.trim()
    if (value) addOrigin(name, value)
  }
  // Build-only list of extra API origins the page may still reach (e.g. the previous API host during a domain move).
  // Space-separated HTTPS origins; checked like the ones above. Not exposed to the app code.
  for (const value of (process.env.CSP_EXTRA_CONNECT_ORIGINS ?? '').split(/\s+/).filter(Boolean)) {
    addOrigin('CSP_EXTRA_CONNECT_ORIGINS', value)
  }

  return {
    name: 'finance-browser-policy',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        const policy = [
          "default-src 'self'",
          "script-src 'self'" + (analytics ? ' https://www.googletagmanager.com' : ''),
          "style-src 'self'",
          "style-src-attr 'unsafe-inline'",
          "img-src 'self'",
          "font-src 'self'",
          ["connect-src 'self'", ...origins].join(' '),
          "object-src 'none'",
          "base-uri 'self'",
          "form-action 'self'",
          "frame-src 'none'",
        ].join('; ')
        // Place the policy before Vite's generated asset tags, after the charset.
        return html.replace('<meta charset="UTF-8" />',
          `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`)
      },
    },
  }
}

export default defineConfig(({ command, mode }) => ({
  // Served from the root of the custom domain (https://fin.winowlab.com/); PAGES_BASE_PATH can still override it.
  base: process.env.PAGES_BASE_PATH ?? '/',
  server: {
    ...(privateTarget ? { host: '127.0.0.1', cors: false } : {}),
    proxy: {
      ...(privateTarget && privateToken ? {
        '^/api/v1/economy/indicators(?:\\?|$)': {
          target,
          changeOrigin: true,
          bypass(request) {
            if (request.socket.remoteAddress !== '127.0.0.1' ||
              request.headers.host !== `127.0.0.1:${request.socket.localPort}` ||
              request.headers['sec-fetch-site'] !== 'same-origin' ||
              (request.headers.origin && request.headers.origin !== `http://${request.headers.host}`)) {
              return false
            }
          },
          configure(proxy) {
            proxy.on('proxyReq', request => request.setHeader('Authorization', `Bearer ${privateToken}`))
          },
        },
      } : {}),
      '/api/': target,
    },
  },
  preview: { proxy: {} },
  // The CSP allows fonts only from 'self': never inline small font subsets as data: URIs.
  build: { assetsInlineLimit: (file: string) => /\.(woff2?|ttf|otf)$/.test(file) ? false : undefined },
  plugins: [staticSonnerStyles(), react(), tailwindcss(), command === 'build' && browserPolicy(mode), pagesFallback()],
}))
