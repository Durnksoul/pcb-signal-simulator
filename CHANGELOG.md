# 版本记录 · Changelog

## 未发布 · Unreleased

- **USB-C 的 USB 2.0 自动识别与双插向仿真**。按连接器 A6/B6 和 A7/B7 的实际网表查找差分对，支持 `D+`、`D-` 等通用网名。两种插向分别还原主线及另一侧的开路支线，把支线换层、过孔、焊盘与回流开口计入模型。每个速率档展示两种插向的结论，眼图和频响图可切换插向。
- **Automatic USB-C USB 2.0 discovery and dual-orientation screening**. Recognize generic data-net names by the receptacle pin mapping, then simulate both orientations with their actual open stubs, through vias, pad loads, and return-path gaps. Each preset reports both verdicts, with switchable plots.
- **本地识别优先**。打开或刷新面板先列出网表核对过的本地候选。选中的未知信号，或带高速网名与引脚线索但规则未识别的信号，会自动交给已配置的 Codex 或本机文本模型补认。AI 运行期间可初筛已列出的通道。
- **缩短 Codex 识别回复**。桥接给常见候选编号，Codex 只返回确认的编号和新增结果，扩展仍核对原始网表。识别、分档仿真和缓存流程保持兼容。
- **Local-first discovery and shorter Codex output**. Show verified local candidates immediately. Automatically send unresolved selected nets or unresolved high-speed hints to Codex or the configured local model. Codex approves numbered candidates and supplies additional signals when needed.

验证记录。23 项本地测试通过。用嘉立创 EDA 专业版 4.1.128 的官方 CLI 自动识别实板上的 USB-C 数据对，完成三个速率档的双插向仿真并核对两个插向的眼图数据。结果保留回流路径无法确认时的「数据不足」判断。

Verification covered 23 local tests and automatic discovery on a live PCB through the official JLCEDA Pro 4.1.128 CLI. Both orientations were simulated at all three USB 2.0 rates. Eye traces were verified for each orientation. The report retained the insufficient-data verdict where the return path could not be confirmed.

## v0.8.1

- **缩小 Codex 识别范围**。可只识别 PCB 上已选中的走线。网名能明确配对时，自动补上差分对另一侧。返回结果仍通过当前 PCB 网表核对。
- **复用识别结果**。本机桥接运行期间，同一模型收到完全相同的识别输入时，直接复用缓存。切换仿真档位继续由本地求解器计算。
- **Scoped recognition and caching**. Recognize selected routed nets and their known partners, or reuse a previous result for identical input and model while the bridge is running.

## v0.8.0

- **扩展内接入 Codex**。在「AI 模型」选择 Codex 并连接 ChatGPT 账号后，从嘉立创扩展内发起信号识别。返回结果仍通过当前 PCB 网表校验。HDMI 仿真摘要也可交给 Codex 解读。
- **本机桥接**。使用预装的官方 Codex 程序和它的登录状态。扩展只发送待识别的网表摘要或待解读的仿真摘要。README 提供双语启动和账号连接说明。

- 桌面 Codex 可使用已登录的 ChatGPT 账号识别当前 PCB 的高速信号。嘉立创官方 CLI 增加 `verify-signals`，并支持按已核对的网名进行分档初筛。核对和初筛都可校验 PCB 标识。
- 增加 `npm run build:cli`、Codex 项目指引和双语接入说明。
- Codex desktop can read the active PCB via the official JLCEDA CLI. New CLI operations verify model-proposed net selections and screen their presets. Added a CLI-only build and bilingual setup instructions.
- The extension can use Codex directly for signal recognition and HDMI report interpretation through a loopback bridge. Official Codex handles the ChatGPT account sign-in.

验证记录。15 项离线测试通过。用嘉立创 EDA 专业版 4.1.128 的编辑器 API 跑通扩展同款 Codex 识别链路，当前实板的整板请求约 148 秒完成，并将识别出的 USB 2.0 差分对送入 480 Mb/s 初筛。验证了本机已有的 ChatGPT 登录状态，客户端安装界面与扩展市场本次未实测。

Fifteen offline tests passed. The extension's recognition path was exercised through the JLCEDA Pro 4.1.128 editor API with an existing ChatGPT sign-in. The live board request completed in about 148 seconds and the recognized USB 2.0 pair proceeded to 480 Mb/s screening. Client installation and the Extension Manager were outside this run.

## v0.7.0

- **回流开口和换层入模**。根据实际叠层、参考层、覆铜边缘、避空和回流过孔估算典型与保守的信号。报告列出主线和支线的回流开口长度，以及无法确认的部分。
- **计算 ESD、串联器件和支线**。沿实际铜线定位负载，建模 RCLAMP0524P、0402ESDA-05N、ESD5344D、可识别的串阻和隔直电容，以及简单开路和有终端的支线。支持偏心焊盘接触、过孔焊盘接触和重叠铜线合并。
- **按档位给出判断**。其他接口可一键比较所选信号的全部预设；HDMI 可比较整口的常用视频档位，保留独立分辨率、刷新率和 EDID 时钟。CLI 的 `mode: "ALL"` 输出多档判断和条件。
- **按接口说明条件**。USB 2.0 检查双向眼图，USB 3.x 5 Gb/s 额外估算参考均衡。MIPI 检查 GM8775C 的速率上限。以太网区分 MDI 铜段和整口，RGMII 列出可识别的延时绑带和需要核对的软件设置，PHY 参考时钟有 25/125 MHz 两档。
- **延续 AI 识别与手动添加**。AI 仍通过所选联网服务或本机文本模型识别板上的已布线信号，网表复核后再加入列表。界面和 CLI 使用同一数值模型。

验证记录。11 项离线测试通过；使用嘉立创 EDA 专业版 4.1.128 的官方 CLI，只读还原实板上的 56 条候选通道，覆盖 HDMI、USB、MIPI、LVDS、以太网和 PHY 参考时钟。安装包通过 CRC 和 manifest 检查。客户端导入、扩展管理器、联网模型与实物通信未实测。

- **Return paths and copper topology**. The solver includes lateral reference-plane openings, via parasitics, supported ESD networks, series components, and simple open or loaded branches at their actual positions.
- **Per-preset verdicts**. Compare a signal across presets or an HDMI port across common video modes. The official CLI adapter supports `mode: "ALL"`.
- **Protocol-specific conditions**. USB 2.0 uses both directions. USB 3.x Gen 1 includes a reference equalizer case. RGMII reports detectable delay straps and required firmware and timing checks. AI recognition and manual entry share the same numerical screening.

Verification covered 11 offline tests, 56 candidate routes read through the official CLI in JLCEDA Pro 4.1.128, and package CRC and manifest checks. Client import, the Extension Manager, live model calls, and hardware links remain untested.

## v0.6.0

- **菜单合并**。HDMI 和其他接口统一从「高速信号初筛」打开。HDMI 保留分辨率、刷新率、色深、手填像素时钟、整口初筛及 SPICE 导出。
- **AI 识别当前 PCB**。使用「AI 模型」中选定的服务，读取板上已布线网络、器件和引脚关系，只把通过网表核对的信号列在面板里。未布线的预留网络不会自动出现。联网识别需在面板确认。密钥留空时尝试本机模型。
- **手动添加**。模型漏识别、不可用或关闭时，可从当前板的网名中选单端信号或 P/N 差分对。HDMI 以所选 Type A 连接器的真实引脚映射为准。
- **数据不足的依据**。结果展示不能确认地铜的走线长度、涉及参考层及门限。对分支拓扑、走线末端异常及缺少器件寄生模型分别提示。
- **安装与复现**。README 按直接导入、源码构建、本机 AI、联网 API 和桌面 CLI 说明前置条件。加入可运行的识别、错配过滤、手动添加及模型格式测试。

验证记录。已用嘉立创 EDA 专业版 4.1.128 的官方 CLI 读取当前 PCB，核对已布线信号及预留网络，并复算 HDMI 1080p60 和多组高速信号。模型调用格式、空密钥回落、网表结果校验及回流提示通过离线测试。联网模型实调及客户端导入界面未验证。

- **Unified screening**. HDMI timing controls and other protocols share the High-speed Signal Screening panel.
- **AI detection**. The selected model proposes routed signals for the active PCB. The selector lists results verified against its netlist. Remote recognition requires confirmation.
- **Manual entry**. Choose actual PCB nets when detection misses a signal or a model is unavailable. The README documents prerequisites and validation commands.
- **Uncertainty details**. Reports show the length and reference layers of unconfirmed return paths. Branches, incomplete topology, and missing component models have separate messages.

## v0.5.0

- 增加 USB 2.0/3.x、MIPI CSI/DSI D-PHY、LVDS、DP/eDP、PCIe、SATA 和以太网 MDI/RGMII 的分档初筛。增加 CLI 的 `signals` 与 `analyze-signal`。
- Added speed presets and PCB-only screening for USB, MIPI D-PHY, LVDS, DP/eDP, PCIe, SATA, and Ethernet. Added read-only CLI operations.

## v0.4.0

- HDMI 初筛支持独立选择分辨率与刷新率。移除独立的差分网络扫描和走线阻抗估算入口。
- Added independent HDMI resolution and refresh presets. Retired the standalone differential-net scan and impedance menu entries.

## v0.3.3

- 增加 HDMI 板内通道初筛、可切换的本机/联网 AI 解读，以及嘉立创官方 CLI 对接。
- Added HDMI channel screening, selectable local/remote AI interpretation, and the official JLCEDA CLI adapter.
