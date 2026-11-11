/**
 * demo/sample-book.mjs —— 自制样书生成器（README 动图的输入）。
 *
 * 产一本几页的 EPUB3：三章中文正文（原创文本，无版权包袱）+ nav 目录（kookit 读它出 TOC）
 * + 可选中长段（demo 探针的合成选区要 ≥40 字的单文本节点）。文件几 KB，可进仓库；
 * 由 run.mjs 每次生成到临时目录（ASCII 路径——中文路径经环境变量传入会被编码坑掉，见
 * scripts/ui-shot/README.md 已知坑）。
 */
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { zipSync, strToU8 } = require('fflate')

const chapter = (title, paragraphs) => `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN" lang="zh-CN">
<head><title>${title}</title><meta charset="utf-8" /></head>
<body>
<h1>${title}</h1>
${paragraphs.map((p) => `<p>${p}</p>`).join('\n')}
</body>
</html>
`

/** 原创样章文本（繁體——與全應用美學一致）：每章 5 段，每段 60~110 字（合成选区与截图都有料） */
const P1 = [
  '閱讀的歷史，半部是紙的歷史。當人們第一次把文字壓進纖維之間，書寫便不再只屬於石頭與竹簡，它開始隨身行走，像一盞可以揣進袖中的燈。',
  '紙並不只是容器。它的紋理、它的重量、它對光線的柔和反射，都在參與閱讀本身。同一行字印在不同的紙上，讀起來竟像兩個人在說話。',
  '於是書籍的製作者們開始講究：簾紋要勻，砑光要細，墨色要沉。這些講究與文字無關，卻與「讀得下去」息息相關。',
  '我們今天談論排版，談論字號與行距，其實是在延續同一種關心——讓眼睛走得舒服，讓心思跟得上。',
  '這一章想說的只有一件事：閱讀從來不只是解碼符號，它是一場身體與物的合作。'
]
const P2 = [
  '深夜的燈下，翻頁的聲音是時間的刻度。紙頁翻動時的那一聲輕響，比任何進度條都更誠實地告訴你：你走到了這裡。',
  '電子螢幕學會了模仿這一切——翻頁動畫、紙張的顏色、甚至指腹滑過的阻力感。模仿得越像，人們越發現缺的並不是形狀，而是分量。',
  '分量不只是克重。一本讀過多半的書會自己攤開在最常停駐的那一頁，書脊上留下汗漬與摺痕，像地圖上被走熟的路。',
  '所以有人堅持在紙上做筆記。劃線的動作，是身體對文本的一次表態：這裡，我曾停下來。',
  '工具改變習慣，但習慣深處的願望從未變過：把讀過的痕跡留住，讓下一次翻開時，還能遇見上一次的自己。'
]
const P3 = [
  '一冊書在架子上站著，與它在手中攤開，是兩種完全不同的存在。前者是財產，後者才是閱讀。',
  '聚焦一本書的時候，世界會安靜下來。封面朝上，燈光聚攏，其餘的書退成背景——這個儀式感並不矯情，它是注意力的門簾。',
  '好的閱讀介面應當知道自己的身份：它是紙的鄰居，不是紙的主人。所有的按鈕、面板與頁籤，都應該在讀者需要時出現，在不需要時退場。',
  '這就是為什麼我們反覆修剪介面上的線與框——每一條多餘的線，都是擋在讀者與文字之間的一道坎。',
  '最後一章沒有結論。書還在讀，介面還在改，紙與光的故事也還沒有寫完。'
]

/** 封面（SVG——纯文本即可生成，Chromium <img> 直渲染）：米白底 + 双线框 + 竖排主标 + 落款 */
const COVER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1800" viewBox="0 0 1200 1800">
  <rect width="1200" height="1800" fill="#f3ead8"/>
  <rect x="60" y="60" width="1080" height="1680" fill="none" stroke="#8a7a5c" stroke-width="3"/>
  <rect x="84" y="84" width="1032" height="1632" fill="none" stroke="#8a7a5c" stroke-width="1"/>
  <text x="600" y="470" text-anchor="middle" font-family="'GenRyuMin TW','Source Han Serif SC','Noto Serif CJK SC',serif" font-size="210" fill="#2b2117" letter-spacing="36">紙與光</text>
  <text x="600" y="600" text-anchor="middle" font-family="'GenRyuMin TW','Source Han Serif SC','Noto Serif CJK SC',serif" font-size="60" fill="#6b5a3e" letter-spacing="20">閱讀介面隨筆</text>
  <line x1="380" y1="1320" x2="820" y2="1320" stroke="#8a7a5c" stroke-width="2"/>
  <text x="600" y="1420" text-anchor="middle" font-family="'GenRyuMin TW','Source Han Serif SC','Noto Serif CJK SC',serif" font-size="46" fill="#6b5a3e">TuRead 樣本</text>
</svg>
`

export function buildSampleBook(outFile) {
  const xhtml = (id, title, ps) => chapter(title, ps)
  const chapters = [
    ['ch1', '紙與光', P1],
    ['ch2', '翻頁的重量', P2],
    ['ch3', '聚焦的儀式', P3]
  ]
  const files = {
    // mimetype 必须是第一个条目且不压缩（EPUB 规范；OCF 检查首条）
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8(`<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`),
    'OEBPS/content.opf': strToU8(`<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid" xml:lang="zh-CN">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:turead-demo-sample</dc:identifier>
    <dc:title>紙與光：閱讀介面隨筆</dc:title>
    <dc:language>zh-CN</dc:language>
    <dc:creator>TuRead 動圖樣本</dc:creator>
    <meta name="cover" content="cover-image"/>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="cover-image" href="cover.svg" media-type="image/svg+xml" properties="cover-image"/>
    ${chapters.map(([id]) => `<item id="${id}" href="${id}.xhtml" media-type="application/xhtml+xml"/>`).join('\n    ')}
  </manifest>
  <spine>
    ${chapters.map(([id]) => `<itemref idref="${id}"/>`).join('\n    ')}
  </spine>
</package>`),
    'OEBPS/cover.svg': strToU8(COVER_SVG),
    'OEBPS/nav.xhtml': strToU8(`<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-CN">
<head><title>目錄</title><meta charset="utf-8" /></head>
<body>
<nav epub:type="toc" id="toc">
<h1>目錄</h1>
<ol>
${chapters.map(([id, title]) => `  <li><a href="${id}.xhtml">${title}</a></li>`).join('\n')}
</ol>
</nav>
</body>
</html>`)
  }
  for (const [id, title, ps] of chapters) files[`OEBPS/${id}.xhtml`] = strToU8(xhtml(id, title, ps))
  const zipped = zipSync(files)
  const { writeFileSync } = require('node:fs')
  writeFileSync(outFile, zipped)
  return outFile
}
