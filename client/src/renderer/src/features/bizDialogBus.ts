/**
 * 业务错误弹窗总线（chromeSearchBus 同款模块单例）——「错误二分与弹窗通道」的 UI 面。
 *
 * 错误二分（core/domain/errors）：业务错误（领域说得出名字的结果，带人话）必达用户，
 * 承载 = 弹窗（用户定，形态可迭代）；程序错误不走这里（fileLog 全量带堆栈，用户只见
 * 兜底话术 bizMessage）。Feature / 用例监听点 catch 到业务级失败 → push 进队列；
 * AppShell 经 useSyncExternalStore 订阅、渲染 BizErrorDialog，关一条自动接下一条。
 */
export interface BizAlert {
  /** 弹窗标题（业务名，如「掃描對賬有檔案讀取失敗」） */
  title: string
  /** 人话正文（每条一行；调用方负责截断——弹窗不做滚动分页） */
  lines: string[]
}

const queue: BizAlert[] = []
const subs = new Set<() => void>()

function emit(): void {
  subs.forEach((f) => f())
}

export const bizDialogBus = {
  /** 请求弹一条业务提示（排队；当前有弹窗时后来者等下一条被关掉再上） */
  push(a: BizAlert): void {
    queue.push(a)
    emit()
  },
  /** 当前应显示的一条（null = 无）；快照恒定引用，配 useSyncExternalStore */
  current(): BizAlert | null {
    return queue[0] ?? null
  },
  /** 关闭当前一条（余下自动顶上） */
  dismiss(): void {
    queue.shift()
    emit()
  },
  subscribe(fn: () => void): () => void {
    subs.add(fn)
    return () => {
      subs.delete(fn)
    }
  }
}
