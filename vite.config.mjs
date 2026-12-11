import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [{
    name: 'transit-wallet-account',
    async configureServer(server) {
      const { createWalletApi } = await import('./server/api.mjs')
      let api
      server.middlewares.use((req, res, next) => {
        if (!req.url?.startsWith('/api/')) return next()
        api ??= createWalletApi()
        void api(req, res)
      })
    },
  }],
})
