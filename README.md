# PCB信号仿真 · PCB Signal Simulator

[中文](#中文) · [English](#english)

> **本项目的代码、文档与仿真模型均由 AI 生成，仅供参考。**
>
> **All code, documentation, and simulation models in this project are AI-generated and provided for reference only.**

## 中文

适用于嘉立创 EDA 专业版的 PCB 扩展。支持差分对与网络类识别、走线阻抗估算，以及 HDMI 1080p60（8-bit）板内通道初筛。

### 构建与安装

使用 Node.js 20 或以上版本。

```bash
npm ci
npm run build
```

在嘉立创 EDA 中打开 **高级 → 扩展管理器 → 导入**，选择 `插件输出目录/pcb-differential-assistant_v*.eext` 并启用。若旧版 v0.3.0 使管理器打不开，按官方说明处理旧扩展后再导入新版。新版清单包含 `keywords` 字段，构建时会检查该字段。 [嘉立创 EDA 错误恢复](https://prodocs.lceda.cn/cn/api/guide/error-handling.html)

### 功能与范围

| 功能 | 用法 |
| --- | --- |
| 扫描差分网络 | 识别 HDMI、USB 和以太网等常见差分对。确认后可写入差分对、网络类或等长网络组。 |
| 走线阻抗估算 | 选择单端网络或一对 P/N，核对端点、叠层和参考地。查看外层直线的线宽、间距、长度与截面阻抗。 |
| HDMI 1080p60 初筛 | 在 PCB 选走线或在面板选 HDMI Type A 差分对。查看板内路径、地铜覆盖、沿程阻抗、差分反射、插入损耗和数据眼图。可逐对计算，也可一次判断整个 HDMI 口。 |
| SPICE 网表导出 | 从 HDMI 结果导出 `.cir`，可在 LTspice 或 ngspice 中复核无损 AC 扫频。 |

HDMI 功能使用分段传输线和通孔寄生模型，适用于可追踪的外层直线与贯穿通孔。报告显示「预计能用」「预计不能用」或「数据不足」。这是基于工程阈值的板内估算，条件包括 100 Ω 差分端口、所选叠层和近似损耗参数。收发器、线缆、串扰和实测结果会影响整机判断。安装包已包含内置求解代码。 [微带模型背景](https://qucs.sourceforge.net/tech/node75.html) · [TI 边耦合微带近似](https://www.ti.com/lit/ug/snla188/snla188.pdf#page=27)

### AI 模型

在 **高级 → PCB信号仿真 → AI 模型 → 配置模型与 API…** 可选择 OpenAI 兼容 Chat Completions、OpenAI Responses、Claude Messages、LM Studio 或 Ollama。联网格式接受官方服务或兼容网关的 HTTPS Base URL，可以读取模型列表，也可以直接填模型 ID。

点「用所选 AI 解读」后，填写 API Key 可将**仿真摘要**发给页面显示的服务。未配置联网 API，或提交时留空密钥，会优先尝试保存的本机模型，再查找本机正在运行的 LM Studio 或 Ollama。到本机服务的请求使用回环地址。没有可用本机模型时，界面会提示启动服务或准备模型。选择「关闭 AI」可停用解读。

扩展记住各格式的地址和模型，密钥仅用于当前请求。嘉立创扩展需允许外部交互，目标服务也要支持跨域。不同 AI 模型负责文字解读，阻抗、眼图和工程初筛由板内求解器计算。

### 其他桌面 AI 使用嘉立创官方 CLI

在同一台电脑打开嘉立创 EDA 专业版并切到目标 PCB。运行 `npm run build` 后，`dist/pcb-signal-cli.js` 可交给官方 CLI 的 `invoke --code-file`。下例适用于 PowerShell，`SESSION_ID` 替换为 `session list` 返回的会话，`USB5` 替换为 `pairs` 返回的接口位号。

```powershell
lceda-pro doctor | Out-String
lceda-pro session list | Out-String
lceda-pro invoke --session SESSION_ID --code-file dist/pcb-signal-cli.js --args '{"operation":"pairs"}' | Out-String
lceda-pro invoke --session SESSION_ID --code-file dist/pcb-signal-cli.js --args '{"operation":"analyze","connector":"USB5","lane":"ALL"}' --timeout 45000 | Out-String
```

`lane` 可选 `CLK`、`D0`、`D1`、`D2` 或 `ALL`。单对分析时可加 `"plotData":true` 获得阻抗曲线、扫频和眼图采样。CLI 返回 JSON，桌面 AI 可读取 `decision`、`channels` 和 `scope`。这两个调用只读 PCB。

支持本地 MCP 的桌面端可把**嘉立创官方 CLI**作为 MCP 服务。把 `command` 改为本机 EDA 可执行文件路径，项目根目录下生成的 `dist/pcb-signal-cli.js` 也建议使用绝对路径传给 `invoke`。国际版将 `lceda-pro` 换成 `easyeda-pro`。 [嘉立创官方 CLI 文档](https://prodocs.lceda.cn/cn/api/guide/cli.html)

```json
{
  "mcpServers": {
    "jlceda-pro": {
      "command": "C:/path/to/lceda-pro.exe",
      "args": ["--mcp", "stdio"]
    }
  }
}
```

## English

A JLCEDA Pro PCB extension for differential-pair and net-class detection, trace impedance estimates, and board-only HDMI 1080p60 (8-bit) channel screening.

### Build and install

Use Node.js 20 or newer.

```bash
npm ci
npm run build
```

In JLCEDA Pro, open **Advanced → Extension Manager → Import**. Import `插件输出目录/pcb-differential-assistant_v*.eext` and enable it. If v0.3.0 prevents the Extension Manager from opening, use the official recovery instructions before importing the updated package. The current build checks for the `keywords` manifest field. [EasyEDA Pro error handling](https://prodocs.lceda.cn/en/api/guide/error-handling.html)

### Features and limits

| Feature | Use |
| --- | --- |
| Differential-pair scan | Find common HDMI, USB, and Ethernet pairs. Review the candidates before creating pairs, net classes, or matched-length groups. |
| Trace impedance | Select a single net or a P/N pair, then verify endpoints, stackup, and reference ground. Review outer-layer straight segments, dimensions, and estimated impedance. |
| HDMI 1080p60 screening | Select a PCB trace or pick an HDMI Type A pair in the panel. Review the routed path, ground coverage, impedance profile, differential S-parameters, and simulated data eye. Screen one pair or the whole port. |
| SPICE export | Export a `.cir` deck for a lossless AC cross-check in LTspice or ngspice. |

HDMI screening uses segmented transmission lines and a lumped through-via model for traceable straight outer-layer routes. It reports “expected to work,” “expected not to work,” or “insufficient data” against engineering screening thresholds. The estimate uses 100 Ω differential ports, the board stackup, and approximate losses. Actual performance depends on the transmitter, receiver, cable, crosstalk, and hardware measurements. The extension bundles its numerical solver. [Microstrip model](https://qucs.sourceforge.net/tech/node75.html) · [TI edge-coupled microstrip approximation](https://www.ti.com/lit/ug/snla188/snla188.pdf#page=27)

### AI models

Open **Advanced → PCB信号仿真 → AI 模型 → 配置模型与 API…**. Choose OpenAI-compatible Chat Completions, OpenAI Responses, Claude Messages, LM Studio, or Ollama. For an online provider, enter its HTTPS Base URL and a model ID. Enter a key to fetch the model list if supported.

The result panel shows the online destination before submission. An API key is used only for that request. With no online API configured, or with the submission key left blank, the extension tries the saved local model and then locally running LM Studio or Ollama. These requests use loopback addresses. An explicit AI-off selection disables interpretation.

The extension saves base URLs and model IDs by format. Online requests send the screening verdict and summary numbers after confirmation. External interaction permission and service-side CORS support are required. The model explains the result generated by the numerical solver.

### Use the official JLCEDA CLI from another desktop AI

Keep JLCEDA Pro open on the target PCB. After `npm run build`, pass `dist/pcb-signal-cli.js` to the official CLI using `invoke --code-file`. Replace `SESSION_ID` with an ID from `session list` and use the connector reference returned by the `pairs` operation. These examples use PowerShell.

```powershell
lceda-pro doctor | Out-String
lceda-pro session list | Out-String
lceda-pro invoke --session SESSION_ID --code-file dist/pcb-signal-cli.js --args '{"operation":"pairs"}' | Out-String
lceda-pro invoke --session SESSION_ID --code-file dist/pcb-signal-cli.js --args '{"operation":"analyze","connector":"USB5","lane":"ALL"}' --timeout 45000 | Out-String
```

Valid lanes are `CLK`, `D0`, `D1`, `D2`, and `ALL`. Add `"plotData":true` to a single-lane request for sampled eye, impedance, and sweep data. The JSON summary includes `decision`, `channels`, and `scope`. Both operations are read-only.

For an AI desktop client that supports local MCP servers, use the **official JLCEDA CLI** with the JSON configuration above. Set `command` to the installed executable and use an absolute path to the built script when calling `invoke`. International clients use `easyeda-pro`. [Official CLI documentation](https://prodocs.lceda.cn/en/api/guide/cli.html)
