/* Preparação de arquivos no navegador, antes de enviar. */

export const MAX_VIDEO_MB = 70
export const MAX_FILE_MB = 70

const FIXED = /^image\/(gif|svg\+xml)$/

/** Reduz fotos grandes e converte para WebP (mantém GIF e SVG como vieram). */
export async function prepareImage(file: File, maxSide = 2400): Promise<{ blob: Blob; ext: string }> {
  if (FIXED.test(file.type)) return { blob: file, ext: file.type === 'image/gif' ? 'gif' : 'svg' }
  const bitmap = await createImageBitmap(file).catch(() => null)
  if (!bitmap) throw new Error('Não consegui abrir essa imagem. Tente salvar como JPG ou PNG.')
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.85))
  if (!blob || blob.type !== 'image/webp') return { blob: file, ext: extension(file.name) || 'jpg' }
  return { blob, ext: 'webp' }
}

/** Tira um quadro do começo do vídeo para usar de capa. */
export function videoPoster(file: File): Promise<Blob | null> {
  return new Promise((resolve) => {
    const video = document.createElement('video')
    const url = URL.createObjectURL(file)
    const done = (blob: Blob | null) => { URL.revokeObjectURL(url); resolve(blob) }
    video.muted = true
    video.playsInline = true
    video.preload = 'auto'
    video.src = url
    video.onerror = () => done(null)
    video.onloadedmetadata = () => { video.currentTime = Math.min(0.5, (video.duration || 1) / 4) }
    video.onseeked = () => {
      const scale = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight))
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(video.videoWidth * scale)
      canvas.height = Math.round(video.videoHeight * scale)
      canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height)
      canvas.toBlob(done, 'image/webp', 0.82)
    }
    setTimeout(() => done(null), 15000)
  })
}

export const extension = (name: string) => (name.match(/\.([a-z0-9]{2,5})$/i)?.[1] ?? '').toLowerCase()

export function safeName(name: string) {
  return name.replace(/\.[^.]+$/, '').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'arquivo'
}

export const stamp = () => new Date().toISOString().replace(/\D/g, '').slice(0, 14)
