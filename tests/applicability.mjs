/**
 * 全局记忆适用范围回归测试：
 *   - 旧数据默认值（晋升来的按 source.workspaces，其余按全部）；
 *   - 提示词只显示适用于当前工作区的全局记忆，并给出被隐藏的条数；
 *   - 不适用于当前工作区的条目仍可被 memory_search 搜到，并标明只适用于哪些工作区；
 *   - 面板接口可以修改 appliesTo，并汇总已知工作区；
 *   - 自动晋升出来的全局记忆只默认适用于它出现过的那些工作区。
 */

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'

import { apply } from '../index.js'
import { appliesToOf, sameWorkspace, workspaceKey } from '../lib/applicability.js'

if (process.platform === 'win32') {
  assert.equal(workspaceKey('C:\\Work\\Proj\\'), 'c:/work/proj')
  assert.equal(sameWorkspace('C:\\Work\\Proj\\', 'c:/work/proj/'), true)
}
assert.equal(appliesToOf({}), 'all')
assert.deepEqual(appliesToOf({ source: { via: 'promotion', workspaces: ['A', 'B'] } }), ['A', 'B'])
assert.equal(appliesToOf({ appliesTo: 'all', source: { via: 'promotion', workspaces: ['A'] } }), 'all')
assert.deepEqual(appliesToOf({ appliesTo: [] }), [])

const root = await mkdtemp(join(tmpdir(), 'dsh-easy-memory-scope-'))
const globalDir = join(root, 'global')
const wsA = join(root, 'ws-a')
const wsB = join(root, 'ws-b')
const wsC = join(root, 'ws-c')

function today() {
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

await mkdir(globalDir, { recursive: true })
await writeFile(
  join(globalDir, 'memory.json'),
  JSON.stringify({
    version: 2,
    updatedAt: 1,
    activeDate: today(),
    entries: [
      { id: 'g-all', kind: 'fact', text: 'All workspaces tip', createdAt: 1, updatedAt: 1, hits: 1, tags: [] },
      {
        id: 'g-legacy',
        kind: 'fact',
        text: 'Legacy promoted tip',
        createdAt: 1,
        updatedAt: 2,
        hits: 1,
        tags: ['promoted'],
        source: { via: 'promotion', workspaces: [wsB], at: 1 },
      },
      { id: 'g-none', kind: 'fact', text: 'Nowhere tip', createdAt: 1, updatedAt: 3, hits: 1, tags: [], appliesTo: [] },
    ],
    shards: [],
  }),
  'utf8',
)
await writeFile(
  join(globalDir, 'promotion.json'),
  JSON.stringify({
    version: 2,
    updatedAt: 1,
    entries: {
      'seed-key': {
        key: 'seed-key',
        kind: 'fact',
        text: 'Some ledger tip',
        workspaces: [wsC],
        firstSeen: 1,
        lastSeen: 1,
        promoted: true,
        promotedAt: 1,
      },
    },
  }),
  'utf8',
)

let currentWorkspace = wsA
const tools = []
const commands = []
const routes = []
const disposers = []
const listeners = new Map()
const sections = []
const agentSections = []
const webServer = { register: (route) => (routes.push(route), () => {}) }
const ctx = {
  tools: { register: (definition) => (tools.push(definition), () => {}) },
  commands: { register: (definition) => (commands.push(definition), () => {}) },
  systemPrompt: { section: (definition) => (sections.push(definition), () => {}) },
  workingDirectory: { get: () => currentWorkspace },
  effect(fn) {
    const dispose = fn()
    if (typeof dispose === 'function') disposers.push(dispose)
    return () => {}
  },
  on(event, fn) {
    listeners.set(event, fn)
    return () => {}
  },
  inject(_dependencies, callback) {
    callback({ webServer, effect: (fn) => ctx.effect(fn) })
    return () => {}
  },
  get: () => undefined,
}

function makeAgent() {
  const agentPrompt = { section: (definition) => (agentSections.push(definition), () => {}) }
  const agentCtx = {
    effect: (fn) => {
      const dispose = fn()
      return typeof dispose === 'function' ? dispose : () => {}
    },
    get: (name) => (name === 'systemPrompt' ? agentPrompt : undefined),
  }
  return { id: 'session-scope', session: {}, ctx: agentCtx }
}

async function callRoute(path, body) {
  const route = routes.find((item) => item.path === `/dsh-easy-memory${path}`)
  if (route === undefined) throw new Error(`route not mounted: ${path}`)
  const request = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
  let status = 0
  let payload = ''
  const response = {
    writeHead(code) {
      status = code
    },
    end(chunk) {
      payload = String(chunk)
    },
  }
  await route.handler(request, response)
  return { status, body: payload === '' ? null : JSON.parse(payload) }
}

const originalError = console.error
console.error = () => {}

try {
  apply(ctx, { globalDir, autoDistill: 'off', refreshMs: 3_600_000 })
  await new Promise((resolve) => setTimeout(resolve, 50))

  const agent = makeAgent()
  await listeners.get('agent/created')({ agent })
  assert.equal(agentSections.length, 1)
  const promptText = () => agentSections[0].text()
  const exec = { agent: { id: 'session-scope', session: {} } }
  const tool = (name) => tools.find((item) => item.name === name)

  // --- 面板汇总：旧数据默认值 + 已知工作区来源 ---
  let summary = await callRoute('/summary')
  assert.equal(summary.status, 200)
  const entryOf = (body, id) => body.entries.find((entry) => entry.id === id)
  assert.equal(entryOf(summary.body, 'g-all').appliesTo, 'all')
  assert.deepEqual(entryOf(summary.body, 'g-legacy').appliesTo, [wsB])
  assert.deepEqual(entryOf(summary.body, 'g-none').appliesTo, [])
  for (const expected of [wsA, wsB, wsC]) {
    assert.ok(
      summary.body.workspaces.some((item) => sameWorkspace(item, expected)),
      `workspaces should include ${expected}`,
    )
  }

  // --- 提示词按工作区过滤 ---
  let text = promptText()
  assert.ok(text.includes('All workspaces tip'))
  assert.ok(!text.includes('Legacy promoted tip'))
  assert.ok(!text.includes('Nowhere tip'))
  assert.match(text, /\(2 more global entries apply only to other workspaces/)

  currentWorkspace = wsB
  text = promptText()
  assert.ok(text.includes('All workspaces tip'))
  assert.ok(text.includes('Legacy promoted tip'))
  assert.ok(!text.includes('Nowhere tip'))
  assert.match(text, /\(1 more global entry applies only to other workspaces/)

  // 根上下文没有工作区，只显示“全部工作区”的条目。
  text = sections[0].text()
  assert.ok(text.includes('All workspaces tip'))
  assert.ok(!text.includes('Legacy promoted tip'))
  assert.match(text, /\(2 more global entries apply only to other workspaces/)

  // --- 面板修改适用范围 ---
  currentWorkspace = wsA
  let updated = await callRoute('/update', { id: 'g-all', appliesTo: [wsB] })
  assert.equal(updated.status, 200)
  assert.deepEqual(entryOf(updated.body, 'g-all').appliesTo, [wsB])
  assert.equal(entryOf(updated.body, 'g-all').text, 'All workspaces tip')
  text = promptText()
  assert.ok(!text.includes('All workspaces tip'))
  assert.match(text, /\(3 more global entries apply only to other workspaces/)
  assert.match(text, /- \(empty\)/)

  currentWorkspace = wsB
  text = promptText()
  assert.ok(text.includes('All workspaces tip'))
  assert.ok(text.includes('Legacy promoted tip'))
  assert.match(text, /\(1 more global entry applies only to other workspaces/)

  // 一键改回全部工作区
  updated = await callRoute('/update', { id: 'g-all', appliesTo: 'all' })
  assert.equal(updated.body.entries.find((entry) => entry.id === 'g-all').appliesTo, 'all')
  assert.ok(promptText().includes('All workspaces tip'))

  for (const invalid of [123, 'everywhere', [''], [1]]) {
    const bad = await callRoute('/update', { id: 'g-all', appliesTo: invalid })
    assert.equal(bad.status, 400, `appliesTo=${JSON.stringify(invalid)} should be rejected`)
  }
  assert.equal(entryOf((await callRoute('/summary')).body, 'g-all').appliesTo, 'all')

  // --- 新增时直接带 appliesTo；重复写入不覆盖已有适用范围 ---
  const added = await callRoute('/add', { kind: 'fact', text: 'Route limited tip', appliesTo: [wsB] })
  assert.equal(added.status, 200)
  assert.deepEqual(added.body.entries.find((entry) => entry.text === 'Route limited tip').appliesTo, [wsB])
  const deduped = await tool('memory_write').execute(
    { scope: 'global', kind: 'fact', text: 'Route limited tip' },
    exec,
  )
  assert.equal(deduped.deduped, true)
  const afterDedupe = (await callRoute('/summary')).body
  assert.deepEqual(afterDedupe.entries.find((entry) => entry.text === 'Route limited tip').appliesTo, [wsB])

  // 旧晋升条目没有显式 appliesTo；重复写入时按来源推断出的限制不能被放宽成全部工作区。
  const legacyDedupe = await tool('memory_write').execute(
    { scope: 'global', kind: 'fact', text: 'Legacy promoted tip' },
    exec,
  )
  assert.equal(legacyDedupe.deduped, true)
  assert.deepEqual(entryOf((await callRoute('/summary')).body, 'g-legacy').appliesTo, [wsB])

  // --- 搜索：不适用于当前工作区的条目仍然能找到，并标明适用工作区 ---
  currentWorkspace = wsA
  const searched = await tool('memory_search').execute({ query: 'Route limited tip' }, exec)
  assert.equal(searched.returned, 1)
  assert.equal(searched.entries[0].appliesToAll, false)
  assert.equal(searched.entries[0].appliesHere, false)
  assert.deepEqual(searched.entries[0].appliesTo, [wsB])
  const rendered = tool('memory_search').output.render({}, searched)[0].text
  assert.match(rendered, /not shown in this workspace; applies to: /)
  assert.ok(rendered.includes(wsB))

  const searchedNone = await tool('memory_search').execute({ query: 'Nowhere tip' }, exec)
  assert.equal(searchedNone.returned, 1)
  assert.equal(searchedNone.entries[0].appliesHere, false)
  assert.match(tool('memory_search').output.render({}, searchedNone)[0].text, /applies to: no workspace/)

  currentWorkspace = wsB
  const searchedHere = await tool('memory_search').execute({ query: 'Route limited tip' }, exec)
  assert.equal(searchedHere.entries[0].appliesHere, true)
  assert.ok(!tool('memory_search').output.render({}, searchedHere)[0].text.includes('not shown in this workspace'))

  // --- 自动晋升：默认只适用于它出现过的那些工作区 ---
  currentWorkspace = wsA
  await tool('memory_write').execute({ scope: 'workspace', kind: 'fact', text: 'Repeated cross workspace tip' }, exec)
  currentWorkspace = wsB
  await tool('memory_write').execute({ scope: 'workspace', kind: 'fact', text: 'Repeated cross workspace tip' }, exec)
  summary = await callRoute('/summary')
  const promoted = summary.body.entries.find((entry) => entry.text === 'Repeated cross workspace tip')
  assert.ok(promoted, 'the repeated entry should have been promoted to global')
  assert.ok(Array.isArray(promoted.appliesTo))
  assert.equal(promoted.appliesTo.length, 2)
  assert.ok(promoted.appliesTo.some((item) => sameWorkspace(item, wsA)))
  assert.ok(promoted.appliesTo.some((item) => sameWorkspace(item, wsB)))

  currentWorkspace = wsC
  assert.ok(!promptText().includes('Repeated cross workspace tip'))
  const searchedC = await tool('memory_search').execute({ query: 'Repeated cross workspace' }, exec)
  assert.equal(searchedC.returned, 1)
  assert.equal(searchedC.entries[0].appliesHere, false)
  assert.equal(searchedC.entries[0].appliesTo.length, 2)

  currentWorkspace = wsA
  assert.ok(promptText().includes('Repeated cross workspace tip'))

  console.error = originalError
  console.log('applicability OK: defaults, prompt filtering, search marking, panel update and promotion scope')
} finally {
  console.error = originalError
  for (const dispose of disposers) {
    try {
      dispose()
    } catch {
      /* 清理失败不影响结论 */
    }
  }
  await rm(root, { recursive: true, force: true })
}
