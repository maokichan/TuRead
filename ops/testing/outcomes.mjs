/** Normalize execution evidence; process success alone never upgrades diagnostic output to assertions. */
export function assess(runner, execution, report) {
  const base = { tests: null, skipped: 0, detail: '' }
  if (execution.error || execution.timedOut || execution.code === null) return { ...base, status: 'environment-error', detail: execution.error || (execution.timedOut ? '执行超时' : '进程未给出退出码') }
  const text = `${execution.stdout ?? ''}\n${execution.stderr ?? ''}`
  if (runner.protocol === 'vitest') {
    if (!report || !['numTotalTests', 'numPassedTests', 'numFailedTests'].every((key) => Number.isInteger(report[key]) && report[key] >= 0) || typeof report.success !== 'boolean') return { ...base, status: 'environment-error', detail: '缺少有效 Vitest 终止结果' }
    const counts = { tests: report.numTotalTests, skipped: (report.numPendingTests ?? 0) + (report.numTodoTests ?? 0), detail: '' }
    if (execution.code !== 0 || report.numFailedTests > 0 || report.success === false) return { ...counts, status: 'failed' }
    if (counts.tests === 0) return { ...counts, status: 'environment-error', detail: '零用例，拒绝空范围通过' }
    if (report.numPassedTests + report.numFailedTests + counts.skipped !== counts.tests) return { ...counts, status: 'environment-error', detail: 'Vitest 用例计数不完整' }
    if (counts.skipped >= counts.tests) return { ...counts, status: 'skipped', detail: '全部用例未执行' }
    return { ...counts, status: 'passed' }
  }
  if (runner.protocol === 'node') {
    const tests = Number(text.match(/^# tests (\d+)$/m)?.[1] ?? 0)
    const skipped = Number(text.match(/^# skipped (\d+)$/m)?.[1] ?? 0) + Number(text.match(/^# todo (\d+)$/m)?.[1] ?? 0)
    const passed = Number(text.match(/^# pass (\d+)$/m)?.[1] ?? 0), failed = Number(text.match(/^# fail (\d+)$/m)?.[1] ?? 0), cancelled = Number(text.match(/^# cancelled (\d+)$/m)?.[1] ?? 0)
    if (execution.code !== 0 || failed) return { ...base, tests, skipped, status: 'failed' }
    if (!tests) return { ...base, tests, status: 'environment-error', detail: '缺少 Node TAP 用例计数' }
    if (!/^# duration_ms [\d.]+$/m.test(text) || cancelled || passed + failed + cancelled + skipped !== tests) return { ...base, tests, skipped, status: 'environment-error', detail: 'Node TAP 缺少完整终止结果' }
    return { ...base, tests, skipped, status: skipped >= tests ? 'skipped' : 'passed' }
  }
  if (runner.protocol === 'go') {
    const events = text.split('\n').flatMap((line) => { try { return [JSON.parse(line)] } catch { return [] } })
    const tests = events.filter((event) => event.Test && event.Action === 'run').length
    const skipped = events.filter((event) => event.Test && event.Action === 'skip').length
    if (execution.code !== 0 || events.some((event) => event.Action === 'fail')) return { ...base, tests, skipped, status: 'failed' }
    if (!tests) return { ...base, tests, status: 'environment-error', detail: 'Go 未报告执行用例' }
    const terminals = events.filter((event) => event.Test && ['pass', 'skip', 'fail'].includes(event.Action)).length
    const packages = new Set(events.map((event) => event.Package).filter(Boolean))
    const finishedPackages = new Set(events.filter((event) => !event.Test && ['pass', 'skip', 'fail'].includes(event.Action)).map((event) => event.Package))
    if (terminals !== tests || [...packages].some((name) => !finishedPackages.has(name))) return { ...base, tests, skipped, status: 'environment-error', detail: 'Go 缺少用例或包终止事件' }
    return { ...base, tests, skipped, status: skipped >= tests ? 'skipped' : 'passed' }
  }
  if (runner.protocol === 'probe-json') {
    const results = text.split('\n').flatMap((line) => { try { const value = JSON.parse(line); return ['passed', 'completed', 'failed', 'skipped', 'error'].includes(value.status) ? [value] : [] } catch { return [] } })
    if (!results.length) return { ...base, status: 'environment-error', detail: '缺少探针 JSON 终止结果' }
    if (results.some((result) => result.cleanupError)) return { ...base, status: 'environment-error', detail: '探针资源清理失败' }
    if (results.some((result) => result.status === 'failed')) return { ...base, status: 'failed', detail: '探针报告断言失败' }
    if (results.some((result) => result.status === 'error') || execution.code === 2) return { ...base, status: 'environment-error', detail: results.find((result) => result.status === 'error')?.message || '探针执行设施异常' }
    if (results.some((result) => result.status === 'skipped')) return { ...base, status: execution.code === 3 || execution.code === 0 ? 'skipped' : 'environment-error', detail: '探针明确跳过，未作业务通过声明' }
    if (execution.code !== 0 || results.some((result) => result.outcome !== runner.outcome)) return { ...base, status: 'environment-error', detail: '探针退出码或结果用途与声明不一致' }
    const expected = runner.outcome === 'assertion' ? 'passed' : 'completed'
    if (results.some((result) => result.status !== expected)) return { ...base, status: 'environment-error', detail: '诊断完成不能升级为断言通过' }
    return { ...base, status: runner.outcome === 'assertion' ? 'passed' : 'diagnostic-complete' }
  }
  if (runner.protocol === 'probe') {
    const markers = [...text.matchAll(/\[TUREAD-TEST-(OK|FAIL|SKIP)\]/g)].map((match) => match[1])
    if (markers.includes('FAIL')) return { ...base, status: 'failed', detail: '探针失败标记（后续 OK 不覆盖失败）' }
    if (execution.code !== 0) return { ...base, status: 'environment-error', detail: `驱动退出 ${execution.code}` }
    if (markers.includes('SKIP')) return { ...base, status: 'skipped', detail: '探针存在明确跳过，后续 OK 不消除它' }
    if (!markers.includes('OK')) return { ...base, status: 'environment-error', detail: '没有终止标记，拒绝仅按退出 0 通过' }
    return { ...base, status: runner.outcome === 'diagnostic' ? 'diagnostic-complete' : 'passed' }
  }
  if (execution.code !== 0) return { ...base, status: execution.code === 2 ? 'environment-error' : 'failed', detail: `退出码 ${execution.code}` }
  return { ...base, status: runner.outcome === 'diagnostic' ? 'diagnostic-complete' : 'passed', detail: runner.outcome === 'assertion' ? '此入口按退出码判定（如静态编译）；不代表发现或执行了业务用例' : '诊断进程完成，不作业务通过声明' }
}
