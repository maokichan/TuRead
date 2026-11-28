/**
 * IBookPicker 适配器（渲染进程侧）—— 经桥转发到主进程的 Electron 对话框与目录扫描。
 * 依据：client/docs/interactions.md §10；端口契约见 core/ports/picker.ts。
 */
import type { IBookPicker, EbookListing } from '@core/ports/picker'
import { IPC, type TureadBridge } from '@shared/ipc'

export class IpcPickerAdapter implements IBookPicker {
  constructor(private bridge: TureadBridge) {}

  async pickFiles(): Promise<string[]> {
    return (await this.bridge.invoke(IPC.pickerPickFiles)) as string[]
  }

  async pickDirectory(): Promise<string | null> {
    return (await this.bridge.invoke(IPC.pickerPickDirectory)) as string | null
  }

  async listEbooks(dir: string, recursive: boolean): Promise<EbookListing> {
    return (await this.bridge.invoke(IPC.pickerListEbooks, { dir, recursive })) as EbookListing
  }

  async pathExists(path: string): Promise<boolean> {
    return (await this.bridge.invoke(IPC.fsPathExists, path)) as boolean
  }

  async readFile(path: string): Promise<ArrayBuffer> {
    return (await this.bridge.invoke(IPC.fsReadFile, path)) as ArrayBuffer
  }

  async saveBookCopy(bytes: ArrayBuffer, fileName: string): Promise<string> {
    return (await this.bridge.invoke(IPC.fsSaveBookCopy, { bytes, fileName })) as string
  }

  async listSubdirectories(dir: string): Promise<Array<{ name: string; path: string }>> {
    return (await this.bridge.invoke(IPC.fsListDirectories, dir)) as Array<{
      name: string
      path: string
    }>
  }
}
