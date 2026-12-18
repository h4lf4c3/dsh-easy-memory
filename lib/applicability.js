/**
 * 全局记忆的适用范围：'all' 表示所有工作区；字符串数组表示只在列出的工作区里显示。
 * 旧数据没有 appliesTo 字段时，晋升来的按 source.workspaces 推断，其余按“全部”处理。
 */

/** 工作区路径的比较键：统一斜杠、去掉末尾分隔符，Windows 下忽略大小写。 */
export function workspaceKey(value) {
  if (typeof value !== 'string') return ''
  let path = value.trim().replace(/\\/g, '/')
  if (path === '') return ''
  while (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1)
  if (/^[a-z]:$/i.test(path)) path += '/'
  return process.platform === 'win32' ? path.toLowerCase() : path
}

/** 两个路径是否指向同一个工作区。 */
export function sameWorkspace(a, b) {
  const left = workspaceKey(a)
  if (left === '') return false
  return left === workspaceKey(b)
}

/**
 * 校验并整理 appliesTo 的输入。
 * @returns {'all' | string[] | undefined} undefined 表示调用方没有指定。
 */
export function normalizeAppliesTo(value) {
  if (value === undefined) return undefined
  if (value === 'all') return 'all'
  if (!Array.isArray(value)) throw new Error('appliesTo must be "all" or an array of workspace paths')
  const out = []
  const seen = new Set()
  for (const item of value) {
    if (typeof item !== 'string' || item.trim() === '') {
      throw new Error('appliesTo must contain non-empty workspace path strings')
    }
    const root = item.trim()
    const key = workspaceKey(root)
    if (key === '' || seen.has(key)) continue
    seen.add(key)
    out.push(root)
  }
  return out
}

/** 一条记忆实际生效的适用范围。缺字段的旧数据在这里兼容。 */
export function appliesToOf(entry) {
  if (entry !== null && typeof entry === 'object' && entry.appliesTo !== undefined) {
    try {
      const normalized = normalizeAppliesTo(entry.appliesTo)
      if (normalized !== undefined) return normalized
    } catch {
      /* 坏数据按未设置处理，不让一条记忆拖垮整次注入 */
    }
  }
  const source = entry?.source
  if (source?.via === 'promotion' && Array.isArray(source.workspaces) && source.workspaces.length > 0) {
    try {
      const normalized = normalizeAppliesTo(source.workspaces)
      if (Array.isArray(normalized) && normalized.length > 0) return normalized
    } catch {
      /* 同上 */
    }
  }
  return 'all'
}

/** 这条全局记忆是否应该在 root 这个工作区里自动显示；root 为空时只放行“全部”。 */
export function appliesToWorkspace(entry, root) {
  const scope = appliesToOf(entry)
  if (scope === 'all') return true
  const key = workspaceKey(root)
  if (key === '') return false
  return scope.some((item) => workspaceKey(item) === key)
}

/** 展示用的短名：取路径的最后一段。 */
export function workspaceShortName(root) {
  const parts = String(root).split(/[\\/]+/).filter((part) => part !== '')
  return parts.length === 0 ? String(root) : parts[parts.length - 1]
}
