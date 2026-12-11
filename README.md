# PCB信号仿真 · PCB Signal Simulator

[中文](#中文) · [English](#english) · [版本记录 / Changelog](CHANGELOG.md)

> **本项目的代码、文档与仿真模型均由 AI 生成，仅供参考。**
>
> **All code, documentation, and simulation models in this project are AI-generated and provided for reference only.**

## 中文

适用于嘉立创 EDA 专业版的高速信号板内初筛扩展。

### 安装与前置条件

| 使用方式 | 前置条件 |
| --- | --- |
| 直接导入 `.eext` | 嘉立创 EDA **专业版 4.1.105 至 4.x**。已连接到绘有走线的 PCB 编辑页。已通过 CLI 读取的是 4.1.128，较早 4.x 版本需要支持当前网表、圆弧和叠层 API。 |
| 从源码构建 | Node.js 20 或以上版本和 npm。运行下方两条命令。直接导入已构建安装包时无需 Node.js。 |
| 本机 AI 识别 | 启动 LM Studio 或 Ollama，下载并准备至少一个可生成文本的对话模型。LM Studio 启动本机服务并允许跨域，默认地址为 `http://127.0.0.1:1234/v1`。Ollama 保持本机服务运行，默认地址为 `http://127.0.0.1:11434`。 |
| 联网 AI 识别 | 在「AI 模型」中保存支持的 HTTPS Base URL、格式和模型 ID。确认发送时填入有效 API Key。目标服务需支持跨域，嘉立创需允许该扩展外部交互。 |
| 桌面 AI / CLI | 安装含官方 CLI 的嘉立创 EDA 专业版桌面客户端，确认 `lceda-pro doctor` 显示已连接。打开目标 PCB，使用 `session list` 获取会话。 |

阻抗和眼图初筛需要板上实际走线、叠层（铜厚、介质厚度和介电常数）及相应的覆铜数据。扩展内置板内求解器。LTspice 或 ngspice 只用于复核导出的 HDMI SPICE 网表。手动添加和仿真可在无 AI 时使用。

`npm ci` 安装源码构建依赖。PowerShell 若拦截 `npm.ps1`，可用 `npm.cmd`。

```bash
npm ci
npm run build
```

在嘉立创 EDA 中打开 **高级 → 扩展管理器 → 导入**，选择 `插件输出目录/pcb-differential-assistant_v*.eext` 并启用。打开目标 PCB 后，从 **高级 → PCB信号仿真 → 高速信号初筛** 进入。若旧版 v0.3.0 使管理器打不开，按官方说明处理旧扩展后再导入新版。 [嘉立创 EDA 安装](https://prodocs.lceda.cn/cn/api/guide/how-to-install.html) · [错误恢复](https://prodocs.lceda.cn/cn/api/guide/error-handling.html)

预编译安装包位于 [GitHub Releases](https://github.com/Durnksoul/pcb-signal-simulator/releases)。

### 功能与范围

| 功能 | 用法 |
| --- | --- |
| 高速信号初筛 | 面板列出 AI 在当前 PCB 识别、并由网表核对过的已布线接口，以及你手动添加的信号。选择信号后可仿真一个档位，或点「比较各档位」逐行查看判断。RGMII 可选单线。 |
| HDMI 档位 | 可分别调分辨率、刷新率和色深。可以逐对初筛、判断整口和比较整口的常用档位；整口使用三条数据差分对及一条时钟差分对。手动添加时选择与 P/N 相符的 Type A 端口。 |
| SPICE 网表导出 | 从 HDMI 结果导出 `.cir`，可在 LTspice 或 ngspice 中复核无损 AC 扫频。 |

报告给出「预计能用」「预计不能用」「满足所列条件时预计能用」或「数据不足，无法判断能否使用」，并显示具体原因。结果是板内估算，整机还受收发器、线缆和串扰影响。安装包含完整的内置求解代码。 [微带模型背景](https://qucs.sourceforge.net/tech/node75.html) · [TI 边耦合微带近似](https://www.ti.com/lit/ug/snla188/snla188.pdf#page=27)

- **档位**。默认 1080p60 RGB 8-bit。分辨率预设覆盖 720p、1080p、1440p、超宽屏、4K、5K 和 8K。刷新率可选常见影视及电竞档位，也可自行输入。颜色格式支持 RGB / 4:4:4、YCbCr 4:2:0 和 8、10、12-bit 色深。4:2:0 需要两端及 EDID 支持。
- **时序**。常见 CTA 档位使用标称像素时钟，其他档位采用 CVT-RBv2 估算。已知 EDID 像素时钟时可手动填入。求解器按所选档位计算 TMDS 时钟、数据速率和奈奎斯特频率，并按位周期缩放假设边沿。
- **带宽边界**。超过 340 MHz 的 TMDS 字符速率要求两端支持 SCDC 和扰码。TMDS 眼图计算限于 600 MHz 及以下。超限档位会提示另评 FRL 或调整色度及位深。 [AMD HDMI 时钟说明](https://docs.amd.com/r/en-US/pg236-v-hdmi-rx-ss/Clocking) · [HDMI 带宽说明](https://www.hdmi.org/spec2sub/res-bandwidth)

**其他接口档位**覆盖 USB 2.0 LS/FS/HS、USB 3.x 5/10 Gb/s 每通道和双通道档、SATA 1.5/3/6 Gb/s、MIPI CSI/DSI D-PHY 0.5–9 Gb/s 每通道、屏用 7:1 LVDS 的 25–148.5 MHz 像素时钟、DP/eDP RBR–UHBR20、PCIe Gen 1–5、以太网 MDI 与 RGMII 的 10/100/1000 Mb/s。完整档位与 CLI ID 见 [速率预设](src/signal-modes.mjs)。[USB-IF USB 3.2](https://usb.org/usb-32-0) · [MIPI D-PHY](https://www.mipi.org/specifications/d-phy) · [VESA DP 档位](https://vesa.org/wp-content/uploads/2019/11/VESA-DP-Tech-Update-2019-Workshop-Japan.pdf#page=17) · [PCI-SIG PCIe 速率](https://pcisig.com/what-bit-rates-does-pcie-50-specification-support-and-how-does-it-compare-prior-pcie-generations)

**计算模型**。按外层直线、圆弧、焊盘形状和贯穿过孔还原实际走线，包含可确认的串阻、隔直电容、开路支线及接电阻、电容或已建模 ESD 的一级支线。回流开口按轨迹采样，用同一参考层到附近地铜的横向距离做典型和保守估算。探查范围为 2.5 mm。过孔按板厚、孔径、避空和最近地过孔建模；避空不全或地过孔超过 3 mm 时列出复核条件。长开口、复杂分支、断线、不对称串联件及未知器件会列明无法判断的原因。

**接口条件**。USB 2.0 检查两个方向。USB 3.x 5 Gb/s 额外给出 USB-IF 参考均衡的敏感度结果；双通道档和更高速档需核对其他通道和收发器。D-PHY 的结果覆盖 HS，识别到 GM8775C 时应用 1 Gb/s/通道上限。以太网 MDI 报告所选铜段的频响，磁性器件和网线需按档位确认。RGMII 按 CMOS 负载估算，报告已识别的 RTL8211F 延时绑带，仍需核对两方向的 MAC/PHY 配置与 setup/hold。PHY 参考时钟可选 25/125 MHz。 [USB-IF 参考均衡](https://www.usb.org/sites/default/files/USB_Superspeed_Equalizer_Design_Guidelines_2011-06-10.pdf#page=9) · [TI RGMII 时序](https://www.ti.com/lit/an/snla243/snla243.pdf)

**保护器件**。内置 RCLAMP0524P、0402ESDA-05N 和 ESD5344D 的等效电容/寄生模型。报告中的典型与保守电容用于比较余量。保守假设值可高于资料表中的典型值。 [RCLAMP0524P](https://file.elecfans.com/web1/M00/ED/12/o4YBAGCKTdGAP8YxAG8cA9AKB8k447.pdf#page=2) · [0402ESDA-05N](https://www.lcsc.com/product-detail/Diodes-ESD_Bourne-Semicon-Shenzhen-0402ESDA-05N_C316049.html)

### AI 模型

在 **高级 → PCB信号仿真 → AI 模型 → 配置模型与 API…** 可选择 OpenAI 兼容 Chat Completions、OpenAI Responses、Claude Messages、LM Studio 或 Ollama。联网格式接受官方服务或兼容网关的 HTTPS Base URL，可以读取模型列表，也可以直接填模型 ID。

打开面板时，本机模式会识别已布线信号。联网模式在显示目标服务后，需要点「用所选 AI 识别」确认。识别会用到网名、位号、部分型号、引脚号及连接关系。HDMI 结果页的「用所选 AI 解读」只提交仿真摘要。未配置联网 API 或密钥留空时尝试本机模型。选择「关闭 AI」可停用识别和解读，继续使用手动添加。

扩展记住各格式的地址和模型，密钥仅用于当前请求。嘉立创扩展需允许外部交互，目标服务也要支持跨域。不同 AI 模型负责文字解读，阻抗、眼图和工程初筛由板内求解器计算。

### 其他桌面 AI 使用嘉立创官方 CLI

在同一台电脑打开嘉立创 EDA 专业版并切到目标 PCB。运行 `npm run build` 后，`dist/pcb-signal-cli.js` 可交给官方 CLI 的 `invoke --code-file`。下例适用于 PowerShell，`SESSION_ID` 替换为 `session list` 返回的会话，`USB5` 替换为 `pairs` 返回的接口位号。

```powershell
lceda-pro doctor | Out-String
lceda-pro session list | Out-String
lceda-pro invoke --session SESSION_ID --code-file dist/pcb-signal-cli.js --args '{"operation":"pairs"}' | Out-String
lceda-pro invoke --session SESSION_ID --code-file dist/pcb-signal-cli.js --args '{"operation":"analyze","connector":"USB5","lane":"ALL","mode":{"resolution":"4k","refreshHz":60}}' --timeout 45000 | Out-String
```

`lane` 可选 `CLK`、`D0`、`D1`、`D2` 或 `ALL`。省略 `mode` 时使用 1080p60 RGB 8-bit。指定 `"mode":"ALL"` 时返回常用档位及每档的通道结果。单档也可以用对象指定 `color`（`rgb` 或 `y420`）、`depth`（8、10 或 12）或手填 `pixelClockMHz`。单对、单档分析可加 `"plotData":true` 获得阻抗曲线、扫频和眼图采样。 [HDMI 档位 ID](src/hdmi-mode.mjs)

其他高速接口使用下面两个只读操作。用 `signals` 返回的 `protocol`、`id` 以及可选的档位 ID 构建第二条命令。加 `"plotData":true` 可返回图表数据。

```powershell
lceda-pro invoke --session SESSION_ID --code-file dist/pcb-signal-cli.js --args '{"operation":"signals","protocol":"usb2"}' | Out-String
lceda-pro invoke --session SESSION_ID --code-file dist/pcb-signal-cli.js --args '{"operation":"analyze-signal","protocol":"usb2","signal":"USB3_HOST1_DP","mode":"high"}' --timeout 45000 | Out-String
```

HDMI 与其他接口都支持 `"mode":"ALL"`，返回 `modes[]`。单档响应包含 `decision`（`works`、`fails`、`conditional` 或 `unknown`）、`verdict`、`conditions` 和 `limits`，HDMI 的分路线条件在 `channels[]` 内。运行整口多档可提高 `--timeout` 至 120000。

使用 `{"operation":"inventory"}` 可只读导出已布线的网名与引脚关系，CLI 不会把这些数据发给模型。面板内的 AI 识别另行使用「AI 模型」配置。

### 复现验证

`npm test` 可离线复核 AI 识别格式、手动录入、偏心焊盘、过孔连接、回流开口、ESD 电容和 RGMII 绑带。要复核自己的 PCB，先「重新读取 PCB」，再选一条信号比较档位，最后按需手动补充。版本变更与验证范围见 [版本记录](CHANGELOG.md)。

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

A JLCEDA Pro extension for board-only high-speed signal screening.

### Prerequisites and installation

- **Install an existing `.eext`**. JLCEDA Pro 4.1.105 through 4.x with the target PCB open. The live CLI was checked on 4.1.128. Older builds must expose the required PCB APIs for netlists, arcs, and stackups.
- **Build from source**. Node.js 20+ and npm. The installed extension includes its numerical solver. LTspice or ngspice is optional for checking exported HDMI decks.
- **Local AI**. Run LM Studio or Ollama with a downloaded text model and a reachable loopback API. Enable cross-origin access when required by the local service. Manual entry remains available without AI.
- **Remote AI**. Save the HTTPS API URL, format, and model ID in **AI 模型**. Confirm the destination and enter a key when running recognition. A blank key uses the local model fallback.
- **CLI integration**. Install the JLCEDA Pro desktop client with the official CLI and check the connection with `lceda-pro doctor`.

PCB screening requires actual routed copper, reference pours, and the board stackup parameters.

```bash
npm ci
npm run build
```

In JLCEDA Pro, open **Advanced → Extension Manager → Import**. Import `插件输出目录/pcb-differential-assistant_v*.eext` and enable it. Open a PCB, then choose **Advanced → PCB信号仿真 → 高速信号初筛**. If v0.3.0 prevents the Extension Manager from opening, use the official recovery instructions before importing the update. [EasyEDA Pro error handling](https://prodocs.lceda.cn/en/api/guide/error-handling.html)

Download a prebuilt package from [GitHub Releases](https://github.com/Durnksoul/pcb-signal-simulator/releases).

### Features and limits

| Feature | Use |
| --- | --- |
| High-speed signal screening | The selector lists routed signals detected by the selected AI and checked against the active PCB netlist, plus manually added signals. Screen a chosen preset or use the comparison table for all presets. |
| HDMI timing | Change resolution, refresh rate, and color depth. Screen a pair, the whole Type A port, or compare the port across common presets. |
| SPICE export | Export a `.cir` deck for a lossless AC cross-check in LTspice or ngspice. |

Reports distinguish “expected to work,” “expected not to work,” “expected to work under the listed conditions,” and “insufficient data.” Results screen the PCB channel. Actual performance depends on the transmitter, receiver, cable, and crosstalk. The extension bundles its numerical solver. [Microstrip model](https://qucs.sourceforge.net/tech/node75.html) · [TI edge-coupled microstrip approximation](https://www.ti.com/lit/ug/snla188/snla188.pdf#page=27)

- **Display modes**. The default is 1080p60 RGB 8-bit. Resolution presets include 720p, 1080p, 1440p, ultrawide, 4K, 5K, and 8K. Choose a common refresh rate or enter your own. Choose RGB / 4:4:4 or YCbCr 4:2:0 and 8-, 10-, or 12-bit depth. Both endpoints and the EDID must support 4:2:0.
- **Timing**. Standard CTA modes use nominal pixel clocks. Other combinations use a CVT-RBv2 estimate. An EDID pixel clock can override the estimate. The selected timing determines TMDS rate, clock, and Nyquist frequency. Assumed source edges scale with the unit interval.
- **Bandwidth limits**. Above a 340 MHz TMDS character rate, the endpoints need SCDC and scrambling. TMDS eye estimation covers character rates up to 600 MHz. Modes above that limit are marked for a separate FRL assessment or a different color format or depth. [AMD HDMI clocking](https://docs.amd.com/r/en-US/pg236-v-hdmi-rx-ss/Clocking) · [HDMI bandwidth overview](https://www.hdmi.org/spec2sub/res-bandwidth)

**Other interfaces and presets** include USB 2.0 LS/FS/HS, USB 3.x 5/10 Gb/s per lane and dual-lane presets, SATA 1.5/3/6 Gb/s, MIPI CSI/DSI D-PHY at 0.5–9 Gb/s per lane, 7:1 panel LVDS at 25–148.5 MHz pixel clocks, DP/eDP RBR–UHBR20, PCIe Gen 1–5, and Ethernet MDI and RGMII at 10/100/1000 Mb/s. See [the preset definitions and CLI IDs](src/signal-modes.mjs).

**Model coverage**. The solver follows outer-layer lines, arcs, pads, and through vias. It models series resistors and coupling capacitors, open stubs, simple loaded branches, and RCLAMP0524P, 0402ESDA-05N, and ESD5344D protection devices. It samples return-plane openings, searches up to 2.5 mm laterally for known ground copper, and estimates via parasitics from the stackup, clearance, and nearest return via. Typical and conservative cases indicate sensitivity. Complex branching and missing geometry or models are reported explicitly.

**Link conditions**. USB 2.0 is screened in both directions. USB 3.x Gen 1 includes a reference equalizer sensitivity case. D-PHY covers HS signaling and applies the 1 Gb/s per lane limit when it sees a GM8775C endpoint. Ethernet MDI results cover the selected copper segment. RGMII lists detected RTL8211F delay straps and the remaining firmware and setup/hold checks. PHY reference clock presets cover 25 and 125 MHz. [USB-IF reference equalizer](https://www.usb.org/sites/default/files/USB_Superspeed_Equalizer_Design_Guidelines_2011-06-10.pdf#page=9) · [TI RGMII timing](https://www.ti.com/lit/an/snla243/snla243.pdf)

### AI models

Open **Advanced → PCB信号仿真 → AI 模型 → 配置模型与 API…**. Choose OpenAI-compatible Chat Completions, OpenAI Responses, Claude Messages, LM Studio, or Ollama. For an online provider, enter its HTTPS Base URL and a model ID. Enter a key to fetch the model list if supported.

The panel shows the remote recognition destination before submission. Recognition uses routed net names, component references, abbreviated part details and pin connections. An API key is used only for the current request. With no online API configured or a blank key, the extension tries the saved local model and then locally running LM Studio or Ollama. An explicit AI-off selection disables detection and interpretation.

The extension saves base URLs and model IDs by format. HDMI result interpretation submits the screening verdict and summary numbers after confirmation. External interaction permission and service-side CORS support are required. The numerical solver calculates the screening result.

### Use the official JLCEDA CLI from another desktop AI

Keep JLCEDA Pro open on the target PCB. After `npm run build`, pass `dist/pcb-signal-cli.js` to the official CLI using `invoke --code-file`. Replace `SESSION_ID` with an ID from `session list` and use the connector reference returned by the `pairs` operation. These examples use PowerShell.

```powershell
lceda-pro doctor | Out-String
lceda-pro session list | Out-String
lceda-pro invoke --session SESSION_ID --code-file dist/pcb-signal-cli.js --args '{"operation":"pairs"}' | Out-String
lceda-pro invoke --session SESSION_ID --code-file dist/pcb-signal-cli.js --args '{"operation":"analyze","connector":"USB5","lane":"ALL","mode":{"resolution":"4k","refreshHz":60}}' --timeout 45000 | Out-String
```

Valid lanes are `CLK`, `D0`, `D1`, `D2`, and `ALL`. Omitting `mode` selects 1080p60 RGB 8-bit. Use `mode.color` (`rgb` or `y420`), `mode.depth` (8, 10, or 12), and optionally `mode.pixelClockMHz`. See [the available resolution IDs](src/hdmi-mode.mjs). Add `"plotData":true` to a single-lane request for sampled eye, impedance, and sweep data. The JSON summary includes `mode`, `decision`, `channels`, and `scope`. Both operations are read-only.

For other interfaces, use the two read-only commands in the Chinese section. Pass the `protocol` and `id` returned by `signals` as `protocol` and `signal` to `analyze-signal`. Use `"mode":"ALL"` with either HDMI `analyze` or `analyze-signal` to obtain a preset list under `modes`. Single-mode responses include a decision and applicable conditions or data limits. HDMI reports lane-specific conditions inside `channels`.

Run `npm test` for offline recognition, geometry, ESD, return-path, and RGMII checks. See the [changelog](CHANGELOG.md) for the scope of live validation.

For an AI desktop client that supports local MCP servers, use the **official JLCEDA CLI** with the JSON configuration above. Set `command` to the installed executable and use an absolute path to the built script when calling `invoke`. International clients use `easyeda-pro`. [Official CLI documentation](https://prodocs.lceda.cn/en/api/guide/cli.html)
