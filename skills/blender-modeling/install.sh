#!/usr/bin/env bash
# Install the standalone blender-modeling skill for non-DSH hosts.
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/sixtysevenlf/dsh-blender-plugin/main/skills/blender-modeling/install.sh | bash
# Installs into ~/.dsh/skills/blender-modeling.
set -euo pipefail

REPO_RAW="https://raw.githubusercontent.com/sixtysevenlf/dsh-blender-plugin/main"
ROOT="$HOME/.dsh/skills"
DEST="$ROOT/blender-modeling"

mkdir -p "$DEST/references"

fetch() {
  local src="$1"
  local dst="$2"
  curl -fsSL "$REPO_RAW/skills/blender-modeling/$src" -o "$dst"
}

fetch "SKILL.md" "$DEST/SKILL.md"
fetch "HANDBOOK.md" "$DEST/HANDBOOK.md"
fetch "README.md" "$DEST/README.md"
fetch "NOTICE.md" "$DEST/NOTICE.md"
fetch "LICENSE" "$DEST/LICENSE"
for f in clay_edges.py contact_lines.py joint_gaps.py modeling-overview.md multiview-calibration.md object_fit.py plane_seat.py saddle_joint.py shape-check.mjs shape_bands.py side_profile.py 参考图通用还原SOP.md 实物建模实战.md 曲面算法.md 静态场景与摄影.md 验收清单.md; do
  fetch "references/$f" "$DEST/references/$f"
done

printf 'Installed blender-modeling skill to %s\n' "$DEST"
printf 'Restart your agent or reload skills, then invoke "blender-modeling".\n'
