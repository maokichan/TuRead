/**
 * 笔记域导航总线（featureNavBus 工厂实例，原手写单例随 R4 三域同形收敛）——
 * 把 NotesFeature 内部的视图历史（列表 ⇄ 详情轴 ⇄ 文档视图）暴露给底面全局件的后退/前进。
 * ChromeControls 按激活域分流（library = libraryNavBus，notes = 本总线，reader = readerNavBus）。
 * 底面后退/前进**恒在**（批1.11 用户定），域内有没有历史是各域自己的事。
 */
import { createFeatureNavBus, type FeatureNavState } from './featureNavBus'

export type NotesNavState = FeatureNavState

export const notesNavBus = createFeatureNavBus()
