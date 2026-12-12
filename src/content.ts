import { sitePath } from './paths'
import rawProfile from './data/perfil.json'
import rawProjects from './data/projetos.json'

/*
 * ACERVO — tipos do conteúdo. Os dados moram em src/data/*.json (painel /admin).
 *
 * Projetos: a ordem de `projects` é a ordem dos discos. Animação 2D/3D e
 * computação gráfica vêm primeiro. Arquivos vão em `public/projetos/<slug>/`
 * e são referenciados como '/projetos/<slug>/arquivo.webp'.
 *
 * Capa: { kind: 'color', color: '#5256a8' } ou
 *       { kind: 'image', src: '/projetos/x/capa.webp', alt: '...' }
 * A capa é impressa no disco (quadrada, mínimo 1200 × 1200 px).
 * `ink` escolhe a cor do texto impresso no disco ('light' | 'dark');
 * sem `ink`, o site decide pela luminosidade da cor.
 */

export type ImageMedia = {
  kind: 'image'
  src: string
  alt: string
  caption?: string
}

export type VideoMedia = {
  kind: 'video'
  src: string
  label: string
  poster?: string
  captions?: string
  caption?: string
}

/** Vídeo hospedado no YouTube ou Vimeo (use a URL de incorporação). */
export type EmbedMedia = {
  kind: 'embed'
  src: string
  label: string
  caption?: string
}

export type ColorCover = { kind: 'color'; color: string }

export type Media = ImageMedia | VideoMedia | EmbedMedia
export type Cover = (ImageMedia | ColorCover) & { ink?: 'light' | 'dark' }

export type Project = {
  title: string
  /** Endereço da página: letras minúsculas, números e hífens. */
  slug: string
  category: string
  year?: string
  /** O que COLOMBIA fez no trabalho. `null` aparece como “a confirmar”. */
  role: string | null
  tools?: string[]
  /** Um ou dois parágrafos sobre o trabalho. */
  summary?: string[]
  cover: Cover
  /** A peça final, em destaque. Sem ela, a página mostra a capa. */
  final?: Media
  credits: { role: string; name: string }[]
  process: Media[]
  /** Projeto fictício, só para demonstrar o layout. Apague ao trocar pelo real. */
  demo?: boolean
  /** Aviso sobre material provisório (baixa resolução, recorte etc.). */
  provisional?: string
  /** Cor de destaque da página do projeto. Sem ela, usa a cor da capa. */
  accent?: string
}

export type Profile = {
  name: string
  /** Assinatura curta usada na direção Noite (COL★MBIA). */
  shortName: string
  subtitle: string
  /** Apresentação curta na home, na voz dela. */
  intro?: string
  /** Palavras que se alternam no fim do subtítulo da home (a primeira é a fixa). */
  roles: string[]
  bio: string[]
  portrait?: ImageMedia & { provisional?: string }
  /** As duas fotos do topo do Sobre: a pequena (câmera) e a grande (retrato). */
  aboutPhotos: { small?: ImageMedia; large?: ImageMedia }
  email?: string
  instagram?: string
  /** Somente números com DDI, ex.: '5531999999999'. Deixe vazio para ocultar. */
  whatsapp?: string
  location?: string
  /** PDF em `public/` (ex.: '/colombia-rocha-cv.pdf') ou link externo. */
  cv?: string
  /** Endereço do site publicado, sem barra no fim (ex.: 'https://colombiarocha.com').
   *  Necessário para a imagem de prévia aparecer no WhatsApp e nas redes. */
  siteUrl?: string
  education: { course: string; school: string; status?: string }[]
  skills: string[]
  /** Ferramentas em grupos. */
  software: { group: string; items: string[] }[]
  /** Palavras do primeiro parágrafo da bio que aparecem em destaque no Sobre. */
  highlights?: string[]
}

/* ---------------- dados editáveis ----------------
 * O conteúdo mora em `src/data/perfil.json` e `src/data/projetos.json`, que o
 * painel em /admin edita. As funções abaixo limpam o que vem dos formulários
 * (campos vazios, listas vazias) e entregam os tipos acima ao resto do site.
 */

type Raw = Record<string, any> | null | undefined

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined)
const texts = (value: unknown) => (Array.isArray(value) ? value.map(text).filter((v): v is string => !!v) : [])
const ink = (value: unknown) => (value === 'light' || value === 'dark' ? value : undefined)

function media(raw: Raw): Media | undefined {
  const src = text(raw?.src)
  if (!raw || !src) return undefined
  const caption = text(raw.caption)
  if (raw.kind === 'video') {
    return { kind: 'video', src, label: text(raw.label) ?? caption ?? 'Vídeo', poster: text(raw.poster), captions: text(raw.captions), caption }
  }
  if (raw.kind === 'embed') return { kind: 'embed', src: embedUrl(src), label: text(raw.label) ?? caption ?? 'Vídeo', caption }
  return { kind: 'image', src, alt: text(raw.alt) ?? '', caption }
}

/** Aceita o link comum do YouTube/Vimeo e devolve o endereço de incorporação. */
function embedUrl(url: string) {
  const youtube = url.match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([\w-]{11})/)
  if (youtube) return `https://www.youtube-nocookie.com/embed/${youtube[1]}`
  const vimeo = url.match(/vimeo\.com\/(?:video\/)?(\d+)/)
  if (vimeo) return `https://player.vimeo.com/video/${vimeo[1]}`
  return url
}

function cover(raw: Raw, title: string): Cover {
  const image = raw?.kind === 'image' ? media({ ...raw, alt: text(raw.alt) ?? title }) : undefined
  if (image?.kind === 'image') return { ...image, ink: ink(raw?.ink) }
  return { kind: 'color', color: text(raw?.color) ?? '#5256a8', ink: ink(raw?.ink) }
}

export const slugify = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')

function project(raw: Record<string, any>, index: number): Project {
  const title = text(raw.title) ?? `Projeto ${index + 1}`
  const tools = texts(raw.tools)
  const summary = texts(raw.summary)
  return {
    title,
    slug: slugify(text(raw.slug) ?? title) || `projeto-${index + 1}`,
    category: text(raw.category) ?? '',
    year: text(raw.year),
    role: text(raw.role) ?? null,
    tools: tools.length ? tools : undefined,
    summary: summary.length ? summary : undefined,
    cover: cover(raw.cover, title),
    final: media(raw.final),
    credits: (Array.isArray(raw.credits) ? raw.credits : [])
      .map((c: Raw) => ({ role: text(c?.role) ?? '', name: text(c?.name) ?? '' }))
      .filter((c: { role: string; name: string }) => c.role || c.name),
    process: (Array.isArray(raw.process) ? raw.process : []).map(media).filter((m: Media | undefined): m is Media => !!m),
    demo: raw.demo === true || undefined,
    provisional: text(raw.provisional),
    accent: text(raw.accent),
  }
}

function uniqueSlugs(list: Project[]) {
  const seen = new Map<string, number>()
  return list.map((p) => {
    const n = (seen.get(p.slug) ?? 0) + 1
    seen.set(p.slug, n)
    return n > 1 ? { ...p, slug: `${p.slug}-${n}` } : p
  })
}

/** Só números, com DDI; número brasileiro sem o 55 (DDD + número) ganha o 55. */
function whatsapp(value?: string) {
  const digits = value?.replace(/\D/g, '') ?? ''
  if (!digits) return undefined
  return digits.length === 10 || digits.length === 11 ? `55${digits}` : digits
}

const rp = rawProfile as Record<string, any>
const portraitSrc = text(rp.portrait?.src)
const photo = (raw: Raw): ImageMedia | undefined => {
  const src = text(raw?.src)
  return src ? { kind: 'image', src, alt: text(raw?.alt) ?? '' } : undefined
}

export const profile: Profile = {
  name: text(rp.name) ?? 'COLOMBIA ROCHA',
  shortName: text(rp.shortName) ?? text(rp.name) ?? 'COLOMBIA',
  subtitle: text(rp.subtitle) ?? '',
  intro: text(rp.intro),
  roles: texts(rp.roles),
  bio: texts(rp.bio),
  portrait: portraitSrc
    ? { kind: 'image', src: portraitSrc, alt: text(rp.portrait.alt) ?? '', provisional: text(rp.portrait.provisional) }
    : undefined,
  aboutPhotos: { small: photo(rp.aboutPhotos?.small), large: photo(rp.aboutPhotos?.large) },
  email: text(rp.email),
  instagram: text(rp.instagram)?.replace(/^@/, ''),
  whatsapp: whatsapp(text(rp.whatsapp)),
  location: text(rp.location),
  cv: text(rp.cv),
  siteUrl: text(rp.siteUrl)?.replace(/\/+$/, ''),
  education: (Array.isArray(rp.education) ? rp.education : [])
    .map((e: Raw) => ({ course: text(e?.course) ?? '', school: text(e?.school) ?? '', status: text(e?.status) }))
    .filter((e: { course: string }) => e.course),
  skills: texts(rp.skills),
  software: (Array.isArray(rp.software) ? rp.software : [])
    .map((g: Raw) => ({ group: text(g?.group) ?? '', items: texts(g?.items) }))
    .filter((g: { items: string[] }) => g.items.length),
  highlights: texts(rp.highlights),
}

// A ordem da lista é a ordem da galeria.
export const projects: Project[] = uniqueSlugs(
  ((rawProjects as { projects?: Record<string, any>[] }).projects ?? []).map(project),
)

export function projectPath(project: Project) {
  return sitePath(`/projetos/${project.slug}/`)
}

export function catalogNumber(project: Project) {
  return String(projects.indexOf(project) + 1).padStart(2, '0')
}

/** Cor do texto impresso sobre a capa. */
export function coverInk(cover: Cover): 'light' | 'dark' {
  if (cover.ink) return cover.ink
  if (cover.kind === 'image') return 'light'
  const hex = cover.color.replace('#', '')
  const full = hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4))
  return .2126 * r + .7152 * g + .0722 * b > .32 ? 'dark' : 'light'
}

/** Cor de destaque de um projeto, se houver. */
export function projectAccent(project: Project) {
  return project.accent ?? (project.cover.kind === 'color' ? project.cover.color : undefined)
}
