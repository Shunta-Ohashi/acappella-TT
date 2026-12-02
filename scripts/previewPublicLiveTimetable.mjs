import { createServer } from 'vite'
import { parseArgs } from 'node:util'
import { createPublicLiveFixture, publicLiveFixtureId } from '../tests/fixtures/publicLiveTimetable.mjs'
import { createLivePublicViewOwnerPreview } from '../tests/fixtures/livePublicViewOwnerPreview.mjs'

const host = '127.0.0.1'
const { values } = parseArgs({ options: { owner: { type: 'boolean' }, port: { type: 'string' } } })
const owner = values.owner ? createLivePublicViewOwnerPreview() : undefined
const port = values.port === undefined ? (owner ? 5182 : 5180) : Number(values.port)
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('--port には1〜65535の整数を指定してください。')
}
const origin = `http://${host}:${port}`
process.env.VITE_CLOUD_REQUIRED = 'false'
process.env.VITE_SUPABASE_URL = origin
process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_local_public_live_fixture'

const server = await createServer({
  envDir: false,
  ...(values.port !== undefined
    ? { cacheDir: `node_modules/.vite-public-live-${port}` }
    : owner ? { cacheDir: 'node_modules/.vite-public-view-owner' } : {}),
  server: { host, port, strictPort: true, ws: false },
  plugins: [{
    name: 'public-live-fixture',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const { pathname } = new URL(request.url, origin)
        if (owner && pathname === owner.entryUrl) {
          response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
          response.end(owner.html)
          return
        }
        const reply = (status, value) => {
          response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          response.end(JSON.stringify(value))
        }
        const rpcPrefix = '/rest/v1/rpc/'
        if (owner && request.method === 'GET' && /^\/(auth|rest)\/v1\//.test(pathname)) {
          reply(...owner.get(pathname, request.headers))
          return
        }
        if (request.method !== 'POST' || !pathname.startsWith(rpcPrefix)) return next()
        const name = pathname.slice(rpcPrefix.length)
        if (!owner && name !== 'load_live_timetable_public') return next()
        request.setEncoding('utf8')
        let body = ''
        request.on('data', chunk => {
          body += chunk
          if (body.length > 1024) request.destroy()
        })
        request.on('end', () => {
          try {
            const input = JSON.parse(body)
            if (owner) reply(...owner.rpc(name, input, request.headers))
            else reply(200, input?.p_public_id === publicLiveFixtureId ? createPublicLiveFixture() : null)
          } catch {
            response.writeHead(400).end()
          }
        })
      })
    },
  }],
})
await server.listen()
console.log(owner
  ? `Owner公開管理 合成デモ  ${origin}${owner.entryUrl}`
  : `公開Live TT 合成デモ  ${origin}/?view=live#${publicLiveFixtureId}`)
