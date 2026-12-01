/* @test-asset
{
  "id": "client.unit.collect-ebooks",
  "kind": "regression",
  "target": [
    "client/src/main/fs/collectEbooks.ts"
  ],
  "proves": "临时文件系统目录遍历、完整性与排序规则",
  "excludes": "不挂载 React，不验证实际布局、绘制、交互链路或完整应用",
  "lifecycle": "permanent",
  "trigger": "commit",
  "runner": "client-unit",
  "review": "对应要求、被测接口、执行环境或替身契约变化时",
  "exit": "对应要求取消、对象退役或被可靠检查替代时"
}
*/
/**
 * collectEbooks 单测 —— 目录遍历的**完整性语义**（委托 R5：截断/不可读 ≠ 全部删除）。
 * 真实临时目录夹具（node:fs），不依赖 Electron；junction 模拟"读不动的子目录"。
 */
import { describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { collectEbooks, sortListing } from './collectEbooks'

/**
 * 定点模拟"读不动的子目录"（Windows 无可靠的真实权限夹具）：路径含 `壞` 的目录 readdir 必失败，
 * 其余走真实 fs——其他用例仍打真目录。junction 方案否决：Dirent 对 junction 报 symlink，
 * 根本走不到 readdir 分支。
 */
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  const realReaddir = actual.promises.readdir.bind(actual.promises)
  const mockedReaddir = (p: string, opts?: object): Promise<unknown> => {
    if (String(p).includes('壞')) return Promise.reject(new Error('EACCES (mocked)'))
    return realReaddir(p, opts as never)
  }
  return {
    ...actual,
    default: actual,
    promises: new Proxy(actual.promises, {
      get(target, prop) {
        if (prop === 'readdir') return mockedReaddir
        return target[prop as keyof typeof target]
      }
    })
  }
})

describe('collectEbooks 完整性语义', () => {
  it('正常目录：文件带 stat，根与子目录都进 coveredDirs', async () => {
    const root = mkdtempSync(join(tmpdir(), 'turead-collect-ok-'))
    try {
      mkdirSync(join(root, 'sub'))
      writeFileSync(join(root, 'a.epub'), 'aaa')
      writeFileSync(join(root, 'b.jpg'), '不是电子书')
      writeFileSync(join(root, 'sub', 'c.pdf'), 'ccc')
      const r = await collectEbooks(root, true)
      expect(r.rootError).toBe(false)
      expect(r.files.map((f) => f.path)).toEqual([join(root, 'a.epub'), join(root, 'sub', 'c.pdf')])
      expect(r.files[0].size).toBe(3)
      expect(r.coveredDirs).toContain(root)
      expect(r.coveredDirs).toContain(join(root, 'sub'))
      expect(r.unreadableDirs).toBe(0)
      expect(r.truncatedByCount).toBe(false)
      expect(r.truncatedByDepth).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('根不存在/不可读 → rootError，调用方不得据此改缺失状态', async () => {
    const r = await collectEbooks(join(tmpdir(), 'turead-collect-不存在-' + Date.now()), true)
    expect(r.rootError).toBe(true)
    expect(r.files).toHaveLength(0)
    expect(r.coveredDirs).toHaveLength(0)
  })

  it('读不动的子目录（权限模拟）：不计覆盖范围、计数 unreadableDirs、不整体失败', async () => {
    const root = mkdtempSync(join(tmpdir(), 'turead-collect-junc-'))
    try {
      writeFileSync(join(root, 'a.epub'), 'aaa')
      mkdirSync(join(root, '壞子目錄')) // 真目录，readdir 被 mock 定点打失败
      const r = await collectEbooks(root, true)
      expect(r.rootError).toBe(false)
      expect(r.files.map((f) => f.path)).toEqual([join(root, 'a.epub')])
      expect(r.coveredDirs).toEqual([root]) // 坏子目录未被覆盖
      expect(r.unreadableDirs).toBe(1)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('非递归：只列本层（子目录里的书不出现，但子目录也不算未覆盖）', async () => {
    const root = mkdtempSync(join(tmpdir(), 'turead-collect-flat-'))
    try {
      mkdirSync(join(root, 'sub'))
      writeFileSync(join(root, 'a.epub'), 'aaa')
      writeFileSync(join(root, 'sub', 'b.epub'), 'bbb')
      const r = await collectEbooks(root, false)
      expect(r.files.map((f) => f.path)).toEqual([join(root, 'a.epub')])
      expect(r.coveredDirs).toEqual([root])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('深度截断：超过 MAX_DEPTH 的子树不被覆盖，truncatedByDepth 置位', async () => {
    const root = mkdtempSync(join(tmpdir(), 'turead-collect-deep-'))
    try {
      // 造一条 14 层深链（> MAX_DEPTH=12），最深一层放书
      let dir = root
      for (let i = 0; i < 14; i++) {
        dir = join(dir, `L${i}`)
        mkdirSync(dir)
      }
      writeFileSync(join(dir, 'deep.epub'), 'deep')
      writeFileSync(join(root, 'shallow.epub'), 'shallow')
      const r = await collectEbooks(root, true)
      expect(r.truncatedByDepth).toBe(true)
      expect(r.files.map((f) => f.path)).toContain(join(root, 'shallow.epub'))
      expect(r.files.map((f) => f.path)).not.toContain(join(dir, 'deep.epub'))
      expect(r.coveredDirs).not.toContain(dir)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('sortListing：文件与覆盖目录都按 zh-Hans-CN 稳定排序', () => {
    const sorted = sortListing({
      files: [
        { path: 'C:\\b.epub', size: 1, mtimeMs: 1 },
        { path: 'C:\\a.epub', size: 1, mtimeMs: 1 }
      ],
      coveredDirs: ['C:\\z', 'C:\\a'],
      subdirsSeen: ['C:\\z\\s'],
      rootError: false,
      unreadableDirs: 0,
      truncatedByCount: false,
      truncatedByDepth: false
    })
    expect(sorted.files.map((f) => f.path)).toEqual(['C:\\a.epub', 'C:\\b.epub'])
    expect(sorted.coveredDirs).toEqual(['C:\\a', 'C:\\z'])
    expect(sorted.subdirsSeen).toEqual(['C:\\z\\s'])
  })

  it('完整列出的目录把子目录记入 subdirsSeen（"确认不存在"推断的数据面）', async () => {
    const root = mkdtempSync(join(tmpdir(), 'turead-collect-cover-'))
    try {
      writeFileSync(join(root, 'a.epub'), 'aaa')
      mkdirSync(join(root, 'sub'))
      writeFileSync(join(root, 'sub', 'b.epub'), 'bbb')
      const r = await collectEbooks(root, true)
      expect(r.coveredDirs).toContain(root)
      expect(r.coveredDirs).toContain(join(root, 'sub'))
      expect(r.subdirsSeen).toEqual([join(root, 'sub')])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('遍历性能事实行：300 文件库的 collectEbooks 耗时（不设速度断言，只为对账成本立基准）', async () => {
    const root = mkdtempSync(join(tmpdir(), 'turead-collect-bench-'))
    try {
      for (let i = 0; i < 30; i++) {
        const sub = join(root, `sub${i}`)
        mkdirSync(sub)
        for (let j = 0; j < 10; j++) writeFileSync(join(sub, `book-${i}-${j}.epub`), 'x'.repeat(64))
      }
      const t0 = performance.now()
      const r = await collectEbooks(root, true)
      const ms = Math.round(performance.now() - t0)
      expect(r.files).toHaveLength(300)
      expect(r.coveredDirs).toHaveLength(31)
      // eslint-disable-next-line no-console
      console.warn(`[perf] collectEbooks 300 文件（30 子目录）: ${ms}ms（含逐文件 stat，无整文件读取）`)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
