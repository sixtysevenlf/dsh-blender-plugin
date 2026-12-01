# Spec Delta

## ADDED Requirements

### Requirement: source-sha256 与换行风格无关

生成物头部的 `source-sha256` 以及 `config/py-versions.json` 的模块 `sha256` MUST 由源文件的 UTF-8 文本内容决定，而不是由工作区的换行字节决定。计算 hash 前 MUST 把所有 `CRLF` 和单独的 `CR` 归一化为 `LF`；除换行外不得改写源文本。生成器、Python 版本冻结器与 `scripts/checks/contracts.mjs` 的新鲜度检查 MUST 使用同一规则。

#### Scenario: Windows CRLF 与 Linux LF 得到相同 hash
- **GIVEN** 同一份契约声明分别以 CRLF 和 LF 保存
- **WHEN** 生成器对两份文本计算 `source-sha256`
- **THEN** 两个 hash 完全相同，生成的 payload 也逐字节相同

#### Scenario: Python 版本冻结不因换行变化
- **GIVEN** 同一份 Python 模块在 Windows 工作区是 CRLF、在 Linux CI 是 LF
- **WHEN** `scripts/gen-py-versions.mjs` 重算 `config/py-versions.json` 并执行 `--check`
- **THEN** 模块 `sha256` 与 `version` 在两边一致，`--check` 退出 0

#### Scenario: 新鲜度检查不因 checkout 换行而失败
- **GIVEN** 仓库 index 保存 LF，Windows 工作区 checkout 为 CRLF，Linux CI 为 LF
- **WHEN** 在任一 checkout 上运行 `node scripts/gen.mjs --check` 和 `git diff --exit-code`
- **THEN** 生成物被判定为最新，命令退出 0

#### Scenario: 旧的手写 hash 不会被接受
- **GIVEN** 生成物头部的 `source-sha256` 是按 CRLF 原始字节计算的，而源文件在 CI 中是 LF
- **WHEN** CI 重新生成并比较生成物
- **THEN** 检查报告 `source-sha256` 不一致并以非零退出；不得通过手改生成物或放宽 diff 检查来通过
