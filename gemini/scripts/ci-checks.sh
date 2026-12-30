#!/usr/bin/env bash
# Gemini CI's checks, run locally, for what a branch changes against its base
# (origin/main by default). The pre-push hook runs it, so a push that would
# fail these jobs stops here instead:
#
#   Checks           workflow files parse, lint and hygiene of the fork's files,
#                    the patch series, the extension's four type checks, both
#                    bundles, hygiene of the generated webview files, the unit
#                    tests (size budgets included), and the site's build and
#                    SEO check when gemini/site changed
#   Compile & hygiene  `pnpm run compile`, the fork's tests in upstream code
#                    (src/vs), and hygiene of the changed files,
#                    only when a file outside extensions/gemini, gemini, the
#                    Gemini workflows and top-level Markdown changed, since
#                    those are the only files they add
#
# Left to CI: the real-CLI tests against three CLI releases, bundling the CLI,
# the site's accessibility and Lighthouse runs, and Snyk. Run the real-CLI
# tests yourself on a change to src/acp/cli, the agent's launch, sessions or
# the protocol (AGENTS.md, "Validating").
#
#   gemini/scripts/ci-checks.sh                    # the checkout, against origin/main
#   gemini/scripts/ci-checks.sh <base>             # against another base
#   gemini/scripts/ci-checks.sh <base> <commit>    # that commit, as the pre-push hook passes the one being pushed
#
# The lists of files it lints and hygiene-checks, and the paths that decide
# whether the site is built and whether the full compile is needed, are CI's
# own: both read them from gemini/scripts/ci-files.sh.
#
# Quick by default, as the pre-push hook runs it: the workflow files, lint of
# the changed fork files, hygiene, the patch series and the type checks, under
# a minute for one extension change. GEMINI_FULL_CHECKS=1 adds what CI runs
# on top: both bundles, the unit tests, the site's build and SEO check, and
# the full compile when an upstream file changed. CI runs the full set on
# every push anyway, so the hook keeps the push fast and CI keeps it honest.
#
# It checks files on disk. For the checked-out commit that is the working tree,
# so commit or stash other edits first for the result to be the pushed
# commits'. Any other commit (a push of a branch that is not checked out) is
# checked in a scratch worktree of it, with this checkout's installed packages
# linked in; that takes a full checkout, some seconds longer.
# GEMINI_SKIP_CHECKS=1 skips it in the hook.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
files() { bash "$here/ci-files.sh" "$@"; }

cd "$(git rev-parse --show-toplevel)"
base_ref=${1:-origin/main}
commit=${2:-}

if [ -n "$commit" ]; then
	if ! sha=$(git rev-parse --verify --quiet "$commit^{commit}"); then
		echo >&2 "ci-checks: $commit is not a commit here."
		exit 2
	fi
	if [ "$sha" != "$(git rev-parse HEAD)" ]; then
		scratch=$(mktemp -d)
		trap 'git worktree remove --force "$scratch/tree" > /dev/null 2>&1 || true; rm -rf "$scratch"' EXIT
		echo >&2 "ci-checks: $(git log -1 --format='%h %s' "$sha") is not what is checked out; checking it in a scratch worktree."
		git worktree add --quiet --detach "$scratch/tree" "$sha"
		# The packages installed here, for the tools the checks run. A commit whose lockfiles differ may
		# need its own install: check it out and run the checks there.
		find . -maxdepth 4 -name node_modules -prune | while IFS= read -r modules; do
			if [ -d "$scratch/tree/$(dirname "$modules")" ] && [ ! -e "$scratch/tree/$modules" ]; then
				ln -s "$PWD/${modules#./}" "$scratch/tree/$modules"
			fi
		done
		# This script, on that tree: `exit` runs the trap, which removes the worktree.
		status=0
		# Without the repository git's hook environment names, so git there finds the worktree's own.
		# shellcheck disable=SC2046
		(cd "$scratch/tree" && unset $(git rev-parse --local-env-vars) && bash "$here/ci-checks.sh" "$base_ref") || status=$?
		exit "$status"
	fi
fi

base=$(git merge-base "$base_ref" HEAD)
changed=$(git diff --name-only "$base" HEAD)
full=${GEMINI_FULL_CHECKS:-0}

if [ -z "$changed" ]; then
	echo "ci-checks: nothing changed against $base_ref."
	exit 0
fi
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
	echo >&2 "ci-checks: the working tree has uncommitted changes, which these checks see but the push doesn't carry."
fi

step() {
	echo >&2
	echo >&2 "ci-checks: $1"
	shift
	if ! "$@"; then
		echo >&2 "ci-checks: failed: $*"
		exit 1
	fi
}

# grep without -q: with -q it quits on the first match, and on a long list (a
# branch rebased on a new upstream tag) printf then dies of SIGPIPE, which
# pipefail turns into "no match".
touches() {
	printf '%s\n' "$changed" | grep -E "$1" > /dev/null
}

step 'Workflow files parse' node -e '
	const yaml = require("js-yaml");
	for (const file of process.argv.slice(1)) {
		const flow = yaml.load(require("fs").readFileSync(file, "utf8"));
		if (!flow || !flow.on || !flow.jobs) { throw new Error(`${file} has no "on" or "jobs"`); }
	}
' .github/workflows/gemini-*.yml
if [ "$full" = 1 ]; then
	# shellcheck disable=SC2046
	step 'Lint fork files' node build/oxlint.ts $(files lint)
else
	# Of the files CI lints, only the changed ones: the rest passed on the base already.
	lintable=$(printf '%s\n' "$changed" | files lint-changed)
	if [ -n "$lintable" ]; then
		# oxlint with the rules of eslint.config.js, whose ignore patterns (test/fixtures/) apply to files named here too.
		# shellcheck disable=SC2086
		step 'Lint changed fork files' node build/oxlint.ts $lintable
	fi
fi
# shellcheck disable=SC2046
step 'Hygiene (fork files)' node build/hygiene.ts $(files hygiene)
step 'Patch series matches HEAD' gemini/scripts/upstream-series.sh check
# The weekly move's own steps, tried on the pinned tag, when what they run changed and the tag is here.
# A full checkout of the tag in a scratch worktree, so only with the full checks.
if [ "$full" = 1 ] && touches '^(gemini/scripts/upstream-series\.sh|\.github/workflows/gemini-upstream\.yml|gemini/patches/|gemini/upstream\.json)' \
	&& git rev-parse --verify --quiet "refs/tags/$(node -p "require('./gemini/upstream.json').tag")^{commit}" > /dev/null; then
	step 'The upstream move, rehearsed on the pinned tag' gemini/scripts/upstream-series.sh rehearse
fi

if touches '^(build/lib/(nodeCompileCache\.ts|test/gemini[A-Za-z]*\.test\.ts)|extensions/git/src/geminiAgentCopies\.ts|extensions/gemini/themes/|src/vs/workbench/services/themes/common/(geminiInitialColors|workbenchThemeService)\.ts)'; then
	step "The fork's tests of its build script edits" node --test build/lib/test/geminiNodeCompileCacheTag.test.ts build/lib/test/geminiGitAgentCopies.test.ts build/lib/test/geminiInitialColors.test.ts
fi

# The scripts' project (extensions/gemini/tsconfig.scripts.json) reads the site's and gemini/scripts' .mts files too.
# A page or chunk added to a build without its line in knip.json fails CI's Checks job; the script rewrites the
# file, so a failure here leaves the fix in the working tree, to commit.
if touches '^extensions/gemini/'; then
	step "knip.json matches the bundlers' entries (if not, commit the rewritten extensions/gemini/knip.json)" sh -c '
		node extensions/gemini/scripts/knip-config.mts > /dev/null &&
		git diff --exit-code --stat extensions/gemini/knip.json'
fi

if touches '^(extensions/gemini/|gemini/site/|gemini/scripts/.*\.mts$)'; then
	step 'Type check the extension, tests, webview and scripts' sh -c '
		pnpm -C extensions/gemini exec tsc -p tsconfig.json --noEmit &&
		pnpm -C extensions/gemini --silent run typecheck-tests &&
		pnpm -C extensions/gemini exec tsc -p webview-src/tsconfig.json --noEmit &&
		pnpm -C extensions/gemini --silent run typecheck-scripts'
	if [ "$full" = 1 ] && touches '^extensions/gemini/'; then
		step 'Bundle extension and webview' sh -c 'node extensions/gemini/esbuild.mts && node extensions/gemini/esbuild.webview.mts'
		generated=$(git ls-files --others --ignored --exclude-standard extensions/gemini/media | grep -E '\.(css|js)$' || true)
		if [ -n "$generated" ]; then
			# shellcheck disable=SC2086
			step 'Hygiene (generated webview files)' node build/hygiene.ts product.json $generated
		fi
		step 'Unit tests' pnpm -C extensions/gemini --silent test
	fi
fi

if [ "$full" = 1 ] && touches "$(files pattern site)"; then
	site=$(mktemp -d)
	trap 'rm -rf "$site"' EXIT
	step 'Build the download page (sample release)' node gemini/site/build.mts "$site" --sample
	step 'Search and link preview tags on the download page' node gemini/site/check-seo.mts "$site"
fi

# Compile & hygiene: the fork's own files are covered above; anything else is upstream code or the build.
fork_files=$(files pattern fork)
if printf '%s\n' "$changed" | grep -vE "$fork_files" > /dev/null; then
	if [ "$full" = 1 ]; then
		step 'Compile' pnpm run compile
		# The fork's tests beside upstream's, as CI's Compile & hygiene job runs them: each --run loads one compiled test from out/.
		upstream_tests=$(gemini/scripts/upstream-series.sh tests)
		runs=()
		for test in $upstream_tests; do runs+=(--run "$test"); done
		if [ ${#runs[@]} -gt 0 ]; then
			VSCODE_SKIP_PRELAUNCH=1 step "The fork's tests in upstream code" ./scripts/test.sh "${runs[@]}"
		fi
	fi
	# CI runs `pnpm run hygiene` on a clean checkout. Locally that globs ignored
	# files too (the bundled CLI in extensions/gemini/cli, build output), so check
	# the changed files instead: unchanged ones passed on the base already.
	# product.json goes along so a change of only Markdown still has a file to check.
	upstream=$(printf '%s\n' "$changed" | grep -vE "$fork_files" | while read -r file; do [ -f "$file" ] && printf '%s\n' "$file"; done || true)
	if [ -n "$upstream" ]; then
		# shellcheck disable=SC2086
		step 'Hygiene' node build/hygiene.ts product.json $upstream
	fi
fi

echo >&2
if [ "$full" = 1 ]; then
	echo >&2 "ci-checks: all passed."
else
	echo >&2 "ci-checks: the quick checks passed; CI runs the bundles, the unit tests and the compile on the push (GEMINI_FULL_CHECKS=1 runs them here)."
fi
