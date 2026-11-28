/**
 * 书库导航总线（featureNavBus 工厂实例，原手写单例随 R4 三域同形收敛）：
 * 把 LibraryFeature 内部的层级后退/前进能力暴露给底面全局件（批1.7 起是 ChromeControls，
 * AppShell 的兄弟组件，props 传递要穿过 Shell 不值当）。
 * LibraryFeature 持有历史栈并 register 处理器 + update 可用性；ChromeControls 只读状态并调 back/forward。
 */
import { createFeatureNavBus, type FeatureNavState } from './featureNavBus'

export type LibraryNavState = FeatureNavState

export const libraryNavBus = createFeatureNavBus()
