# Spec Delta

## ADDED Requirements

### Requirement: 插件声明并随包分发建模预设

插件包 MUST 通过其原生预设声明机制提供 id 为 blender-modeling 的独立预设，并随发布包分发其声明与所需提示词、Skill 和元数据；安装后在 DSH Web 网页版与 DSH Desktop 两类受支持目标上，建模会话都能选择该预设，两端同为正式交付范围。该预设与 blender-all MUST 并存，新增它不得改写 blender-all 不挂载原生 Skill 工具的既有组成。

#### Scenario: 新预设与旧综合预设同时可选

- **WHEN** 安装新版本插件包，分别在支持的 DSH Web profile 与 DSH Desktop profile 打开预设列表
- **THEN** 两个目标都可同时看到既有 blender-all 与新增 blender-modeling，新预设显示面向 Agent 建模的简短说明，各自选择任一都能启动会话

#### Scenario: 旧预设组成不被新需求污染

- **WHEN** 检查 blender-all 的声明和实际可见工具面
- **THEN** 它仍保持原有工具组成与综合提示词契约，不因 blender-modeling 原生挂载 Skill 而被强制加入 tool-skill 或其它未约定工具

### Requirement: 建模预设原生挂载插件知识且保持通道一致

blender-modeling MUST 在 DSH Web 与 DSH Desktop 两端使用各自受支持的原生 Skill 能力挂载插件拥有并分发的建模入口与知识模块，使模型能发现并显式加载；同时 MUST 保留 PTC 顶层 run_code、PTC SDK 内六个 Blender 模板工具、平台 shell、文件与搜索等建模所需工具。它 MUST NOT 依赖用户手工全局安装知识，也不得通过禁用第三方工具来获得优先级。

#### Scenario: 会话内发现插件随附建模知识

- **WHEN** 分别在干净的 DSH Web profile 与 DSH Desktop profile 安装包含建模知识的插件，并只用 blender-modeling 新建会话
- **THEN** 两端模型都能经各自原生 Skill 工具看到插件拥有的建模入口及相关知识条目并选中加载，不要求用户另行复制 SKILL.md 到全局目录

#### Scenario: 建模工具与通用编排在原生 Skill 模式下仍可用

- **WHEN** 模型在 blender-modeling 会话中读取入口后经 run_code 调用 Blender 建模、文件读取与平台命令
- **THEN** 六工具、终端、文件与搜索绑定符合该预设公开声明，第三方额外注册工具仍可在 SDK 内调用而不被 allow／deny 规则过滤

### Requirement: 建模预设的宿主接入以真实安装验证为准

只有分别在目标 DSH Web 与 DSH Desktop 宿主版本中实际加载 blender-modeling 后模型可发现并读到插件知识，才可在发布说明宣称对应目标支持原生按需知识；两端任一未验证不得宣称双端完成。某端版本不兼容或可选自动预载不可用时 MUST 保持显式读取可用并如实降级，不回退为启动失败或伪造已加载。

#### Scenario: 目标宿主真实会话验证

- **WHEN** 发布前用打包后的插件分别在目标 DSH Web 与 DSH Desktop 版本新建建模会话，记录各自实际取得的工具与 Skill 目录、加载调用和读到的入口内容
- **THEN** 两端分别有证据显示预设已选中、模型实际读到插件内容且六工具调用工作，才标记对应目标集成验收通过、两端都过才称双端支持；只查 provider 注册或静态包存在不算通过

#### Scenario: 宿主不提供可选自动预载

- **WHEN** DSH Web 或 DSH Desktop 的当前目标版本无受验证的程序基础知识预载接口或注入失败
- **THEN** 该端新预设仍可启动，显式日志或能力状态说明自动预载未启用，模型照常能主动读入口且不因此报错卡死或重复注入；另一端不受影响，两端都不得伪报预载成功
