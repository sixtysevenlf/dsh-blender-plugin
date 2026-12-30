#!/usr/bin/env bash
# Copy one complete, local review build. Never mix a branch with files from main.
# Usage: bash skills/blender-modeling/install.sh /path/to/test-profile/skills
set -euo pipefail
if [[ $# != 1 || -z ${1:-} || ! -f ${BASH_SOURCE[0]:-} ]]; then
  printf '%s\n' 'Run the local install.sh with a test profile skills directory.' >&2
  exit 2
fi
src=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
for f in SKILL.md README.md NOTICE.md LICENSE references/foundation/README.md references/recipes/task-init-and-review.md; do
  [[ -f "$src/$f" ]] || { printf 'Missing %s\n' "$f" >&2; exit 1; }
done
mkdir -p -- "$1"
parent=$(cd -- "$1" && pwd -P)
case "$parent/" in "$src/"*) printf '%s\n' 'Choose a directory outside the source skill.' >&2; exit 1;; esac
dest="$parent/blender-modeling"
mkdir -- "$dest" || { printf '%s\n' 'Destination exists or is not writable. Original files retained.' >&2; exit 1; }
cp -R -- "$src/references" "$src/LICENSE" "$src/NOTICE.md" "$src/README.md" "$dest/"
cp -- "$src/SKILL.md" "$dest/"
printf 'Installed review build in %s\n' "$dest"
