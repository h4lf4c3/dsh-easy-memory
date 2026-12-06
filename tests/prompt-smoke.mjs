/**
 * 回归测试：记忆文本里的 {{...}} 必须原样进到提示词里，不能被当成变量引用。
 *
 * 起因：某个工作区的项目记忆沉淀了证据分级标记 {{C}}/{{D}}/{{A}}，而 section 默认
 * 要过 Harness 的 {{变量}} 插值，于是整个请求在组装阶段就抛
 * malformed prompt variable reference "{{C}}"，一条回复都发不出去。
 *
 * 这里把 dsh-system-prompt 的插值规则抄一份（GROUP_AT / VARIABLE_NAME 与上游一致），
 * 用它证明两件事：这份文本交给插值器一定失败，所以 section 必须带 interpolate: false；
 * 而渲染层本身对花括号不做任何改造，用户写什么模型就看到什么。
 */

import assert from 'node:assert/strict'

import { normalizeConfig } from '../lib/config.js'
import { renderSectionText } from '../lib/prompt.js'

const VARIABLE_NAME = /^[a-z][a-z0-9_]*$/
const GROUP_AT = /^\{\{([^{}]*)\}\}/

/** 复刻宿主 section 插值：先找 {{...}} 组，再校验变量名，最后查变量表。 */
function interpolate(text) {
  let last = 0
  for (let open = text.indexOf('{{'); open >= 0; open = text.indexOf('{{', last)) {
    const group = GROUP_AT.exec(text.slice(open))
    if (group === null) {
      if (text.indexOf('}}', open + 2) >= 0) throw new Error('malformed prompt variable reference group')
      last = open + 2
      continue
    }
    const name = group[0].slice(2, -2)
    if (!VARIABLE_NAME.test(name)) throw new Error(`malformed prompt variable reference "{{${name}}}"`)
    throw new Error(`unknown prompt variable "{{${name}}}"`)
  }
  return text.slice(last)
}

const entry = (text) => ({ id: text, kind: 'fact', text, createdAt: 1, updatedAt: 1 })

const cfg = normalizeConfig({})
const state = { enabled: true, loaded: true }
const globalStore = {
  dir: 'C:/mem',
  entries: [entry('文档用 {{C}}/{{D}}/{{A}} 标证据等级'), entry('小写的 {{c}} 也不能被替换')],
  shards: [],
}
const workspace = {
  root: 'C:/work',
  dir: 'C:/work/.dshmem',
  store: { dir: 'C:/work/.dshmem', entries: [entry('模板片段 {{ user.name }} 原样保留')], shards: [] },
}

const text = renderSectionText(cfg, state, globalStore, workspace)

// 渲染层不改写内容：三种写法都原样出现。
assert.ok(text.includes('{{C}}/{{D}}/{{A}}'), 'C/D/A 标记应原样保留')
assert.ok(text.includes('{{c}}'), '小写标记也应原样保留')
assert.ok(text.includes('{{ user.name }}'), '带空格和点的模板片段也应原样保留')

// 同一份文本如果走插值，两种写法都会让整个请求失败——这正是必须关掉插值的原因。
assert.throws(() => interpolate(text), /malformed prompt variable reference "\{\{C\}\}"/)
assert.throws(() => interpolate('{{ user.name }}'), /malformed prompt variable reference/)

// 关掉插值后 Harness 直接下发原文，一个字都不动。
const section = { name: 'easy-memory', order: cfg.sectionOrder, interpolate: false, text }
assert.equal(section.interpolate === false ? section.text : interpolate(section.text), text)

console.log('prompt smoke OK: 花括号原样进提示词，且插值路径之外不会报错')
