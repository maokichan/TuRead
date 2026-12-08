/** CLI records an existing human permission; agents may not manufacture that permission. */
export function requireVisualApproval(args) {
  const index = args.indexOf('--visual-approval')
  const reference = index < 0 ? '' : args[index + 1]
  if (!reference?.trim() || reference.startsWith('--')) {
    throw new Error('视觉取证默认关闭；须先取得本次场景的人工许可，再用 --visual-approval <许可来源与范围> 记录。参数本身不构成人工许可。')
  }
  return reference.trim()
}

export function enforceAccess(runner, args) {
  if (runner.access === 'blocked') throw new Error('旧 CDP 验收入口已停用：须先将验收依据迁移到应用探针与结构化日志，不能用 DOM 查询或截图恢复通过声明。')
  if (runner.access === 'human-visual') return requireVisualApproval(args)
  return null
}
