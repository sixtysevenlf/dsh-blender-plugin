# Third-party notices

本仓库自身只包含适配层代码（`mcp/`、`scripts/`、清单与文档）。上游运行时在构建时从 npm 拉取，
不随仓库分发；分发构建产物时必须保留下列声明。

## dsh-blender-plugin 3.0.6

- 来源：<https://github.com/sixtysevenlf/dsh-blender-plugin>（tag `v3.0.6`），npm `dsh-blender-plugin@3.0.6`
- 宿主插件本体：**BSD-3-Clause**（`vendor/dsh-blender-plugin/LICENSE`）
- Blender 扩展 `addon/dsh_blender_bridge`：**GPL-3.0-or-later**（`addon/LICENSE`），
  其中包含源自 [ahujasid/blender-mcp](https://github.com/ahujasid/blender-mcp) 的 MIT 代码，
  版权与 MIT 声明保留在 `addon/NOTICE`
- 随包建模 skill `skills/blender-modeling`：**MIT**（`skills/blender-modeling/LICENSE`、`NOTICE.md`），
  融合自 RobLe3/cc-blender-skill 与 arjun988/blender-skills

## 本仓库的改动

- 新增 `mcp/`（MCP 适配层与 shim）、`scripts/`（构建/校验/冒烟）、MiniMax 插件清单。
- 构建时对上游包做裁剪（去掉 `tests/`、`docs/`、source map、`.d.ts`、`lib/types/`），
  并把 `package.json` 收敛为最小形态（保留 `"type": "module"`，去掉 `scripts` / `dsh` / `peerDependencies`）。
- 未修改上游任何源码文件。
