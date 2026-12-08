export function requireVisualApproval(args) {
  const index = args.indexOf('--visual-approval')
  const reference = index < 0 ? '' : args[index + 1]
  if (!reference?.trim() || reference.startsWith('--')) {
    throw new Error('缺少本次视觉取证的人工许可记录：--visual-approval <许可来源与范围>')
  }
  return reference.trim()
}

export function enforceAccess(runner, args) {
  if (runner.access === 'blocked') throw new Error('该运行器已停用；请检查资产状态及替代入口。')
  if (runner.access === 'human-visual') return requireVisualApproval(args)
  return null
}
