/**
 * Servidor do painel do portfólio.
 *
 * Guarda o token do GitHub e só deixa passar, para quem sabe a senha do painel,
 * as operações que o painel precisa neste repositório: ler a branch, criar
 * arquivos (blobs), montar árvores só dentro de src/data/ e public/uploads/,
 * criar commits e avançar a branch (sem forçar), e ver as publicações (Actions).
 */

interface Env {
  GITHUB_TOKEN: string
  PANEL_PASSWORD: string
  REPO: string
  BRANCH: string
  ALLOWED_ORIGINS: string
  /** Só para testes locais; em produção é a API do GitHub. */
  GITHUB_API?: string
}

const SESSION_DAYS = 30
const EDITABLE = [/^src\/data\/(projetos|perfil)\.json$/, /^public\/uploads\/[\w\-./]+$/]
const encoder = new TextEncoder()

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const origin = request.headers.get('Origin') ?? ''
    const allowed = env.ALLOWED_ORIGINS.split(',').map((o) => o.trim())
    const cors: Record<string, string> = allowed.includes(origin)
      ? {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type',
          'Access-Control-Max-Age': '86400',
          Vary: 'Origin',
        }
      : {}
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })

    const reply = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

    try {
      const url = new URL(request.url)

      if (url.pathname === '/login' && request.method === 'POST') {
        const { password } = (await request.json().catch(() => ({}))) as { password?: string }
        if (!password || !(await sameText(password, env.PANEL_PASSWORD))) {
          await new Promise((r) => setTimeout(r, 1200))
          return reply({ error: 'Senha incorreta.' }, 401)
        }
        const expires = Date.now() + SESSION_DAYS * 86400_000
        return reply({ token: `${expires}.${await sign(String(expires), env)}`, expires })
      }

      if (!(await validSession(request, env))) return reply({ error: 'Sessão expirada. Entre de novo.' }, 401)

      if (url.pathname === '/session') return reply({ ok: true, repo: env.REPO, branch: env.BRANCH })

      if (!url.pathname.startsWith('/gh/')) return reply({ error: 'Não encontrado.' }, 404)
      const route = url.pathname.slice(4)
      const repo = `repos/${env.REPO}/`
      if (!route.startsWith(repo)) return reply({ error: 'Repositório não permitido.' }, 403)
      const rest = route.slice(repo.length)
      const method = request.method
      const ref = `heads/${env.BRANCH}`

      let body: BodyInit | null = null
      if (method === 'GET' && (
        rest === `git/ref/${ref}` ||
        /^git\/(commits|trees|blobs)\/[0-9a-f]{40}$/.test(rest) ||
        rest === 'actions/runs'
      )) {
        // leitura liberada
      } else if (method === 'POST' && rest === 'git/blobs') {
        body = request.body // arquivo grande: repassa sem ler
      } else if (method === 'POST' && rest === 'git/trees') {
        const tree = (await request.json()) as { base_tree?: string; tree?: { path: string }[] }
        if (!tree.base_tree || !Array.isArray(tree.tree) || !tree.tree.every((e) => EDITABLE.some((p) => p.test(e.path) && !e.path.includes('..')))) {
          return reply({ error: 'Só dá para mudar o conteúdo e os arquivos enviados.' }, 403)
        }
        body = JSON.stringify(tree)
      } else if (method === 'POST' && rest === 'git/commits') {
        body = JSON.stringify(await request.json())
      } else if (method === 'PATCH' && rest === `git/refs/${ref}`) {
        const update = (await request.json()) as { sha?: string }
        body = JSON.stringify({ sha: update.sha, force: false })
      } else {
        return reply({ error: 'Operação não permitida.' }, 403)
      }

      const upstream = await fetch(`${env.GITHUB_API ?? 'https://api.github.com'}/${route}${url.search}`, {
        method,
        body,
        headers: {
          Authorization: `Bearer ${env.GITHUB_TOKEN}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
          'User-Agent': 'colombia-painel',
          'X-GitHub-Api-Version': '2022-11-28',
        },
      })
      return new Response(upstream.body, {
        status: upstream.status,
        headers: { ...cors, 'Content-Type': upstream.headers.get('Content-Type') ?? 'application/json' },
      })
    } catch (error) {
      return reply({ error: 'Erro no servidor do painel.', detail: String(error) }, 500)
    }
  },
}

async function key(env: Env) {
  const material = await crypto.subtle.digest('SHA-256', encoder.encode(`${env.GITHUB_TOKEN}\n${env.PANEL_PASSWORD}`))
  return crypto.subtle.importKey('raw', material, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
}

async function sign(text: string, env: Env) {
  const signature = await crypto.subtle.sign('HMAC', await key(env), encoder.encode(text))
  return btoa(String.fromCharCode(...new Uint8Array(signature))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function validSession(request: Request, env: Env) {
  const token = request.headers.get('Authorization')?.replace(/^Bearer /, '') ?? ''
  const [expires, signature] = token.split('.')
  if (!expires || !signature || Number(expires) < Date.now()) return false
  return sameText(signature, await sign(expires, env))
}

/** Comparação que não revela, pelo tempo, quantos caracteres batem. */
async function sameText(a: string, b: string) {
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest('SHA-256', encoder.encode(s))))
  const [u, v] = [new Uint8Array(x), new Uint8Array(y)]
  let diff = 0
  for (let i = 0; i < u.length; i++) diff |= u[i] ^ v[i]
  return diff === 0
}
