import { detectPairs, parseNetlist } from './detect.mjs'

export async function currentBoard(api, expected) {
  const board = await api.dmt_Pcb.getCurrentPcbInfo()
  if (!board?.uuid) throw new Error('请打开 PCB 编辑页后重新扫描。')
  if (expected && (board.uuid !== expected.uuid || board.parentProjectUuid !== expected.parentProjectUuid)) {
    throw new Error('当前 PCB 已切换。请重新扫描。')
  }
  return board
}

function readItems(raw, validate, description) {
  if (!raw || typeof raw !== 'object') throw new Error('无法读取' + description + '。')
  const entries = Array.isArray(raw) ? raw.map(item => ['', item]) : Object.entries(raw)
  return entries.map(([key, item]) => {
    if (!item || typeof item !== 'object') throw new Error('客户端返回了未知的' + description + '格式。')
    const record = { ...item, name: item.name || key }
    if (!record.name || !validate(record)) throw new Error('客户端返回了未知的' + description + '格式。')
    return record
  })
}

const readPairs = raw => readItems(raw, item => typeof item.positiveNet === 'string' && typeof item.negativeNet === 'string', '差分对')
const readGroups = (raw, name) => readItems(raw, item => Array.isArray(item.nets) && item.nets.every(net => typeof net === 'string'), name)

export async function readNames(api) {
  const names = await api.pcb_Net.getAllNetsName()
  if (!Array.isArray(names) || !names.every(name => typeof name === 'string')) throw new Error('无法读取 PCB 网络。')
  return [...new Set(names.filter(name => name.trim()))].sort()
}

export async function scanBoard(api) {
  const board = await currentBoard(api)
  const names = await readNames(api)
  const pairs = readPairs(await api.pcb_Drc.getAllDifferentialPairs())
  const classes = readGroups(await api.pcb_Drc.getAllNetClasses(), '网络类')
  let components = []
  let note = ''
  if (names.length) {
    try {
      components = parseNetlist(await api.pcb_Net.getNetlist('JLCEDA'), names)
      if (!components.some(component => component.pins.length)) note = '当前网表没有可用的引脚连接，已按网络名扫描。'
    } catch {
      note = '当前客户端未返回可读的引脚网表，已按网络名扫描。'
    }
  }
  await currentBoard(api, board)
  return { board, names, classes, note, rows: detectPairs(names, components, pairs) }
}

function pairName(p, usedNames) {
  const base = 'DIFF_' + p.toUpperCase().replace(/[^A-Z0-9_]+/g, '_').slice(0, 40)
  let name = base
  let number = 2
  while (usedNames.has(name)) name = base + '_' + number++
  usedNames.add(name)
  return name
}

function groupChange(current, name, nets, description, allowSubset) {
  const found = current.find(item => item.name.toUpperCase() === name.toUpperCase())
  if (!found) return { name, nets, exists: false }
  const missing = nets.filter(net => !found.nets.includes(net))
  if (!missing.length && (allowSubset || found.nets.length === nets.length)) return null
  if (found.nets.some(net => !nets.includes(net))) {
    throw new Error(description + '「' + found.name + '」已有其他成员。请换一个网络类名称，或核对本次勾选的网络。')
  }
  return { name: found.name, nets: missing, exists: true }
}

function makePlan(rows, names, pairs, classes, equalGroups) {
  if (!rows.length) throw new Error('请勾选要应用的差分对。')
  const netSet = new Set(names)
  const assigned = new Set()
  const pairNames = new Set(pairs.map(pair => pair.name.toUpperCase()))
  const existingByNet = new Map(pairs.flatMap(pair => [[pair.positiveNet, pair], [pair.negativeNet, pair]]))
  const additions = []
  const groups = new Map()
  for (const row of rows) {
    const { p, n, className, matchLength } = row
    if (!netSet.has(p) || !netSet.has(n) || p === n) throw new Error('请选择两个有效且不同的 PCB 网络。')
    if (assigned.has(p) || assigned.has(n)) throw new Error('网络被选入多条差分对，请检查 ' + p + ' / ' + n + '。')
    if (!/^[a-z0-9_\u3400-\u9fff-]{1,48}$/i.test(className)) {
      throw new Error(p + ' 的网络类名称需要 1–48 个字，支持中文、字母、数字、下划线和连字符。')
    }
    assigned.add(p)
    assigned.add(n)
    const existing = existingByNet.get(p) || existingByNet.get(n)
    if (existing && (existing.positiveNet !== p || existing.negativeNet !== n)) {
      throw new Error('存在冲突的差分对「' + existing.name + '」。请核对 P/N 和成员。')
    }
    if (!existing) additions.push({ name: pairName(p, pairNames), p, n })
    const key = className.toUpperCase()
    if (!groups.has(key)) groups.set(key, { name: className, nets: [], lengthNets: [] })
    const group = groups.get(key)
    group.nets.push(p, n)
    if (matchLength) group.lengthNets.push(p, n)
  }

  const netClasses = []
  const lengthGroups = []
  for (const { name, nets, lengthNets } of groups.values()) {
    const classUpdate = groupChange(classes, name, nets, '网络类', true)
    if (classUpdate) netClasses.push(classUpdate)
    if (!lengthNets.length) continue
    if (lengthNets.length < 4) throw new Error('「' + name + '」至少需要选择两对线才能建立对间等长组。')
    const lengthUpdate = groupChange(equalGroups, name + '_LEN', lengthNets, '等长组', false)
    if (lengthUpdate) lengthGroups.push(lengthUpdate)
  }
  return { additions, netClasses, lengthGroups }
}

export async function applyToBoard(api, snapshot, rows) {
  await currentBoard(api, snapshot.board)
  const drc = api.pcb_Drc
  const names = await readNames(api)
  const pairs = readPairs(await drc.getAllDifferentialPairs())
  const classes = readGroups(await drc.getAllNetClasses(), '网络类')
  const lengths = rows.some(row => row.matchLength)
    ? readGroups(await drc.getAllEqualLengthNetGroups(), '等长组')
    : []
  const { additions, netClasses, lengthGroups } = makePlan(rows, names, pairs, classes, lengths)
  let completed = 0
  async function write(name, execute, verify) {
    await currentBoard(api, snapshot.board)
    try {
      if ((await execute()) === false || !(await verify())) throw new Error('回读未确认写入')
      completed++
    } catch (error) {
      throw new Error('写入「' + name + '」时停止。已核对 ' + completed + ' 项写入。' + (error.message || error) + '。重新应用会检查已有结果。')
    }
  }
  for (const { name, p, n } of additions) {
    await write(name, () => drc.createDifferentialPair(name, p, n), async () =>
      readPairs(await drc.getAllDifferentialPairs()).some(pair => pair.name === name && pair.positiveNet === p && pair.negativeNet === n))
  }
  for (const { name, nets, exists } of netClasses) {
    await write(name, () => exists ? drc.addNetToNetClass(name, nets) : drc.createNetClass(name, nets, null), async () =>
      readGroups(await drc.getAllNetClasses(), '网络类').some(group => group.name === name && nets.every(net => group.nets.includes(net))))
  }
  for (const { name, nets, exists } of lengthGroups) {
    await write(name, () => exists ? drc.addNetToEqualLengthNetGroup(name, nets) : drc.createEqualLengthNetGroup(name, nets, null), async () =>
      readGroups(await drc.getAllEqualLengthNetGroups(), '等长组').some(group => group.name === name && nets.every(net => group.nets.includes(net))))
  }
  return { pairs: additions.length, classes: netClasses.length, lengths: lengthGroups.length }
}
