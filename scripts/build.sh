#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "Usage: $0 <patched-source-dir> [--core-only] [--probe]" >&2
  exit 1
fi

SOURCE="$1"
shift
CORE_ONLY=0
PROBE=0
for arg in "$@"; do
  case "$arg" in
    --core-only) CORE_ONLY=1 ;;
    --probe) PROBE=1 ;;
    *) echo "Unknown flag: $arg" >&2; exit 1 ;;
  esac
done

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export CCCC_CORE_ONLY="$CORE_ONLY"
export CCCC_FORCE_WEB_BUILD=1
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$REPO_ROOT/cccc/target}"
export CCCC_HOME="$SOURCE/.test-home"

cd "$SOURCE"
rustc -V
cargo -V
npm --version
cargo metadata --locked --format-version 1 --no-deps >/dev/null
if [[ "$PROBE" -eq 1 ]]; then
  exit 0
fi

npm ci --prefix web --no-audit --no-fund
npm -C web run typecheck

WEB_TESTS=(
  src/components/modals/settings/ExtensionCenter.test.tsx
  src/extensions.runtimeSwitches.test.tsx
  src/components/ContextModal/projects/ProjectBoardPanel.test.tsx
  src/components/ContextModal/ContextModal.projectBoard.test.tsx
  src/components/headless/LiveModelPicker.test.tsx
  src/components/headless/ModelApproval.test.tsx
  src/components/headless/AntigravityUsageCard.test.tsx
  src/pages/chat/RuntimeDock.modelTooltip.test.tsx
  src/hooks/chat/chatVisibility.test.ts
  src/components/messageBubble/CodexChat.test.tsx
  src/utils/privateChatRecord.test.ts
  src/components/headless/CodexPermissions.test.tsx
)
EXISTING_TESTS=()
for t in "${WEB_TESTS[@]}"; do
  [[ -f "web/$t" ]] && EXISTING_TESTS+=("$t")
done
npm -C web test -- "${EXISTING_TESTS[@]}"

cargo test --release --locked \
  -p cccc-pair-core -p cccc-pair-web -p cccc-pair-daemon -p cccc-pair-mcp -p cccc-pair-contracts --lib -- \
  extensions:: actor_listing:: project_board ops::messaging::visibility_tests \
  ops::messaging_inbox::tests ops::local_headless::codex_chat::tests \
  ops::local_headless::chat_permissions::tests ops::local_headless::team_effort:: \
  mapping::tests::message_ message_args:: ops::magpie:: ops::keeper_route::reuse:: \
  antigravity_usage:: codex_voice_analyst::tests::unit::

cargo build --release --locked --features standalone -p cccc --bin cccc
