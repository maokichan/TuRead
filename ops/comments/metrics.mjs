import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
const ts = createRequire(new URL('../../client/package.json', import.meta.url))('typescript')
export const SOURCE_EXTENSIONS = /\.(?:[cm]?[jt]sx?|go|css|html|sql)$/i
export const EXCLUDED_PREFIXES = ['trash/', 'kookit/', 'client/src/vendor/', 'client/src/renderer/public/']
export const COMMENT_LINE_CHARACTER_LIMIT = 300
export const COMMENT_RATIO_LIMIT = 0.1

function scriptRanges(path, text) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true)
  if (source.parseDiagnostics.length) throw new Error(ts.flattenDiagnosticMessageText(source.parseDiagnostics[0].messageText, ' '))
  const tokens = []
  const visit = (node) => {
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return
    const children = node.getChildren(source)
    if (children.length) children.forEach(visit)
    else if (node.kind !== ts.SyntaxKind.EndOfFileToken) tokens.push([node.kind === ts.SyntaxKind.JsxText ? node.pos : node.getStart(source), node.end])
  }
  visit(source)
  const ranges = []
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false)
  const gap = (start, end) => {
    scanner.setText(text.slice(start, end))
    for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
      if ([ts.SyntaxKind.SingleLineCommentTrivia, ts.SyntaxKind.MultiLineCommentTrivia].includes(token)) ranges.push({ start: start + scanner.getTokenPos(), end: start + scanner.getTextPos() })
    }
  }
  let end = 0
  for (const [start, next] of tokens.sort((a, b) => a[0] - b[0])) {
    if (start > end) gap(end, start)
    end = Math.max(end, next)
  }
  gap(end, text.length)
  return ranges
}

function delimitedRanges(text, language) {
  const ranges = []
  for (let i = 0; i < text.length;) {
    if (language === 'css' && /^url\(/i.test(text.slice(i, i + 4)) && !/[\w-]/.test(text[i - 1] || '')) {
      i += 4
      let quote = ''
      while (i < text.length) {
        const character = text[i++]
        if (character === '\\') { i++; continue }
        if (quote) { if (character === quote) quote = '' }
        else if ('"\''.includes(character)) quote = character
        else if (character === ')') break
      }
    } else if ('"\''.includes(text[i]) || (language !== 'css' && text[i] === '`') || (language === 'sql' && text[i] === '[')) {
      const quote = text[i++] === '[' ? ']' : text[i - 1]
      while (i < text.length) {
        if (text[i] === quote) {
          if (language === 'sql' && text[i + 1] === quote) { i += 2; continue }
          i++; break
        }
        if (text[i] === '\\' && !(language === 'go' && quote === '`') && language !== 'sql') i++
        i++
      }
    } else if (text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2)
      ranges.push({ start: i, end: end < 0 ? text.length : end + 2 })
      i = ranges.at(-1).end
    } else if ((language === 'go' && text.startsWith('//', i)) || (language === 'sql' && text.startsWith('--', i))) {
      const end = text.indexOf('\n', i)
      ranges.push({ start: i, end: end < 0 ? text.length : end })
      i = ranges.at(-1).end
    } else i++
  }
  return ranges
}

function htmlRanges(text) {
  const ranges = []
  for (let i = 0; i < text.length;) {
    if (text.startsWith('<!--', i)) {
      const end = text.indexOf('-->', i + 4)
      ranges.push({ start: i, end: end < 0 ? text.length : end + 3 })
      i = ranges.at(-1).end
    } else if (text[i] === '<') {
      const start = i++
      let quote = ''
      for (; i < text.length; i++) {
        if (quote) { if (text[i] === quote) quote = '' }
        else if ('"\''.includes(text[i])) quote = text[i]
        else if (text[i] === '>') { i++; break }
      }
      const tag = text.slice(start, i)
      const raw = /^<(script|style|textarea|title|xmp|iframe|noembed|noframes|plaintext)\b/i.exec(tag)?.[1]?.toLowerCase()
      if (raw) {
        const end = raw === 'plaintext' ? -1 : text.toLowerCase().indexOf(`</${raw}`, i)
        const body = text.slice(i, end < 0 ? text.length : end)
        const type = /\btype\s*=\s*["']?([^\s"'>]+)/i.exec(tag)?.[1]?.toLowerCase()
        const inner = raw === 'style' ? delimitedRanges(body, 'css') : raw === 'script' && (!type || ['module', 'text/javascript', 'application/javascript'].includes(type)) ? scriptRanges('inline.js', body) : []
        ranges.push(...inner.map((range) => ({ start: range.start + i, end: range.end + i })))
        i = end < 0 ? text.length : end
      }
    } else i++
  }
  return ranges
}

function category(body) {
  const declaration = /^\s*@test-asset\s+(\{[\s\S]*\})\s*$/.exec(body)
  if (declaration) {
    try { JSON.parse(declaration[1]); return 'declaration' } catch {}
  }
  if (/@license|@preserve|SPDX-License-Identifier|copyright/i.test(body)) return 'license'
  if (/^\s*(?:@ts-|eslint|istanbul|c8\s+ignore|go:|#(?:region|endregion)|[#@]\s*sourceMappingURL)/.test(body)) return 'directive'
  return 'explanation'
}

export function measureComments(path, text) {
  const ranges = /\.[cm]?[jt]sx?$/i.test(path) ? scriptRanges(path, text)
    : /\.html$/i.test(path) ? htmlRanges(text)
      : delimitedRanges(text, path.split('.').at(-1).toLowerCase())
  const lineStarts = [0]
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') lineStarts.push(i + 1)
  const lineAt = (position) => {
    let low = 0, high = lineStarts.length
    while (low + 1 < high) { const middle = (low + high) >>> 1; if (lineStarts[middle] <= position) low = middle; else high = middle }
    return low + 1
  }
  const allLines = new Set()
  const enforcedLines = new Set()
  const perLine = new Map()
  const groups = Object.fromEntries(['explanation', 'declaration', 'directive', 'license'].map((name) => [name, { blocks: 0, lines: new Set(), characters: 0 }]))
  const blocks = ranges.map(({ start, end }) => {
    const raw = text.slice(start, end)
    const parts = raw.split('\n').map((part, index, lines) => {
      if (index === 0) part = part.replace(/^(?:\/\*+|\/\/|--|<!--)/, '')
      if (index === lines.length - 1) part = part.replace(/(?:\*\/|-->)$/, '')
      return part.replace(/^[\t ]*\* ?/, '')
    })
    const body = parts.join('\n')
    const kind = category(body)
    const characters = [...body.replace(/\s/gu, '')].length
    const from = lineAt(start), to = lineAt(Math.max(start, end - 1))
    const group = groups[kind]
    group.blocks++; group.characters += characters
    for (let line = from; line <= to; line++) {
      allLines.add(line); group.lines.add(line)
      if (kind !== 'declaration') enforcedLines.add(line)
    }
    parts.forEach((part, index) => {
      const line = from + index
      const characters = [...part.replace(/\s/gu, '')].length
      const row = perLine.get(line) ?? { line, characters: 0, categories: {} }
      row.characters += characters
      row.categories[kind] = (row.categories[kind] ?? 0) + characters
      perLine.set(line, row)
    })
    return { category: kind, from, to, lines: to - from + 1, characters, preview: body.trim().replace(/\s+/g, ' ').slice(0, 100) }
  })
  const sourceLines = lineStarts.length - (text.endsWith('\n') ? 1 : 0) - (text.length ? 0 : 1)
  const categories = Object.fromEntries(Object.entries(groups).map(([key, value]) => [key, { ...value, lines: value.lines.size }]))
  const characters = blocks.reduce((sum, block) => sum + block.characters, 0)
  const lineCharacters = [...perLine.values()].sort((a, b) => a.line - b.line)
  const maxLineCharacters = lineCharacters.reduce((max, row) => Math.max(max, row.characters), 0)
  let withoutDeclarations = text
  for (const [index, range] of ranges.entries()) {
    if (blocks[index].category !== 'declaration') continue
    withoutDeclarations = withoutDeclarations.slice(0, range.start) + text.slice(range.start, range.end).replace(/[^\r\n]/g, ' ') + withoutDeclarations.slice(range.end)
  }
  const declarationOnlyLines = [...groups.declaration.lines].filter((line) => !enforcedLines.has(line) && !withoutDeclarations.slice(lineStarts[line - 1], lineStarts[line]).trim()).length
  const enforced = {
    sourceLines: sourceLines - declarationOnlyLines,
    commentLines: enforcedLines.size,
    characters: characters - categories.declaration.characters,
    maxLineCharacters: lineCharacters.reduce((max, row) => Math.max(max, row.characters - (row.categories.declaration ?? 0)), 0)
  }
  enforced.ratio = enforced.sourceLines ? enforced.commentLines / enforced.sourceLines : 0
  return { path, sourceLines, commentLines: allLines.size, characters, maxLineCharacters, lineCharacters, ratio: sourceLines ? allLines.size / sourceLines : 0, categories, blocks, enforced }
}

export function commentLineViolations(row) {
  return row.lineCharacters.map((line) => ({ ...line, characters: line.characters - (line.categories.declaration ?? 0) })).filter((line) => line.characters > COMMENT_LINE_CHARACTER_LIMIT)
}

export function commentRatioExceeded(totals) {
  const enforced = totals.enforced ?? totals
  return enforced.commentLines > enforced.sourceLines * COMMENT_RATIO_LIMIT
}

export function collectCommentReport(root) {
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)
  const rows = [], errors = [], excluded = []
  for (const path of files) {
    if (EXCLUDED_PREFIXES.some((prefix) => path.startsWith(prefix))) { excluded.push(path); continue }
    if (!SOURCE_EXTENSIONS.test(path)) continue
    try { rows.push(measureComments(path, readFileSync(resolve(root, path), 'utf8'))) }
    catch (error) { errors.push({ path, message: error.message }) }
  }
  const totals = rows.reduce((total, row) => {
    for (const key of ['sourceLines', 'commentLines', 'characters']) total[key] += row[key]
    total.maxLineCharacters = Math.max(total.maxLineCharacters, row.maxLineCharacters)
    for (const key of ['sourceLines', 'commentLines', 'characters']) total.enforced[key] += row.enforced[key]
    total.enforced.maxLineCharacters = Math.max(total.enforced.maxLineCharacters, row.enforced.maxLineCharacters)
    for (const [key, value] of Object.entries(row.categories)) for (const metric of ['blocks', 'lines', 'characters']) total.categories[key][metric] += value[metric]
    return total
  }, { sourceLines: 0, commentLines: 0, characters: 0, maxLineCharacters: 0, enforced: { sourceLines: 0, commentLines: 0, characters: 0, maxLineCharacters: 0 }, categories: Object.fromEntries(['explanation', 'declaration', 'directive', 'license'].map((name) => [name, { blocks: 0, lines: 0, characters: 0 }])) })
  totals.ratio = totals.sourceLines ? totals.commentLines / totals.sourceLines : 0
  totals.enforced.ratio = totals.enforced.sourceLines ? totals.enforced.commentLines / totals.enforced.sourceLines : 0
  return { scope: { extensions: SOURCE_EXTENSIONS.source, excludedPrefixes: EXCLUDED_PREFIXES, trackedFilesOnly: true, counts: { measured: rows.length, excluded: excluded.length } }, limits: { maxLineCharacters: COMMENT_LINE_CHARACTER_LIMIT, maxRatio: COMMENT_RATIO_LIMIT, exemptCategories: ['declaration'] }, totals, errors, rows }
}
