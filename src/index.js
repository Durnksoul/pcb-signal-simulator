export function activate() {}

async function openPanel(page, id, title) {
  try {
    const shown = await eda.sys_IFrame.openIFrame(page, 960, 620, id, {
      title,
      maximizeButton: true,
      grayscaleMask: true,
    })
    if (shown === false && !(await eda.sys_IFrame.showIFrame(id))) throw new Error('无法打开扩展窗口。')
  } catch (error) {
    eda.sys_Dialog.showInformationMessage(String(error?.message || error), title, '关闭')
  }
}

export function openAssistant() {
  return openPanel('/iframe/index.html', 'diff-net-review', '差分网络助手')
}

export function openImpedance() {
  return openPanel('/iframe/impedance.html', 'trace-impedance', '走线阻抗估算')
}

export function openHdmi() {
  return openPanel('/iframe/hdmi.html', 'hdmi-channel', 'HDMI 1080p60 初筛')
}

export function openModelSettings() {
  return openPanel('/iframe/ai-models.html', 'ai-model-settings', 'AI 模型与 API')
}
