#!/bin/sh
# Installs GeminiCode's git hooks (commit-msg, pre-push) into this clone's hooks
# folder, which its worktrees share. Run once per clone: what it installs is a
# shim that runs the tracked hook of the checkout git is working in
# (gemini/scripts/git-hooks/<hook>), so the hooks follow the branch and never
# go stale. A hook already there that differs is kept beside it as
# <hook>.backup-<time>.

set -e
hooks=$(git config core.hooksPath || true)
[ -n "$hooks" ] || hooks="$(git rev-parse --git-common-dir)/hooks"
mkdir -p "$hooks"
stamp=$(date +%Y%m%d-%H%M%S)
shim=$(mktemp)
trap 'rm -f "$shim"' EXIT
for hook in commit-msg pre-push; do
	# A checkout without the tracked hook (an upstream tag, say) has no rules to run: the shim
	# says so and lets git go on. Git LFS's pre-push step, which the tracked hook runs last,
	# still runs then.
	cat > "$shim" <<SHIM
#!/bin/sh
# GeminiCode's $hook hook: runs the tracked gemini/scripts/git-hooks/$hook of this checkout.
# Written by gemini/scripts/git-hooks/install.sh; edit the tracked file, not this one.
hook="\$(git rev-parse --show-toplevel)/gemini/scripts/git-hooks/$hook"
if [ -f "\$hook" ]; then
	exec sh "\$hook" "\$@"
fi
echo >&2 "$hook: \$hook is not in this checkout, so GeminiCode's rules were not checked."
if [ "$hook" = pre-push ] && command -v git-lfs >/dev/null 2>&1; then
	exec git lfs pre-push "\$@"
fi
exit 0
SHIM
	if [ -f "$hooks/$hook" ] && ! cmp -s "$shim" "$hooks/$hook"; then
		cp -p "$hooks/$hook" "$hooks/$hook.backup-$stamp"
		echo "Kept your $hook as $hooks/$hook.backup-$stamp."
	fi
	cp "$shim" "$hooks/$hook"
	chmod +x "$hooks/$hook"
done
echo "Installed commit-msg and pre-push in $hooks. They run gemini/scripts/git-hooks/ of the checkout in use."
