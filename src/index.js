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

export function openSignals() {
  return openPanel('/iframe/screening.html', 'signal-screening', '高速信号初筛')
}

export function openModelSettings() {
  return openPanel('/iframe/ai-models.html', 'ai-model-settings', 'AI 模型与 API')
}
