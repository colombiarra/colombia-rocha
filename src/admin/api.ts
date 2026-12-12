/*
 * Conversa com o servidor do painel (painel-servidor/), que repassa ao GitHub.
 * Publicar = um commit com os JSON de conteúdo + os arquivos enviados.
 */

/** Endereço do servidor do painel. Em desenvolvimento, VITE_PAINEL_URL pode apontar para outro. */
export const SERVER = (import.meta.env.VITE_PAINEL_URL as string | undefined) ?? 'https://colombia-painel.colombiafolio.workers.dev'
export const REPO = 'marianamarques01/colombia-rocha'
export const BRANCH = 'main'
export const SITE = 'https://marianamarques01.github.io/colombia-rocha'

const DATA = { projects: 'src/data/projetos.json', profile: 'src/data/perfil.json' } as const
const TOKEN_KEY = 'painel.token'

export class PanelError extends Error {
  constructor(message: string, readonly status = 0) { super(message) }
}

export const session = {
  get: () => {
    const raw = localStorage.getItem(TOKEN_KEY)
    if (!raw) return null
    const expires = Number(raw.split('.')[0])
    return expires > Date.now() ? raw : null
  },
  set: (token: string) => localStorage.setItem(TOKEN_KEY, token),
  clear: () => localStorage.removeItem(TOKEN_KEY),
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response
  try {
    response = await fetch(SERVER + path, {
      ...init,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.get() ?? ''}`, ...init.headers },
    })
  } catch {
    throw new PanelError('Sem conexão com o painel. Confira a internet e tente de novo.')
  }
  const data = await response.json().catch(() => ({}))
  if (response.status === 401) session.clear()
  if (!response.ok) throw new PanelError(data.error ?? data.message ?? `Erro ${response.status}`, response.status)
  return data as T
}

const gh = <T,>(path: string, init?: RequestInit) => call<T>(`/gh/repos/${REPO}/${path}`, init)

export async function login(password: string) {
  const { token } = await call<{ token: string }>('/login', { method: 'POST', body: JSON.stringify({ password }) })
  session.set(token)
}

export const checkSession = () => call<{ ok: true }>('/session')

type Tree = { tree: { path: string; sha: string; type: string }[] }

const decode = (base64: string) => new TextDecoder().decode(Uint8Array.from(atob(base64.replace(/\n/g, '')), (c) => c.charCodeAt(0)))

export type RawContent = { projects: Record<string, any>[]; profile: Record<string, any> }

async function head() {
  const ref = await gh<{ object: { sha: string } }>(`git/ref/heads/${BRANCH}`)
  const commit = await gh<{ tree: { sha: string } }>(`git/commits/${ref.object.sha}`)
  return { commit: ref.object.sha, tree: commit.tree.sha }
}

/** Lê os JSON de conteúdo como estão agora na branch. */
export async function loadContent(): Promise<{ content: RawContent; base: string }> {
  const { commit, tree } = await head()
  const files = await gh<Tree>(`git/trees/${tree}?recursive=1`)
  const read = async (path: string) => {
    const entry = files.tree.find((e) => e.path === path)
    if (!entry) throw new PanelError(`Arquivo ${path} não encontrado no repositório.`)
    const blob = await gh<{ content: string }>(`git/blobs/${entry.sha}`)
    return JSON.parse(decode(blob.content))
  }
  const [projects, profile] = await Promise.all([read(DATA.projects), read(DATA.profile)])
  return { content: { projects: projects.projects ?? [], profile }, base: commit }
}

/** Envia um arquivo ao GitHub (ainda sem publicar) e devolve o identificador dele. */
export function uploadBlob(file: Blob, onProgress: (fraction: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new PanelError('Não consegui ler o arquivo.'))
    reader.onload = () => {
      const base64 = String(reader.result).split(',')[1] ?? ''
      const body = new Blob(['{"encoding":"base64","content":"', base64, '"}'], { type: 'application/json' })
      const xhr = new XMLHttpRequest()
      xhr.open('POST', `${SERVER}/gh/repos/${REPO}/git/blobs`)
      xhr.setRequestHeader('Content-Type', 'application/json')
      xhr.setRequestHeader('Authorization', `Bearer ${session.get() ?? ''}`)
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total)
      xhr.onerror = () => reject(new PanelError('O envio falhou. Confira a internet e tente de novo.'))
      xhr.onload = () => {
        let data: any = {}
        try { data = JSON.parse(xhr.responseText) } catch { /* resposta vazia */ }
        if (xhr.status === 401) session.clear()
        if (xhr.status >= 200 && xhr.status < 300 && data.sha) resolve(data.sha)
        else reject(new PanelError(data.error ?? data.message ?? `O envio falhou (erro ${xhr.status}).`, xhr.status))
      }
      xhr.send(body)
    }
    reader.readAsDataURL(file)
  })
}

const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n'

/** Publica: um commit com o conteúdo e os arquivos novos (path no repositório → sha). */
export async function publish(content: RawContent, uploads: Record<string, string>, message: string) {
  const { commit, tree } = await head()
  const entries = [
    { path: DATA.projects, mode: '100644', type: 'blob', content: json({ projects: content.projects }) },
    { path: DATA.profile, mode: '100644', type: 'blob', content: json(content.profile) },
    ...Object.entries(uploads).map(([path, sha]) => ({ path, mode: '100644', type: 'blob', sha })),
  ]
  const newTree = await gh<{ sha: string }>('git/trees', { method: 'POST', body: JSON.stringify({ base_tree: tree, tree: entries }) })
  const newCommit = await gh<{ sha: string }>('git/commits', {
    method: 'POST',
    body: JSON.stringify({ message, tree: newTree.sha, parents: [commit] }),
  })
  await gh(`git/refs/heads/${BRANCH}`, { method: 'PATCH', body: JSON.stringify({ sha: newCommit.sha }) })
  return newCommit.sha
}

export type DeployState = 'waiting' | 'running' | 'done' | 'failed'

/** Situação da publicação no GitHub Pages para um commit. */
export async function deployState(sha: string): Promise<DeployState> {
  const { workflow_runs: runs } = await gh<{ workflow_runs: { head_sha: string; status: string; conclusion: string | null }[] }>(
    `actions/runs?branch=${BRANCH}&per_page=5`,
  )
  const run = runs.find((r) => r.head_sha === sha)
  if (!run) return 'waiting'
  if (run.status !== 'completed') return 'running'
  return run.conclusion === 'success' ? 'done' : 'failed'
}

/** Endereço para mostrar uma mídia no painel (antes ou depois de publicada). */
export function mediaUrl(path: string | undefined, local: Record<string, string>) {
  if (!path) return ''
  if (local[path]) return local[path]
  if (/^(https?:|blob:|data:)/.test(path)) return path
  return import.meta.env.DEV ? path : `https://raw.githubusercontent.com/${REPO}/${BRANCH}/public${path}`
}
