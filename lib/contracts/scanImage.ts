// Digital contracts, PR C3: prepares a photo of a signed paper page for upload (browser only).
// Photos are scaled down to at most 2400 px and saved as JPEG, so a phone photo of several MB
// becomes a few hundred kB but stays readable. PDFs (scanner output) are uploaded as they are.
// Storage accepts PDF, PNG and JPEG up to 10 MB (booking-documents bucket).

const MAX_SIDE = 2400
export const MAX_SCAN_BYTES = 10 * 1024 * 1024

export async function prepareScan(file: File): Promise<{ blob: Blob; ext: 'pdf' | 'jpg' | 'png'; type: string } | null> {
  if (file.type === 'application/pdf') return file.size <= MAX_SCAN_BYTES ? { blob: file, ext: 'pdf', type: file.type } : null
  if (!file.type.startsWith('image/')) return null
  try {
    const url = URL.createObjectURL(file)
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = reject
      el.src = url
    })
    URL.revokeObjectURL(url)
    const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('no canvas')
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85))
    if (blob && blob.size <= MAX_SCAN_BYTES) return { blob, ext: 'jpg', type: 'image/jpeg' }
  } catch {
    // Can't be decoded here: a JPEG or PNG still goes up as it is.
  }
  if ((file.type === 'image/jpeg' || file.type === 'image/png') && file.size <= MAX_SCAN_BYTES) {
    return { blob: file, ext: file.type === 'image/png' ? 'png' : 'jpg', type: file.type }
  }
  return null
}
