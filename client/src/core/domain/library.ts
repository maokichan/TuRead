export const PERSONAL_LIBRARY_ID = 'default'

export function pathKey(path: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '') || (path.startsWith('/') ? '/' : '')
  return /^[a-z]:/i.test(normalized) || normalized.startsWith('//')
    ? normalized.toLowerCase()
    : normalized
}

export function pathWithin(path: string, root: string): boolean {
  const key = pathKey(path)
  const parent = pathKey(root)
  return key === parent || key.startsWith(parent === '/' ? '/' : `${parent}/`)
}
