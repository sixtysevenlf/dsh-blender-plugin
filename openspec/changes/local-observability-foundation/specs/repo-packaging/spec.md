# Spec Delta

## ADDED Requirements

### Requirement: 观测依赖与诊断 CLI 随包自足

日志库 `pino@10.4.0`、`pino-roll@4.0.0` 以及 Gateway 指标库 `prom-client@15.1.3` MUST 作为运行时 `dependencies` 精确锁定，不得只在 devDependencies 或依赖仓库根 node_modules；既有 `@napi-rs/keyring@2.1.3` 运行时依赖 MUST 保留（含平台 native 包规格），`pino-pretty` MUST NOT 出现在生产 `dependencies`。干净安装 smoke MUST 从安装后的 tarball 路径加载 Host/Gateway 日志器，从任意 cwd 经已安装依赖解析并实际写出合法 JSONL；编译后的诊断 CLI MUST 包含在 tarball 中并可直接用 node 运行；addon zip MUST 包含标准库日志模块且无需新增 Python 依赖。

#### Scenario: 干净安装中日志与 CLI 可用
- **WHEN** 将打包 tarball 干净安装到临时 prefix，并从与其无关的 cwd 启动安装产物
- **THEN** 日志器通过安装目录的依赖解析成功写出一行合法 JSONL（无 ERR_MODULE_NOT_FOUND），CLI `--help` 或 `summary` 可执行并返回预期退出码，发生安装的 package.json `dependencies` 精确含 `@napi-rs/keyring@2.1.3`、`pino@10.4.0`、`pino-roll@4.0.0`、`prom-client@15.1.3` 且不含 `pino-pretty`，既有 keyring 平台 native 包仍可解析且安装契约测试保留其校验，addon zip 内容检查通过
