import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  checkSession, deployState, loadContent, login, mediaUrl, PanelError, publish, session, SITE, uploadBlob,
  type RawContent,
} from './api'
import { MAX_FILE_MB, MAX_VIDEO_MB, prepareImage, safeName, stamp, videoPoster, extension } from './media'
import { slugify } from '../content'

type Raw = Record<string, any>
type Job = { id: number; name: string; progress: number; error?: string }
type View = { tab: 'projects' } | { tab: 'project'; index: number } | { tab: 'profile' }
type Publishing =
  | { state: 'idle' }
  | { state: 'saving' }
  | { state: 'deploying'; sha: string; since: number }
  | { state: 'done' }
  | { state: 'failed'; message: string }

type Uploader = (file: File, folder: string) => Promise<{ path: string; kind: 'image' | 'video' | 'file'; poster?: string }>

const DRAFT_KEY = 'painel.rascunho'
const COLORS = ['#5256a8', '#242a49', '#d46a4c', '#1b8fd6', '#e0a108', '#2f7d5b', '#a23e5f', '#0e0d15']

/* ================================================================ app */

export function App() {
  const [phase, setPhase] = useState<'checking' | 'login' | 'loading' | 'ready' | 'error'>('checking')
  const [problem, setProblem] = useState('')
  const [content, setContent] = useState<RawContent | null>(null)
  const [saved, setSaved] = useState('')
  const [uploads, setUploads] = useState<Record<string, string>>({})
  const [previews, setPreviews] = useState<Record<string, string>>({})
  const [jobs, setJobs] = useState<Job[]>([])
  const [view, setView] = useState<View>({ tab: 'projects' })
  const [publishing, setPublishing] = useState<Publishing>({ state: 'idle' })
  const [restored, setRestored] = useState(false)

  const dirty = !!content && (JSON.stringify(content) !== saved || Object.keys(uploads).length > 0)
  const busy = jobs.some((j) => j.progress < 1 && !j.error)

  const start = useCallback(async () => {
    setPhase('loading')
    try {
      const { content: fresh } = await loadContent()
      const snapshot = JSON.stringify(fresh)
      const draft = readDraft()
      if (draft && JSON.stringify(draft.content) !== snapshot) {
        setContent(draft.content)
        setUploads(draft.uploads)
        setRestored(true)
      } else {
        setContent(fresh)
        clearDraft()
      }
      setSaved(snapshot)
      setPhase('ready')
    } catch (error) {
      if (error instanceof PanelError && error.status === 401) return setPhase('login')
      setProblem(error instanceof Error ? error.message : String(error))
      setPhase('error')
    }
  }, [])

  useEffect(() => {
    if (!session.get()) return setPhase('login')
    checkSession().then(start, () => setPhase('login'))
  }, [start])

  // Guarda o trabalho em andamento no navegador, para não perder nada se a aba fechar.
  useEffect(() => {
    if (!content || phase !== 'ready') return
    if (dirty) localStorage.setItem(DRAFT_KEY, JSON.stringify({ content, uploads }))
    else clearDraft()
  }, [content, uploads, dirty, phase])

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (busy || publishing.state === 'saving') e.preventDefault() }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [busy, publishing.state])

  useEffect(() => { window.scrollTo(0, 0) }, [view])

  // Acompanha a publicação no GitHub Pages.
  useEffect(() => {
    if (publishing.state !== 'deploying') return
    const timer = setInterval(async () => {
      try {
        const state = await deployState(publishing.sha)
        if (state === 'done') setPublishing({ state: 'done' })
        else if (state === 'failed') setPublishing({ state: 'failed', message: 'A publicação do site falhou. Suas alterações estão salvas; avise a Mariana.' })
        else if (Date.now() - publishing.since > 8 * 60_000) setPublishing({ state: 'done' })
      } catch { /* tenta de novo no próximo ciclo */ }
    }, 8000)
    return () => clearInterval(timer)
  }, [publishing])

  const upload: Uploader = useCallback(async (file, folder) => {
    const id = Date.now() + Math.random()
    const isImage = file.type.startsWith('image/')
    const isVideo = file.type.startsWith('video/')
    const limit = isVideo ? MAX_VIDEO_MB : MAX_FILE_MB
    const setJob = (patch: Partial<Job>) => setJobs((all) => all.map((j) => (j.id === id ? { ...j, ...patch } : j)))
    setJobs((all) => [...all, { id, name: file.name, progress: 0 }])
    try {
      if (!isImage && file.size > limit * 1024 * 1024) {
        throw new Error(isVideo
          ? `Vídeo grande demais (${Math.round(file.size / 1048576)} MB; o limite é ${limit} MB). Exporte menor ou use um link do YouTube/Vimeo.`
          : `Arquivo grande demais (limite de ${limit} MB).`)
      }
      const base = `/uploads/${folder}/${stamp()}-${safeName(file.name)}`
      const prepared = isImage ? await prepareImage(file) : { blob: file, ext: extension(file.name) || (isVideo ? 'mp4' : 'pdf') }
      const path = `${base}.${prepared.ext}`
      let poster: string | undefined
      let posterBlob: Blob | null = null
      if (isVideo) posterBlob = await videoPoster(file)
      const total = prepared.blob.size + (posterBlob?.size ?? 0)
      const sha = await uploadBlob(prepared.blob, (f) => setJob({ progress: Math.min(0.99, (f * prepared.blob.size) / total) }))
      const added: Record<string, string> = { [`public${path}`]: sha }
      const shown: Record<string, string> = { [path]: URL.createObjectURL(prepared.blob) }
      if (posterBlob) {
        poster = `${base}-capa.webp`
        added[`public${poster}`] = await uploadBlob(posterBlob, () => {})
        shown[poster] = URL.createObjectURL(posterBlob)
      }
      setUploads((all) => ({ ...all, ...added }))
      setPreviews((all) => ({ ...all, ...shown }))
      setJob({ progress: 1 })
      setTimeout(() => setJobs((all) => all.filter((j) => j.id !== id)), 2500)
      return { path, kind: isImage ? 'image' : isVideo ? 'video' : 'file', poster }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setJob({ error: message })
      if (error instanceof PanelError && error.status === 401) setPhase('login')
      throw error
    }
  }, [])

  async function doPublish() {
    if (!content) return
    const projects = content.projects.map((p): Raw => ({ ...p, title: (p.title ?? '').trim() || 'Sem título' }))
    // Dá a cada projeto um endereço fixo, para o link não mudar se o título mudar depois.
    const used = new Set<string>()
    for (const p of projects) {
      let slug = slugify(p.slug || p.title) || 'projeto'
      for (let n = 2; used.has(slug); n++) slug = `${slugify(p.slug || p.title)}-${n}`
      used.add(slug)
      p.slug = slug
    }
    const final: RawContent = { ...content, projects }
    // Só leva os arquivos que ainda estão em uso.
    const text = JSON.stringify(final)
    const inUse = Object.fromEntries(Object.entries(uploads).filter(([path]) => text.includes(`"${path.slice('public'.length)}"`)))
    setPublishing({ state: 'saving' })
    try {
      const sha = await publish(final, inUse, 'Painel: atualiza o conteúdo do portfólio')
      setContent(final)
      setSaved(JSON.stringify(final))
      setUploads({})
      setRestored(false)
      clearDraft()
      setPublishing({ state: 'deploying', sha, since: Date.now() })
    } catch (error) {
      if (error instanceof PanelError && error.status === 401) return setPhase('login')
      setPublishing({ state: 'failed', message: error instanceof Error ? error.message : String(error) })
    }
  }

  function discard() {
    if (!confirm('Desfazer todas as alterações que ainda não foram publicadas?')) return
    setContent(JSON.parse(saved))
    setUploads({})
    setRestored(false)
    clearDraft()
    setView({ tab: 'projects' })
  }

  if (phase === 'checking' || phase === 'loading') return <Splash text="Abrindo o painel…" />
  if (phase === 'login') return <Login onDone={start} />
  if (phase === 'error' || !content) {
    return (
      <Splash text={problem || 'Algo deu errado.'}>
        <button className="btn primary" onClick={start}>Tentar de novo</button>
      </Splash>
    )
  }

  const setProjects = (projects: Raw[]) => setContent((c) => c && { ...c, projects })
  type Patch = Raw | ((current: Raw) => Raw)
  const resolve = (current: Raw, patch: Patch) => ({ ...current, ...(typeof patch === 'function' ? patch(current) : patch) })
  const patchProject = (index: number) => (patch: Patch) =>
    setContent((c) => c && { ...c, projects: c.projects.map((p, i) => (i === index ? resolve(p, patch) : p)) })
  const patchProfile = (patch: Patch) => setContent((c) => c && { ...c, profile: resolve(c.profile, patch) })

  return (
    <div className="panel">
      <header className="topbar">
        <a className="brand" href="./" onClick={(e) => { e.preventDefault(); setView({ tab: 'projects' }) }}>
          <span className="brand-name">{content.profile.shortName || 'COLOMBIA'}</span>
          <span className="brand-sub">painel</span>
        </a>
        <nav className="tabs">
          <button aria-pressed={view.tab !== 'profile'} onClick={() => setView({ tab: 'projects' })}>Projetos</button>
          <button aria-pressed={view.tab === 'profile'} onClick={() => setView({ tab: 'profile' })}>Sobre mim</button>
        </nav>
        <div className="topbar-end">
          <a className="link" href={SITE + '/'} target="_blank" rel="noreferrer">Ver site ↗</a>
          <button className="link" onClick={() => { session.clear(); setPhase('login') }}>Sair</button>
        </div>
      </header>

      {restored && dirty && (
        <div className="notice">
          Recuperei alterações que você tinha feito e ainda não tinha publicado.
          <button className="link" onClick={discard}>Descartar</button>
        </div>
      )}

      <main className="content">
        {view.tab === 'projects' && (
          <ProjectList
            projects={content.projects}
            previews={previews}
            onChange={setProjects}
            onOpen={(index) => setView({ tab: 'project', index })}
          />
        )}
        {view.tab === 'project' && content.projects[view.index] && (
          <ProjectEditor
            key={view.index}
            project={content.projects[view.index]}
            number={view.index + 1}
            previews={previews}
            upload={upload}
            onChange={patchProject(view.index)}
            onBack={() => setView({ tab: 'projects' })}
            onDelete={() => {
              setProjects(content.projects.filter((_, i) => i !== view.index))
              setView({ tab: 'projects' })
            }}
          />
        )}
        {view.tab === 'profile' && (
          <ProfileEditor profile={content.profile} previews={previews} upload={upload} onChange={patchProfile} />
        )}
      </main>

      <Jobs jobs={jobs} onDismiss={(id) => setJobs((all) => all.filter((j) => j.id !== id))} />
      <PublishBar
        dirty={dirty}
        busy={busy}
        publishing={publishing}
        onPublish={doPublish}
        onDiscard={discard}
        onClose={() => setPublishing({ state: 'idle' })}
      />
    </div>
  )
}

function readDraft(): { content: RawContent; uploads: Record<string, string> } | null {
  try {
    const draft = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? 'null')
    return draft?.content?.projects ? draft : null
  } catch {
    return null
  }
}
const clearDraft = () => localStorage.removeItem(DRAFT_KEY)

/* ================================================================ telas simples */

function Splash({ text, children }: { text: string; children?: ReactNode }) {
  return (
    <div className="splash">
      <p>{text}</p>
      {children}
    </div>
  )
}

function Login({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  return (
    <div className="splash">
      <form
        className="login card"
        onSubmit={async (e) => {
          e.preventDefault()
          setSending(true)
          setError('')
          try {
            await login(password)
            onDone()
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err))
          } finally {
            setSending(false)
          }
        }}
      >
        <h1>Painel do portfólio</h1>
        <p className="muted">Digite a senha para editar seus projetos.</p>
        <label className="field">
          <span className="field-label">Senha</span>
          <input type="password" autoComplete="current-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error && <p className="error">{error}</p>}
        <button className="btn primary wide" disabled={!password || sending}>{sending ? 'Entrando…' : 'Entrar'}</button>
      </form>
    </div>
  )
}

/* ================================================================ lista de projetos */

function ProjectList({ projects, previews, onChange, onOpen }: {
  projects: Raw[]
  previews: Record<string, string>
  onChange: (projects: Raw[]) => void
  onOpen: (index: number) => void
}) {
  const [dragging, setDragging] = useState<number | null>(null)
  const move = (from: number, to: number) => {
    if (to < 0 || to >= projects.length || from === to) return
    const next = [...projects]
    const [item] = next.splice(from, 1)
    next.splice(to, 0, item)
    onChange(next)
  }
  return (
    <section>
      <div className="section-head">
        <div>
          <h1>Projetos</h1>
          <p className="muted">A ordem aqui é a ordem dos discos no site. Arraste ou use as setas para mudar.</p>
        </div>
        <button
          className="btn primary"
          onClick={() => {
            onChange([...projects, {
              title: '', slug: '', category: '',
              cover: { kind: 'color', color: COLORS[projects.length % COLORS.length] },
              process: [], credits: [],
            }])
            onOpen(projects.length)
          }}
        >
          + Novo projeto
        </button>
      </div>
      <ol className="grid">
        {projects.map((p, i) => (
          <li
            key={i}
            className={`project-card${dragging === i ? ' dragging' : ''}`}
            draggable
            onDragStart={() => setDragging(i)}
            onDragEnd={() => setDragging(null)}
            onDragOver={(e) => { e.preventDefault(); if (dragging !== null && dragging !== i) { move(dragging, i); setDragging(i) } }}
          >
            <button className="card-open" onClick={() => onOpen(i)}>
              <Disc cover={p.cover} previews={previews} />
              <span className="card-number">{String(i + 1).padStart(2, '0')}</span>
              <span className="card-title">{p.title || 'Novo projeto'}</span>
              <span className="card-meta">{p.category || 'sem categoria'}{p.demo ? ' · exemplo' : ''}</span>
            </button>
            <div className="card-actions">
              <button className="icon" aria-label="Mover para antes" disabled={i === 0} onClick={() => move(i, i - 1)}>←</button>
              <button className="btn small" onClick={() => onOpen(i)}>Editar</button>
              <button className="icon" aria-label="Mover para depois" disabled={i === projects.length - 1} onClick={() => move(i, i + 1)}>→</button>
            </div>
          </li>
        ))}
      </ol>
    </section>
  )
}

function Disc({ cover, previews }: { cover?: Raw; previews: Record<string, string> }) {
  const image = cover?.kind === 'image' && cover.src ? mediaUrl(cover.src, previews) : ''
  return (
    <span className="disc" style={{ background: image ? `center / cover url("${image}")` : cover?.color || '#5256a8' }}>
      <span className="disc-hole" />
    </span>
  )
}

/* ================================================================ editor de projeto */

function ProjectEditor({ project, number, previews, upload, onChange, onBack, onDelete }: {
  project: Raw
  number: number
  previews: Record<string, string>
  upload: Uploader
  onChange: (patch: Raw | ((current: Raw) => Raw)) => void
  onBack: () => void
  onDelete: () => void
}) {
  const set = onChange
  const folder = slugify(project.slug || project.title || '') || 'projeto'
  const cover = project.cover ?? { kind: 'color', color: COLORS[0] }
  const final: Raw | undefined = project.final ?? undefined
  const process: Raw[] = project.process ?? []
  const credits: Raw[] = project.credits ?? []

  return (
    <section className="editor">
      <button className="link back" onClick={onBack}>← Todos os projetos</button>
      <h1>
        <span className="muted">Nº {String(number).padStart(2, '0')}</span> {project.title || 'Novo projeto'}
      </h1>

      <Card title="O básico">
        <div className="row">
          <Text label="Título" value={project.title} autoFocus={!project.title} onChange={(title) => set({ title })} />
          <Text label="Categoria" hint="Ex.: Animação 3D, Motion design" value={project.category} onChange={(category) => set({ category })} />
        </div>
        <div className="row">
          <Text label="Ano" value={project.year} onChange={(year) => set({ year })} />
          <Text label="O que eu fiz" hint="Ex.: direção de arte e animação" value={project.role} onChange={(role) => set({ role })} />
        </div>
        <Parsed
          label="Ferramentas"
          hint="Separe por vírgula. Ex.: Blender, After Effects"
          value={project.tools ?? []}
          format={(v) => v.join(', ')}
          parse={(t) => t.split(',').map((s) => s.trim()).filter(Boolean)}
          onChange={(tools) => set({ tools })}
        />
        <Parsed
          label="Texto sobre o projeto"
          hint="Deixe uma linha em branco entre um parágrafo e outro."
          multiline
          value={project.summary ?? []}
          format={(v) => v.join('\n\n')}
          parse={(t) => t.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean)}
          onChange={(summary) => set({ summary })}
        />
      </Card>

      <Card title="Capa do disco" hint="Uma foto quadrada fica melhor (no mínimo 1200 × 1200 px). Ou escolha uma cor.">
        <Choice
          value={cover.kind}
          options={[['image', 'Foto'], ['color', 'Cor']]}
          onChange={(kind) => set({ cover: kind === 'image' ? { kind, src: '', alt: '', ink: 'light' } : { kind, color: COLORS[0] } })}
        />
        {cover.kind === 'image' ? (
          <>
            <MediaSlot
              accept="image/*"
              media={cover}
              previews={previews}
              upload={upload}
              folder={folder}
              onChange={(m) => set((p) => ({ cover: { ...p.cover, src: m?.src ?? '' } }))}
            />
            <Text label="Descrição da foto" hint="Opcional. Ajuda quem usa leitor de tela." value={cover.alt} onChange={(alt) => set({ cover: { ...cover, alt } })} />
          </>
        ) : (
          <label className="field color-field">
            <span className="field-label">Cor</span>
            <input type="color" value={cover.color || '#5256a8'} onChange={(e) => set({ cover: { ...cover, color: e.target.value } })} />
            <code>{cover.color}</code>
          </label>
        )}
        <div className="field">
          <span className="field-label">Cor do texto impresso no disco</span>
          <Choice
            value={cover.ink ?? ''}
            options={cover.kind === 'image' ? [['light', 'Claro'], ['dark', 'Escuro']] : [['', 'Automático'], ['light', 'Claro'], ['dark', 'Escuro']]}
            onChange={(ink) => set({ cover: { ...cover, ink: ink || undefined } })}
          />
        </div>
      </Card>

      <Card title="Destaque" hint="A peça principal, que aparece grande no topo da página do projeto.">
        <Choice
          value={final?.kind ?? ''}
          options={[['', 'Nenhum'], ['image', 'Foto'], ['video', 'Vídeo (arquivo)'], ['embed', 'YouTube ou Vimeo']]}
          onChange={(kind) => set({ final: kind ? { kind, src: '' } : undefined })}
        />
        {final?.kind === 'image' && (
          <MediaSlot accept="image/*" media={final} previews={previews} upload={upload} folder={folder}
            onChange={(m) => set((p) => ({ final: m ? { ...p.final, ...m, kind: 'image' } : { kind: 'image', src: '' } }))} />
        )}
        {final?.kind === 'video' && (
          <MediaSlot accept="video/*" media={final} previews={previews} upload={upload} folder={folder}
            onChange={(m) => set((p) => ({ final: m ? { ...p.final, ...m, kind: 'video' } : { kind: 'video', src: '' } }))} />
        )}
        {final?.kind === 'embed' && (
          <Text label="Link do vídeo" hint="Cole o link do YouTube ou do Vimeo, do jeito que aparece no navegador." value={final.src}
            onChange={(src) => set({ final: { ...final, src } })} />
        )}
        {final?.kind && (
          <Text label="Legenda" hint="Opcional." value={final.caption} onChange={(caption) => set({ final: { ...final, caption } })} />
        )}
      </Card>

      <Card title="Processo" hint="Esboços, testes, bastidores. Arraste várias fotos ou vídeos de uma vez.">
        <ProcessGrid items={process} previews={previews} onChange={(items) => set({ process: items })} />
        <DropZone
          accept="image/*,video/*"
          multiple
          label="Arraste fotos ou vídeos aqui, ou clique para escolher"
          onFiles={async (files) => {
            const added: Raw[] = []
            for (const file of files) {
              try {
                const m = await upload(file, folder)
                added.push(m.kind === 'video'
                  ? { kind: 'video', src: m.path, poster: m.poster, caption: '' }
                  : { kind: 'image', src: m.path, alt: '', caption: '' })
              } catch { /* o erro aparece no aviso de envio */ }
            }
            if (added.length) set((p) => ({ process: [...(p.process ?? []), ...added] }))
          }}
        />
        <button className="btn small" onClick={() => set({ process: [...process, { kind: 'embed', src: '', caption: '' }] })}>
          + Link do YouTube/Vimeo
        </button>
      </Card>

      <Card title="Créditos" hint="Quem mais participou.">
        {credits.map((c, i) => (
          <div className="row credit" key={i}>
            <Text label="Função" value={c.role} onChange={(role) => set({ credits: credits.map((x, j) => (j === i ? { ...x, role } : x)) })} />
            <Text label="Nome" value={c.name} onChange={(name) => set({ credits: credits.map((x, j) => (j === i ? { ...x, name } : x)) })} />
            <button className="icon remove" aria-label="Remover crédito" onClick={() => set({ credits: credits.filter((_, j) => j !== i) })}>✕</button>
          </div>
        ))}
        <button className="btn small" onClick={() => set({ credits: [...credits, { role: '', name: '' }] })}>+ Crédito</button>
      </Card>

      <details className="card more">
        <summary>Mais opções</summary>
        <Text label="Endereço da página" hint={`O link fica …/projetos/${slugify(project.slug || project.title || '') || 'endereco'}/. Vazio = criado a partir do título. Evite mudar depois de divulgar.`}
          value={project.slug} onChange={(slug) => set({ slug })} />
        <label className="field color-field">
          <span className="field-label">Cor de destaque da página</span>
          <input type="color" value={project.accent || cover.color || '#e0a108'} onChange={(e) => set({ accent: e.target.value })} />
          {project.accent ? <button className="link" onClick={() => set({ accent: undefined })}>usar a cor da capa</button> : <span className="muted">usando a cor da capa</span>}
        </label>
        <Text label="Aviso de material provisório" hint="Ex.: imagem em baixa resolução. Vazio = sem aviso." multiline value={project.provisional}
          onChange={(provisional) => set({ provisional })} />
        <label className="check">
          <input type="checkbox" checked={!!project.demo} onChange={(e) => set({ demo: e.target.checked || undefined })} />
          Projeto de exemplo (mostra o selo DEMO)
        </label>
      </details>

      <div className="danger">
        <button className="btn danger" onClick={() => { if (confirm(`Excluir o projeto “${project.title}”? Ele some do site quando você publicar.`)) onDelete() }}>
          Excluir projeto
        </button>
      </div>
    </section>
  )
}

function ProcessGrid({ items, previews, onChange }: { items: Raw[]; previews: Record<string, string>; onChange: (items: Raw[]) => void }) {
  const move = (from: number, to: number) => {
    if (to < 0 || to >= items.length) return
    const next = [...items]
    const [item] = next.splice(from, 1)
    next.splice(to, 0, item)
    onChange(next)
  }
  if (!items.length) return null
  return (
    <ol className="process">
      {items.map((item, i) => (
        <li key={i}>
          <div className="thumb">
            {item.kind === 'image' && item.src && <img src={mediaUrl(item.src, previews)} alt="" />}
            {item.kind === 'video' && (item.poster
              ? <img src={mediaUrl(item.poster, previews)} alt="" />
              : <span className="thumb-label">vídeo</span>)}
            {item.kind === 'video' && <span className="badge">▶ vídeo</span>}
            {item.kind === 'embed' && <span className="thumb-label">YouTube / Vimeo</span>}
            <span className="badge number">P.{String(i + 1).padStart(2, '0')}</span>
          </div>
          {item.kind === 'embed' && (
            <input className="compact" placeholder="Cole o link do vídeo" value={item.src ?? ''}
              onChange={(e) => onChange(items.map((x, j) => (j === i ? { ...x, src: e.target.value } : x)))} />
          )}
          <input className="compact" placeholder="Legenda (opcional)" value={item.caption ?? ''}
            onChange={(e) => onChange(items.map((x, j) => (j === i ? { ...x, caption: e.target.value } : x)))} />
          <div className="card-actions">
            <button className="icon" aria-label="Mover para antes" disabled={i === 0} onClick={() => move(i, i - 1)}>←</button>
            <button className="icon remove" aria-label="Remover" onClick={() => onChange(items.filter((_, j) => j !== i))}>✕</button>
            <button className="icon" aria-label="Mover para depois" disabled={i === items.length - 1} onClick={() => move(i, i + 1)}>→</button>
          </div>
        </li>
      ))}
    </ol>
  )
}

/* ================================================================ sobre mim */

function ProfileEditor({ profile, previews, upload, onChange }: {
  profile: Raw
  previews: Record<string, string>
  upload: Uploader
  onChange: (patch: Raw | ((current: Raw) => Raw)) => void
}) {
  const set = onChange
  const education: Raw[] = profile.education ?? []
  const software: Raw[] = profile.software ?? []
  const comma = { format: (v: string[]) => v.join(', '), parse: (t: string) => t.split(',').map((s) => s.trim()).filter(Boolean) }
  const lines = { format: (v: string[]) => v.join('\n'), parse: (t: string) => t.split('\n').map((s) => s.trim()).filter(Boolean) }
  const paragraphs = { format: (v: string[]) => v.join('\n\n'), parse: (t: string) => t.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean) }

  return (
    <section className="editor">
      <h1>Sobre mim</h1>

      <Card title="Apresentação">
        <Text label="Frase da página inicial" multiline value={profile.intro} onChange={(intro) => set({ intro })} />
        <Parsed label="Bio (página Sobre)" hint="Deixe uma linha em branco entre um parágrafo e outro." multiline value={profile.bio ?? []} {...paragraphs} onChange={(bio) => set({ bio })} />
        <Parsed label="Palavras em destaque na bio" hint="Separe por vírgula. Precisam aparecer iguaizinhas no primeiro parágrafo." value={profile.highlights ?? []} {...comma} onChange={(highlights) => set({ highlights })} />
        <Parsed label="Palavras que se alternam no subtítulo da home" hint="Separe por vírgula. A primeira é a que fica parada." value={profile.roles ?? []} {...comma} onChange={(roles) => set({ roles })} />
      </Card>

      <Card title="Fotos da página Sobre" hint="As duas fotos ao lado do texto de apresentação.">
        {([['small', 'Foto pequena (à esquerda)'], ['large', 'Foto grande (à direita)']] as const).map(([key, label]) => {
          const current: Raw | undefined = profile.aboutPhotos?.[key]
          const setAlt = (alt: string) => set((p) => ({ aboutPhotos: { ...p.aboutPhotos, [key]: { ...p.aboutPhotos?.[key], alt } } }))
          return (
            <div className="field" key={key}>
              <span className="field-label">{label}</span>
              <MediaSlot accept="image/*" media={current?.src ? { kind: 'image', src: current.src } : undefined}
                previews={previews} upload={upload} folder="perfil"
                onChange={(m) => set((p) => ({ aboutPhotos: { ...p.aboutPhotos, [key]: m ? { alt: '', src: m.src } : undefined } }))} />
              {current?.src && (
                <Text label="Descrição da foto" hint="Para quem usa leitor de tela. Ex.: Retrato meu com luz vermelha." value={current.alt}
                  onChange={setAlt} />
              )}
            </div>
          )
        })}
      </Card>

      <Card title="Contato">
        <div className="row">
          <Text label="E-mail" type="email" value={profile.email} onChange={(email) => set({ email })} />
          <Text label="Instagram" hint="Sem o @" value={profile.instagram} onChange={(instagram) => set({ instagram: instagram.replace(/^@/, '') })} />
        </div>
        <div className="row">
          <Text label="WhatsApp" hint="Com DDD, ex.: 31 99999-9999. Vazio = não aparece." value={profile.whatsapp}
            onChange={(whatsapp) => set({ whatsapp })} />
          <Text label="Cidade" value={profile.location} onChange={(location) => set({ location })} />
        </div>
        <div className="field">
          <span className="field-label">Currículo em PDF</span>
          {profile.cv ? (
            <p className="file-line">
              <a href={mediaUrl(profile.cv, previews)} target="_blank" rel="noreferrer">{profile.cv.split('/').pop()}</a>
              <button className="link" onClick={() => set({ cv: '' })}>remover</button>
            </p>
          ) : (
            <DropZone accept="application/pdf" label="Arraste o PDF aqui, ou clique para escolher" onFiles={async ([file]) => {
              try { const { path } = await upload(file, 'perfil'); set({ cv: path }) } catch { /* aviso de envio mostra o erro */ }
            }} />
          )}
        </div>
      </Card>

      <Card title="Formação">
        {education.map((e, i) => (
          <div className="row credit" key={i}>
            <Text label="Curso" value={e.course} onChange={(course) => set({ education: education.map((x, j) => (j === i ? { ...x, course } : x)) })} />
            <Text label="Onde" value={e.school} onChange={(school) => set({ education: education.map((x, j) => (j === i ? { ...x, school } : x)) })} />
            <Text label="Situação" hint="Ex.: em curso" value={e.status} onChange={(status) => set({ education: education.map((x, j) => (j === i ? { ...x, status } : x)) })} />
            <button className="icon remove" aria-label="Remover curso" onClick={() => set({ education: education.filter((_, j) => j !== i) })}>✕</button>
          </div>
        ))}
        <button className="btn small" onClick={() => set({ education: [...education, { course: '', school: '', status: '' }] })}>+ Curso</button>
      </Card>

      <Card title="Habilidades">
        <Parsed label="Uma por linha" multiline value={profile.skills ?? []} {...lines} onChange={(skills) => set({ skills })} />
      </Card>

      <Card title="Programas">
        {software.map((g, i) => (
          <div className="row credit" key={i}>
            <Text label="Grupo" value={g.group} onChange={(group) => set({ software: software.map((x, j) => (j === i ? { ...x, group } : x)) })} />
            <Parsed label="Programas" hint="Separe por vírgula" value={g.items ?? []} {...comma}
              onChange={(items) => set({ software: software.map((x, j) => (j === i ? { ...x, items } : x)) })} />
            <button className="icon remove" aria-label="Remover grupo" onClick={() => set({ software: software.filter((_, j) => j !== i) })}>✕</button>
          </div>
        ))}
        <button className="btn small" onClick={() => set({ software: [...software, { group: '', items: [] }] })}>+ Grupo</button>
      </Card>

      <details className="card more">
        <summary>Mais opções</summary>
        <div className="row">
          <Text label="Nome" value={profile.name} onChange={(name) => set({ name })} />
          <Text label="Assinatura curta" hint="Usada na versão Noite (COL★MBIA)" value={profile.shortName} onChange={(shortName) => set({ shortName })} />
        </div>
        <Text label="Subtítulo" value={profile.subtitle} onChange={(subtitle) => set({ subtitle })} />
      </details>
    </section>
  )
}

/* ================================================================ peças de formulário */

function Card({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="card">
      <h2>{title}</h2>
      {hint && <p className="muted card-hint">{hint}</p>}
      {children}
    </div>
  )
}

function Text({ label, hint, value, onChange, multiline, type = 'text', autoFocus }: {
  autoFocus?: boolean
  label: string
  hint?: string
  value?: string | null
  onChange: (value: string) => void
  multiline?: boolean
  type?: string
}) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {multiline
        ? <textarea rows={3} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />
        : <input type={type} autoFocus={autoFocus} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  )
}

/** Campo de texto que vira lista (vírgulas, linhas ou parágrafos) sem atrapalhar a digitação. */
function Parsed({ label, hint, value, format, parse, onChange, multiline }: {
  label: string
  hint?: string
  value: string[]
  format: (value: string[]) => string
  parse: (text: string) => string[]
  onChange: (value: string[]) => void
  multiline?: boolean
}) {
  const [text, setText] = useState(() => format(value))
  const outside = JSON.stringify(value)
  useEffect(() => {
    if (JSON.stringify(parse(text)) !== outside) setText(format(value))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outside])
  const change = (t: string) => { setText(t); onChange(parse(t)) }
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {multiline
        ? <textarea rows={Math.max(3, Math.min(12, text.split('\n').length + 1))} value={text} onChange={(e) => change(e.target.value)} />
        : <input value={text} onChange={(e) => change(e.target.value)} />}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  )
}

function Choice({ value, options, onChange }: { value: string; options: [string, string][]; onChange: (value: string) => void }) {
  return (
    <div className="choice" role="radiogroup">
      {options.map(([v, label]) => (
        <button key={v} role="radio" aria-checked={value === v} className={value === v ? 'on' : ''} onClick={() => onChange(v)}>
          {label}
        </button>
      ))}
    </div>
  )
}

function DropZone({ accept, multiple, label, onFiles }: {
  accept: string
  multiple?: boolean
  label: string
  onFiles: (files: File[]) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const accepts = (file: File) => accept.split(',').some((a) => {
    a = a.trim()
    return a.endsWith('/*') ? file.type.startsWith(a.slice(0, -1)) : file.type === a
  })
  return (
    <div
      className={`drop${over ? ' over' : ''}`}
      role="button"
      tabIndex={0}
      onClick={() => input.current?.click()}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.current?.click() } }}
      onDragOver={(e) => { e.preventDefault(); setOver(true) }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setOver(false)
        const files = [...e.dataTransfer.files].filter(accepts)
        if (files.length) onFiles(multiple ? files : files.slice(0, 1))
        else if (e.dataTransfer.files.length) alert('Esse tipo de arquivo não serve aqui.')
      }}
    >
      <span className="drop-icon">↑</span>
      <span>{label}</span>
      <input
        ref={input}
        type="file"
        hidden
        accept={accept}
        multiple={multiple}
        onChange={(e) => {
          const files = [...(e.target.files ?? [])]
          e.target.value = ''
          if (files.length) onFiles(files)
        }}
      />
    </div>
  )
}

/** Uma foto ou um vídeo, com prévia, “trocar” e “remover”. */
function MediaSlot({ accept, media, previews, upload, folder, onChange }: {
  accept: string
  media?: Raw
  previews: Record<string, string>
  upload: Uploader
  folder: string
  onChange: (media: { src: string; poster?: string } | null) => void
}) {
  const [sending, setSending] = useState(false)
  const pick = async ([file]: File[]) => {
    setSending(true)
    try {
      const m = await upload(file, folder)
      onChange(m.kind === 'video' ? { src: m.path, poster: m.poster } : { src: m.path })
    } catch { /* aviso de envio mostra o erro */ } finally {
      setSending(false)
    }
  }
  const isVideo = accept.startsWith('video')
  const label = isVideo ? 'vídeo' : 'foto'
  if (sending) return <div className="drop busy"><span>Enviando…</span></div>
  if (!media?.src) return <DropZone accept={accept} label={`Arraste a ${label} aqui, ou clique para escolher`} onFiles={pick} />
  return (
    <div className="slot">
      {isVideo
        ? <video src={mediaUrl(media.src, previews)} poster={media.poster ? mediaUrl(media.poster, previews) : undefined} controls preload="metadata" />
        : <img src={mediaUrl(media.src, previews)} alt="" />}
      <div className="slot-actions">
        <DropZone accept={accept} label={`Trocar ${label}`} onFiles={pick} />
        <button className="link" onClick={() => onChange(null)}>remover</button>
      </div>
    </div>
  )
}

/* ================================================================ avisos */

function Jobs({ jobs, onDismiss }: { jobs: Job[]; onDismiss: (id: number) => void }) {
  if (!jobs.length) return null
  return (
    <div className="jobs" aria-live="polite">
      {jobs.map((j) => (
        <div key={j.id} className={`job${j.error ? ' failed' : ''}`}>
          <span className="job-name">{j.name}</span>
          {j.error
            ? <><span className="job-error">{j.error}</span><button className="link" onClick={() => onDismiss(j.id)}>ok</button></>
            : <span className="job-bar"><span style={{ width: `${Math.round(j.progress * 100)}%` }} /></span>}
          {!j.error && <span className="job-pct">{j.progress >= 1 ? 'pronto' : `${Math.round(j.progress * 100)}%`}</span>}
        </div>
      ))}
    </div>
  )
}

function PublishBar({ dirty, busy, publishing, onPublish, onDiscard, onClose }: {
  dirty: boolean
  busy: boolean
  publishing: Publishing
  onPublish: () => void
  onDiscard: () => void
  onClose: () => void
}) {
  const message = useMemo(() => {
    switch (publishing.state) {
      case 'saving': return 'Salvando…'
      case 'deploying': return 'Salvo! O site está sendo atualizado, leva 1 ou 2 minutos.'
      case 'done': return 'Pronto, já está no site.'
      case 'failed': return publishing.message
      default: return busy ? 'Esperando os envios terminarem…' : 'Você tem alterações que ainda não estão no site.'
    }
  }, [publishing, busy])

  if (publishing.state === 'idle' && !dirty) return null
  const showActions = publishing.state === 'idle' || publishing.state === 'failed' || (dirty && publishing.state === 'done')
  return (
    <div className={`publish ${publishing.state}`}>
      <span className="publish-msg">
        {publishing.state === 'deploying' && <span className="spinner" />}
        {message}
      </span>
      {publishing.state === 'done' && <a className="link" href={SITE + '/'} target="_blank" rel="noreferrer">Ver site ↗</a>}
      {showActions && dirty && (
        <>
          <button className="link" onClick={onDiscard}>Desfazer</button>
          <button className="btn primary" disabled={busy} onClick={onPublish}>Publicar no site</button>
        </>
      )}
      {(publishing.state === 'done' || publishing.state === 'failed') && !dirty && <button className="link" onClick={onClose}>fechar</button>}
    </div>
  )
}
