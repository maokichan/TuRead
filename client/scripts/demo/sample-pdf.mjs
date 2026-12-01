/**
 * PDF 样书生成器（**零依赖手拼 PDF 1.4**——对象表 + 内容流 + 标准 14 字体 Helvetica，
 * 零嵌入零新依赖）。页面构成 = 烘焙探针的断言料：
 *   页 1 = 饱和蓝封面 + 金色标题——保留色彩档「反色后仍亮」的实锤料（深蓝反色 = 亮蓝）
 *   页 2..1+N = 白底黑字文本页——深色烘焙应映射到 --page-bg 深纸
 *   末页 = 黑底白字「扫描风格」页——仅亮度整页判向（深底页反向映射）的断言料
 * 用法：`node -e "import('...sample-pdf.mjs').then(m => m.buildSamplePdf(outFile))"`；
 * 输出到 **ASCII 临时路径**（中文路径经 env 传入会被编码坑，见 ui-shot/README 已知坑）。
 */
import { writeFileSync } from 'node:fs'

const W = 595
const H = 842 // A4 pt

/** PDF 字符串转义（括号/反斜杠） */
function esc(s) {
  return s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
}

/** 文本块（Tj T* 逐行） */
function textBlock(lines, x, y, leading, font, size) {
  const parts = ['BT', `/${font} ${size} Tf`, `${x} ${y} Td`, `${leading} TL`]
  for (const l of lines) parts.push(`(${esc(l)}) Tj T*`)
  parts.push('ET')
  return parts.join('\n')
}

export function buildSamplePdf(outFile, { textPages = 3, withToc = false } = {}) {
  const pageContents = []

  // 页 1：饱和蓝封面（RGB 0.05/0.30/0.80）+ 金色标题
  pageContents.push(
    [
      '0.05 0.30 0.80 rg',
      `0 0 ${W} ${H} re f`,
      '0.80 0.60 0.00 rg',
      `BT /F2 36 Tf 70 ${H - 200} Td (ANY SOUND YOU CAN IMAGINE) Tj ET`,
      `BT /F1 20 Tf 110 ${H - 280} Td (MAKING MUSIC / CONSUMING TECHNOLOGY) Tj ET`,
      `BT /F1 16 Tf 200 120 Td (Paul Theberge) Tj ET`
    ].join('\n')
  )

  // 页 2..1+N：白底黑字文本页（隐式白底 + 黑字）
  for (let p = 0; p < textPages; p++) {
    const lines = []
    for (let i = 0; i < 40; i++) {
      lines.push(`Page ${p + 2} line ${i + 1}: the quick brown fox jumps over the lazy dog 0123456789.`)
    }
    pageContents.push(textBlock(lines, 50, H - 60, 16, 'F1', 12))
  }

  // 末页：黑底白字「扫描风格」页（整页判向断言料）
  const darkLines = []
  for (let i = 0; i < 30; i++) {
    darkLines.push(`dark page line ${i + 1}: white on black scanned style.`)
  }
  pageContents.push(
    ['0 0 0 rg', `0 0 ${W} ${H} re f`, '1 1 1 rg', textBlock(darkLines, 50, H - 60, 16, 'F1', 12)].join('\n')
  )

  const nPages = pageContents.length
  // 对象编号：1=Catalog 2=Pages 3=F1 4=F2；每页 = 页对象(5+2i) + 内容流(6+2i)
  const kids = pageContents.map((_, i) => `${5 + i * 2} 0 R`).join(' ')
  const tocItems = withToc
    ? [
        { title: 'Chapter 1 Cover', page: 0 },
        { title: 'Chapter 3 Early Overview', page: 2 },
        { title: 'Chapter 5 Middle Foundations', page: 4 },
        { title: 'Chapter 6 Core Details', page: 5 },
        { title: 'Chapter 7 Advanced Topics', page: 6 },
        { title: 'Chapter 9 Deep Section With Longer Title', page: 8 },
        { title: 'Chapter 11 Conclusion', page: 10 }
      ].filter((item) => item.page < nPages)
    : []
  const outlinesObj = 5 + nPages * 2

  const bodies = new Map()
  bodies.set(
    1,
    tocItems.length > 0
      ? `<< /Type /Catalog /Pages 2 0 R /Outlines ${outlinesObj} 0 R >>`
      : '<< /Type /Catalog /Pages 2 0 R >>'
  )
  bodies.set(2, `<< /Type /Pages /Kids [${kids}] /Count ${nPages} >>`)
  bodies.set(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  bodies.set(4, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>')
  pageContents.forEach((content, i) => {
    const pageObj = 5 + i * 2
    const contentObj = 6 + i * 2
    bodies.set(
      pageObj,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] ` +
        `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObj} 0 R >>`
    )
    bodies.set(contentObj, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`)
  })
  if (tocItems.length > 0) {
    const firstItemObj = outlinesObj + 1
    bodies.set(
      outlinesObj,
      `<< /Type /Outlines /First ${firstItemObj} 0 R /Last ${firstItemObj + tocItems.length - 1} 0 R /Count ${tocItems.length} >>`
    )
    tocItems.forEach((item, idx) => {
      const objId = firstItemObj + idx
      const pageObj = 5 + item.page * 2
      const parts = [`/Title (${item.title})`, `/Parent ${outlinesObj} 0 R`, `/Dest [${pageObj} 0 R /Fit]`]
      if (idx > 0) parts.push(`/Prev ${objId - 1} 0 R`)
      if (idx < tocItems.length - 1) parts.push(`/Next ${objId + 1} 0 R`)
      bodies.set(objId, `<< ${parts.join(' ')} >>`)
    })
  }

  // 组装（xref 偏移 = 精确字节；latin1 保字节）
  const total = 4 + nPages * 2 + (tocItems.length > 0 ? 1 + tocItems.length : 0)
  const chunks = []
  let offset = 0
  const push = (s) => {
    const b = Buffer.from(s, 'latin1')
    chunks.push(b)
    offset += b.length
  }
  push('%PDF-1.4\n')
  const offsets = []
  for (let num = 1; num <= total; num++) {
    offsets[num] = offset
    push(`${num} 0 obj\n${bodies.get(num)}\nendobj\n`)
  }
  const xrefStart = offset
  push(`xref\n0 ${total + 1}\n`)
  push('0000000000 65535 f \n')
  for (let num = 1; num <= total; num++) {
    push(`${String(offsets[num]).padStart(10, '0')} 00000 n \n`)
  }
  push(`trailer\n<< /Size ${total + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`)

  writeFileSync(outFile, Buffer.concat(chunks))
  return outFile
}
