import fastify, { FastifyError, FastifyRequest } from 'fastify'
import cors from '@fastify/cors';
import HandleDownload from './src/HandleDownload.js'
import HandleConfirmDownload from "./src/HandleConfirmDownload.js"
import { SessionManager } from './src/utils/SessionManager.js';
import { SoundCloud } from './src/sites/SoundCloud/SoundCloudClient.js';
import { HeroHero } from './src/sites/HeroHero/HeroHeroClient.js';
import { ACCESS_KEY_HEADER, RejectIfUnauthorized } from './src/utils/AccessKey.js';
import { RateLimit } from './src/utils/RateLimit.js';
import { GetStreamStatuses } from './src/utils/StreamStatus.js';
import { ToolSuitePost, ToolSuitePreview } from './src/ToolSuitePanel.js';

/**
 * `request.ip` z X-Forwarded-For, ale jen od proxy na loopbacku / v Docker
 * síti (Caddy). `true` by věřilo komukoliv - přímé spojení by si hlavičkou
 * vymyslelo novou IP pro každý požadavek a obešlo rate limit.
 * Předpoklad: Caddy má `trusted_proxies` na rozsahy Cloudflare, jinak by
 * v hlavičce byla IP Cloudflare edge místo uživatele.
 */
const server = fastify({
  trustProxy: ['127.0.0.1', '::1', '172.16.0.0/12', '10.0.0.0/8'],
  // Největší legitimní tělo (odkaz + klíč, podepsaný panel Tool Suite) má pár
  // set bajtů. Výchozí 1 MiB by každým requestem nechal parsovat megabajt JSONu.
  bodyLimit: 16 * 1024,
})
await server.register(cors, {
  origin: '*',
  // bez explicitního povolení by prohlížeč access key v preflightu zařízl
  allowedHeaders: ['Content-Type', ACCESS_KEY_HEADER],
})

// až po CORS - i 429 musí nést CORS hlavičky, jinak ji prohlížeč nepřečte
server.addHook('onRequest', RateLimit)

/**
 * Tool Suite podepisuje HMAC z PŘESNÉHO těla requestu, takže se nestačí
 * spolehnout na naparsovaný objekt - `JSON.stringify` by mezery ani pořadí
 * klíčů neobnovil a podpis by nikdy neseděl. Parser proto vedle parsování
 * schová i původní text.
 */
server.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
  (request as typeof request & { rawBody?: string }).rawBody = body as string
  if (body === '') return done(null, undefined)
  try {
    done(null, JSON.parse(body as string))
  } catch {
    const err = new Error('Body is not valid JSON.') as FastifyError
    err.statusCode = 400
    done(err, undefined)
  }
})

// 5xx nesmí ven posílat interní hlášky (`x.startsWith is not a function` apod.)
server.setErrorHandler((error: FastifyError, request, reply) => {
  const status = error.statusCode ?? 500
  // Content-Type už může být nastavený na médium (video/mp4 apod.) z pipe,
  // co spadl. Bez přepnutí zpět na JSON serializer objekt odmítne a vyrobí
  // matoucí FST_ERR_REP_INVALID_PAYLOAD_TYPE místo naší chybové hlášky.
  reply.header('Content-Type', 'application/json; charset=utf-8')

  if (status < 500) return reply.code(status).send({ err: 'error.invalid_dl_req', msg: error.message })
  console.error(error)
  return reply.code(status).send({ err: 'error.internal', msg: 'Internal server error.' })
})

const Sesh = new SessionManager()
const Sound = new SoundCloud()
const Hero = new HeroHero()

const MODE = { type: 'string', enum: ['auto', 'video', 'audio'] } as const

/** metadata + sig */
server.post('/download', {
  schema: {
    body: {
      type: 'object',
      required: ['url', 'mode'],
      properties: {
        url: { type: 'string', maxLength: 2048 },
        mode: MODE,
        accessKey: { type: 'string', maxLength: 256 },
      },
    },
  },
}, HandleDownload)

const streamSchema = {
  schema: {
    body: {
      type: 'object',
      required: ['key', 'mode'],
      properties: {
        key: { type: 'string', maxLength: 128 },
        mode: MODE,
        quality: { type: 'string', maxLength: 64 },
        index: { type: 'integer', minimum: 0, maximum: 1000 },
        accessKey: { type: 'string', maxLength: 256 },
      },
    },
  },
}

/**
 * Výměna sigu, aby šlo dokoukat dlouhé video (sig platí hodinu). Nový dostane
 * jen ten, kdo předloží živý sig ze stejné IP a jen těsně před vypršením;
 * starý tím okamžitě umírá. U obsahu za bránou platí i invite kód.
 */
server.post('/renew', {
  schema: {
    body: {
      type: 'object',
      required: ['key'],
      properties: {
        key: { type: 'string', maxLength: 128 },
        accessKey: { type: 'string', maxLength: 256 },
      },
    },
  },
}, async (request, reply) => {
  const { key } = request.body as { key: string }

  const session = Sesh.getSession(key)
  if (!session) return reply.code(404).send({ err: 'error.invalid_sig' })

  const rejected = RejectIfUnauthorized(session.content, request, reply)
  if (rejected) return rejected

  const next = Sesh.renew(key, request.ip)
  if (!next) return reply.code(409).send({ err: 'error.sig_not_renewable' })

  return reply.send({ sig: next, expiresIn: Math.floor((Sesh.expiresIn(next) ?? 0) / 1000) })
})

/**
 * Co zrovna dělá stahování (kolik pruhů, co se naposledy stalo). Jedním
 * dotazem pro všechna běžící stahování, ať se web neptá zvlášť na každé.
 * Vrací jen to, co pod daným sigem opravdu běží - sig se uhodnout nedá.
 */
server.post('/stream-status', {
  schema: {
    body: {
      type: 'object',
      required: ['keys'],
      properties: {
        keys: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 128 } },
      },
    },
  },
}, async (request) => {
  const { keys } = request.body as { keys: string[] }
  return GetStreamStatuses(keys)
})

/** sig -> syrový buffer média */
server.post('/stream', streamSchema, HandleConfirmDownload)

/**
 * Panel a akce pro Tool Suite. Nemá invite bránu - chrání ho HMAC podpis
 * v SDK, neplatný podpis vrací holé 404.
 */
server.post('/api/tool-suite', async (request) => {
  const raw = (request as typeof request & { rawBody?: string }).rawBody ?? ''
  return ToolSuitePost(new Request('http://aura/api/tool-suite', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-ts-timestamp': String(request.headers['x-ts-timestamp'] ?? ''),
      'x-ts-signature': String(request.headers['x-ts-signature'] ?? ''),
    },
    body: raw,
  }))
})

/**
 * Lokální náhled správy (panel.html) bez Tool Suite - bez podpisu, proto jen
 * když je výslovně zapnutý v .env. Na serveru TOOL_SUITE_PREVIEW nenastavovat.
 */
if (process.env.TOOL_SUITE_PREVIEW === '1') {
  const preview = (request: FastifyRequest) => ToolSuitePreview(new Request('http://aura/tool-suite-preview', {
    method: request.method,
    ...(request.method === 'POST'
      ? { body: (request as typeof request & { rawBody?: string }).rawBody ?? String(request.body ?? '') }
      : {}),
  }))
  server.get('/tool-suite-preview', preview)
  server.post('/tool-suite-preview', preview)
  console.log('Náhled správy: http://localhost:8080/tool-suite-preview')
}

server.get('/status', async () => {
  return { 'status': 'ok' }
})

// v Dockeru HOST=0.0.0.0, jinak by web kontejner na API nedosáhl
server.listen({ port: 8080, host: process.env.HOST ?? 'localhost' }, (err, address) => {
  if (err) {
    console.error(err)
    process.exit(1)
  }
  console.log(`Server listening at ${address}`)
})

export {
  Sesh as SeshManager,
  Sound as SoundCloudCli,
  Hero as HeroHeroCli
}
