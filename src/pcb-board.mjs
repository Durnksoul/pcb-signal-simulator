export async function currentBoard(api, expected) {
  const board = await api.dmt_Pcb.getCurrentPcbInfo()
  if (!board?.uuid) throw new Error('请打开 PCB 编辑页后重新读取。')
  if (expected && (board.uuid !== expected.uuid || board.parentProjectUuid !== expected.parentProjectUuid)) {
    throw new Error('当前 PCB 已切换，请重新读取。')
  }
  return board
}

export async function readNames(api) {
  const names = await api.pcb_Net.getAllNetsName()
  if (!Array.isArray(names) || !names.every(name => typeof name === 'string')) throw new Error('无法读取 PCB 网络。')
  return [...new Set(names.filter(name => name.trim()))].sort()
}

export async function readPcbSnapshot(api) {
  const board = await currentBoard(api)
  const names = await readNames(api)
  const components = parseNetlist(await api.pcb_Net.getNetlist('JLCEDA'), names)
  let selected = []
  try {
    const items = await api.pcb_SelectControl.getAllSelectedPrimitives()
    selected = [...new Set(items.map(item => item.getState_Net?.() || item.net).filter(Boolean))]
  } catch {
    // The PCB snapshot remains usable without the canvas selection API.
  }
  await currentBoard(api, board)
  return { board, names, components, selected }
}

export function parseNetlist(raw, liveNames) {
  const data = JSON.parse(String(raw).replace(/^\uFEFF/, ''))
  const components = data?.components || data?.component
  if (!components || typeof components !== 'object') throw new Error('网表中没有可读取的器件连接。')
  const names = new Set(liveNames)
  return Object.entries(components).map(([id, item]) => {
    const props = item.props || {}
    const ref = props.Designator || id
    const model = [props.DeviceName, props.FootprintName, props.Name, props.Value, props['Manufacturer Part']].filter(Boolean).join(' ')
    const pins = Object.values(item.pinInfoMap || {}).filter(pin => names.has(pin.net))
    return { ref, model, value: props.Value, partNumber: props['Supplier Part'], pins }
  })
}
