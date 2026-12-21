// CloseOS Sign — lecture d'un PDF côté serveur : tailles des pages (pdf-lib) et position du texte (pdfjs).
// Séparé de sign-service.js, et bibliothèques chargées à la demande : api/mcp.js doit pouvoir démarrer
// même si l'une d'elles ne se charge pas.

/** Taille affichée de chaque page, en points PDF, rotation comprise : [{ w, h }]. */
export async function measurePdf(bytes) {
  const { PDFDocument } = await import('pdf-lib')
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false })
  const pages = doc.getPages()
  if (!pages.length) throw new Error('aucune page')
  return pages.map((p) => {
    const { width, height } = p.getSize()
    const quarter = Math.abs(p.getRotation().angle) % 180 === 90
    const round = (v) => Math.round(v * 100) / 100
    return quarter ? { w: round(height), h: round(width) } : { w: round(width), h: round(height) }
  })
}

/**
 * Texte de chaque page avec sa position, dans le repère d'affichage de l'éditeur (page de `pageW` px de
 * large, origine en haut à gauche) : [{ w, h, lines: [{ text, x, y, w, h }] }]. Même moteur que l'éditeur.
 */
export async function readPdfLayout(bytes, pageW = 794) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, useSystemFonts: false, verbosity: 0 })
  try {
    const doc = await task.promise
    const pages = []
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n)
      const viewport = page.getViewport({ scale: pageW / page.getViewport({ scale: 1 }).width })
      const { items } = await page.getTextContent()
      const words = items.filter((i) => i.str && i.str.trim()).map((i) => {
        const [a, b, , , e, f] = i.transform
        const [x, base] = viewport.convertToViewportPoint(e, f)
        const h = (i.height || Math.hypot(a, b)) * viewport.scale
        return { text: i.str, x, y: base - h * 0.85, w: i.width * viewport.scale, h }
      })
      pages.push({ w: Math.round(viewport.width), h: Math.round(viewport.height), lines: groupLines(words) })
      page.cleanup()
    }
    return pages
  } finally {
    await task.destroy()
  }
}

/** Regroupe les fragments en lignes ; un grand vide horizontal sépare deux colonnes. */
function groupLines(words) {
  const rows = []
  for (const w of [...words].sort((p, q) => p.y - q.y)) {
    const mid = w.y + w.h / 2
    const row = rows.find((r) => Math.abs(r.mid - mid) < Math.max(3, Math.min(r.h, w.h) * 0.5))
    if (row) row.words.push(w)
    else rows.push({ mid, h: w.h, words: [w] })
  }
  const lines = []
  for (const row of rows) {
    let cur = null
    for (const w of row.words.sort((p, q) => p.x - q.x)) {
      const gap = cur ? w.x - (cur.x + cur.w) : 0
      if (cur && gap < Math.max(24, cur.h * 2)) {
        cur.text += (gap > cur.h * 0.15 && !/\s$/.test(cur.text) ? ' ' : '') + w.text
        const bottom = Math.max(cur.y + cur.h, w.y + w.h)
        cur.w = Math.max(cur.x + cur.w, w.x + w.w) - cur.x
        cur.y = Math.min(cur.y, w.y)
        cur.h = bottom - cur.y
      } else {
        cur = { ...w }
        lines.push(cur)
      }
    }
  }
  return lines.map((l) => ({ text: l.text.replace(/\s+/g, ' ').trim(), x: Math.round(l.x), y: Math.round(l.y), w: Math.round(l.w), h: Math.round(l.h) }))
}
