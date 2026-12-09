export interface ReaderRect { left: number; top: number; width: number; height: number }

export function tocGutter(section: ReaderRect, stage: ReaderRect): number {
  return Math.max(0, stage.left - section.left - 8)
}

export function continuityFrame(stage: ReaderRect, paper: ReaderRect, scrollLeft: number, scrollTop: number) {
  return { left: stage.left - paper.left + scrollLeft, top: stage.top - paper.top + scrollTop, width: stage.width, height: stage.height }
}
