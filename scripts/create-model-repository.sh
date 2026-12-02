#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 2 || -z "${2//[[:space:]]/}" ]]; then
  echo "Usage: EAP_IMAGE=<approved-image> bash $0 <empty-directory> <organisation>" >&2
  exit 1
fi
: "${EAP_IMAGE:?Set EAP_IMAGE to the approved platform image}"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ref="$(git -C "$root" rev-parse HEAD)"
if [[ ! "$ref" =~ ^[a-f0-9]{40}$ ]]; then
  echo "Generate from a committed eap-common checkout." >&2
  exit 1
fi
target="$1"
if [[ -e "$target" || -L "$target" ]]; then
  if [[ ! -d "$target" || -L "$target" || -n "$(ls -A "$target")" ]]; then
    echo "Target must be a new or empty directory (not a symlink)." >&2
    exit 1
  fi
fi
temporary="$(mktemp -d "${TMPDIR:-/tmp}/eap-starter.XXXXXXXX")"
trap 'rm -rf -- "$temporary"' EXIT
mkdir "$temporary/workspace"
docker run --rm --network none --user "$(id -u):$(id -g)" \
  --cap-drop ALL --security-opt no-new-privileges \
  -e GIT_CONFIG_COUNT=1 -e GIT_CONFIG_KEY_0=safe.directory \
  -e GIT_CONFIG_VALUE_0=/workspace \
  --mount "type=bind,source=$temporary/workspace,target=/workspace" \
  "$EAP_IMAGE" npm run init-workspace -- \
  --path /workspace --org "$2" --packs "${EAP_PACKS:-core,apm}"

for required in platform.json model/workspace.c4 AGENTS.md agents/packs/core.md; do
  if [[ ! -f "$temporary/workspace/$required" ]]; then
    echo "Platform image did not generate $required; use a current approved release." >&2
    exit 1
  fi
done

docker run --rm --network none --read-only --tmpfs /tmp:rw,nosuid,nodev \
  --cap-drop ALL --security-opt no-new-privileges \
  -e MODEL_ROOT=/workspace -e PLATFORM_CONFIG=/workspace/platform.json \
  --mount "type=bind,source=$temporary/workspace,target=/workspace,readonly" \
  "$EAP_IMAGE" npm run validate

template="$root/templates/model-repository"
while IFS= read -r -d '' file; do
  relative="${file#"$template"/}"
  if [[ -e "$temporary/workspace/$relative" || -L "$temporary/workspace/$relative" ]]; then
    echo "Starter conflicts with platform-generated file: $relative" >&2
    exit 1
  fi
done < <(find "$template" -type f -print0)
cp -R "$template/." "$temporary/workspace/"
workflow="$temporary/workspace/.github/workflows/model.yml"
sed "s/__COMMON_REF__/$ref/g" "$workflow" > "$temporary/model.yml"
mv "$temporary/model.yml" "$workflow"

mkdir -p "$target"
target="$(cd "$target" && pwd)"
if [[ -n "$(ls -A "$target")" ]]; then
  echo "Target is no longer empty; refusing to overwrite files." >&2
  exit 1
fi
# Keep the platform-created model, but not its intermediate repository/history.
find "$temporary/workspace" -mindepth 1 -maxdepth 1 ! -name .git \
  -exec cp -R {} "$target/" \;
git -C "$target" init --initial-branch=architecture/workspace
git -C "$target" add .
git -C "$target" -c user.name='Architecture Platform' -c user.email=platform@localhost \
  commit -m 'Initialise EAP model repository' \
  -m 'Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>'
echo "Created $target. Review README.md, configure CI and OIDC, then push to a private repository."
