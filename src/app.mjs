import { profiles } from './detect.mjs'
import { applyToBoard, scanBoard } from './pcb.mjs'

const get = id => document.getElementById(id)
const rows = get('rows')
const review = get('review')
const status = get('status')
const apply = get('apply')
const scan = get('scan')
const add = get('add')
let snapshot
let candidates = []
let busy = false

function element(tag, content, attributes) {
  const node = document.createElement(tag)
  node.textContent = content || ''
  for (const [key, value] of Object.entries(attributes || {})) node.setAttribute(key, value)
  return node
}

function message(content, error = false) {
  status.textContent = content
  status.dataset.error = String(error)
}

function refreshControls() {
  const count = candidates.filter(row => row.selected).length
  const pending = candidates.filter(row => !row.suggested).length
  get('summary').textContent = candidates.length + ' 对候选 · ' + pending + ' 对待确认 · 已选 ' + count + ' 对'
  scan.disabled = busy
  add.disabled = busy || !snapshot?.names.length
  apply.disabled = busy || !snapshot || !count
  review.disabled = busy
  for (const control of rows.querySelectorAll('input')) control.disabled = busy
}

function checkbox(label, value, change) {
  const input = element('input', '', { type: 'checkbox', 'aria-label': label })
  input.checked = value
  input.addEventListener('change', () => {
    change(input.checked)
    refreshControls()
  })
  return input
}

function textInput(label, list, value, placeholder, change) {
  const input = element('input', '', { type: 'text', 'aria-label': label, list, placeholder, autocomplete: 'off' })
  input.value = value
  input.addEventListener('input', () => change(input.value))
  return input
}

function fillOptions(id, values) {
  get(id).replaceChildren(...values.map(value => element('option', '', { value })))
}

function render() {
  const fragment = document.createDocumentFragment()
  for (const row of candidates) {
    if (review.checked && row.suggested) continue
    const tr = document.createElement('tr')
    const selected = tr.appendChild(element('td'))
    selected.append(checkbox('应用差分对 ' + row.p, row.selected, value => { row.selected = value }))
    const nets = tr.appendChild(element('td'))
    if (row.manual) {
      for (const [key, side] of [['p', 'P'], ['n', 'N']]) {
        const input = textInput(side + ' 网络', 'nets', row[key], '选择 ' + side + ' 网络', value => { row[key] = value })
        input.className = 'pair-input'
        nets.append(input)
      }
    } else {
      for (const [net, side] of [[row.p, 'P'], [row.n, 'N']]) {
        const line = element('div', '', { class: 'net' })
        line.append(element('b', side), document.createTextNode(net))
        nets.append(line)
      }
      const details = element('details')
      details.append(element('summary', '判断依据'), document.createTextNode(row.reason))
      nets.append(details)
    }
    const profile = profiles[row.profile]
    tr.appendChild(element('td', profile.title + (profile.ohms ? ' · ' + profile.ohms + ' Ω' : '')))
    tr.appendChild(element('td')).append(textInput('网络类 ' + row.p, 'classes', row.className, '填写网络类', value => { row.className = value }))
    tr.appendChild(element('td')).append(checkbox('对间等长 ' + row.p, row.matchLength, value => { row.matchLength = value }))
    fragment.append(tr)
  }
  if (!fragment.childNodes.length) {
    fragment.appendChild(element('tr')).append(element('td',
      review.checked ? '没有待确认的候选。' : '没有识别到差分对。可通过「手动添加」选择网络。',
      { colspan: '5', class: 'empty' },
    ))
  }
  rows.replaceChildren(fragment)
  refreshControls()
}

async function reload() {
  if (busy) return
  busy = true
  snapshot = undefined
  candidates = []
  refreshControls()
  message('正在读取 PCB 网络…')
  try {
    if (typeof eda === 'undefined') throw new Error('请在嘉立创 EDA 专业版的 PCB 编辑器内打开。')
    snapshot = await scanBoard(eda)
    candidates = snapshot.rows.map(row => ({ ...row, suggested: row.selected, matchLength: false }))
    get('board').textContent = (snapshot.board.name || '当前 PCB') + ' · ' + snapshot.names.length + ' 个网络'
    get('note').textContent = snapshot.note
    get('note').hidden = !snapshot.note
    fillOptions('nets', snapshot.names)
    fillOptions('classes', [...new Set([...snapshot.classes.map(item => item.name), ...candidates.map(item => item.className).filter(Boolean)])])
    message(candidates.length ? '核对 P/N 和网络类后，应用所选差分对。' : '扫描完成。')
  } catch (error) {
    get('board').textContent = '未读取到 PCB'
    get('note').hidden = true
    message(String(error.message || error), true)
  } finally {
    busy = false
    render()
  }
}

scan.addEventListener('click', reload)
review.addEventListener('change', render)
add.addEventListener('click', () => {
  candidates.unshift({ manual: true, selected: true, suggested: false, p: '', n: '', profile: 'UNKNOWN', className: '', matchLength: false })
  render()
  rows.querySelector('.pair-input')?.focus()
})
apply.addEventListener('click', async () => {
  if (busy || !snapshot) return
  busy = true
  refreshControls()
  message('正在写入并核对 PCB…')
  try {
    const selected = candidates.filter(row => row.selected).map(row => ({ ...row, className: row.className.trim() }))
    const result = await applyToBoard(eda, snapshot, selected)
    message(result.pairs || result.classes || result.lengths
      ? '已核对写入：差分对 ' + result.pairs + '，网络类 ' + result.classes + '，等长组 ' + result.lengths + '。'
      : 'PCB 已包含本次选择。')
  } catch (error) {
    message(String(error.message || error), true)
  } finally {
    busy = false
    refreshControls()
  }
})
void reload()
