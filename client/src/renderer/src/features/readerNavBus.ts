/**
 * 阅读域导航总线（featureNavBus 工厂实例，R4 跳转历史接入）——把 ReaderFeature 内部的
 * 跳转后退/前进暴露给底面全局件。ChromeControls 按激活域分流
 * （library = libraryNavBus / notes = notesNavBus / reader = 本总线）。
 * 域间实例独立：后台域不覆盖活动域的处理器（委托 R4 风险项）。
 */
import { createFeatureNavBus } from './featureNavBus'

export const readerNavBus = createFeatureNavBus()
