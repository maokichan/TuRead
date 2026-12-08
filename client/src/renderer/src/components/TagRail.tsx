export interface ReaderTabItem {
  editionId: string
  title: string
}

/** 首字跳符号：空白/标点/符号都不算「字」（书名号、引号、#、序号点等），数字算文字 */
const GLYPH_SKIP = /[\s\p{P}\p{S}]/u

/** 标签格的静态首字：跳过前导符号取第一个文字字符；空标题/全符号 = 省略号占位 */
export function tagGlyph(title: string): string {
  for (const ch of title) {
    if (!GLYPH_SKIP.test(ch)) return ch
  }
  return '…'
}

import { Marquee } from './Marquee'

export interface TagRailProps {
  tabs: ReaderTabItem[]
  activeId: string | null
  onActivate: (editionId: string) => void
  /** 右键 = 关闭菜单（坐标 + 标签身份；菜单项由宿主组装——关闭/关闭其他要动宿主的标签态） */
  onMenu: (x: number, y: number, editionId: string) => void
}

export function TagRail({ tabs, activeId, onActivate, onMenu }: TagRailProps): React.JSX.Element {
  return (
    <div className="tag-rail" role="tablist" aria-label="閱讀標籤">
      {tabs.map((t) => {
        const active = t.editionId === activeId
        return (
          <button
            key={t.editionId}
            type="button"
            role="tab"
            aria-selected={active}
            aria-current={active ? 'true' : undefined}
            onClick={() => onActivate(t.editionId)}
            onContextMenu={(e) => {
              e.preventDefault()
              onMenu(e.clientX, e.clientY, t.editionId)
            }}
            className={`tag-cell ${active ? 'tag-cell--active' : ''}`}
          >
            {/* 静态首字（grid 居中，与 .feature-nav 同机制）；揭示时交叉淡出 */}
            <span className="tag-cell__glyph" aria-hidden="true">
              {tagGlyph(t.title)}
            </span>
            {/* 揭示层：全题 + 衬底胶囊，越过格界（styles.css .tag-cell__flyout）；
                到上限仍显示不完 → 胶囊内无缝滚动（Marquee 量宽，溢出才滚） */}
            <span className="tag-cell__flyout">
              <Marquee duration={12} pauseOnHover={false}>
                {t.title || '…'}
              </Marquee>
            </span>
          </button>
        )
      })}
    </div>
  )
}
