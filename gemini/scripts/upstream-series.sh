#!/usr/bin/env bash
# The fork's edits to upstream files, as a patch series over the pinned
# upstream tag (gemini/upstream.json). Fork-only files (extensions/gemini,
# gemini, the Gemini workflows, and files the fork added under src, build and
# resources) are not patches: they apply to any base and are copied as they are.
#
#   gemini/scripts/upstream-series.sh regenerate         # rewrite gemini/patches from the working tree against the pinned tag
#   gemini/scripts/upstream-series.sh check              # fail if a patch no longer matches the working tree, an upstream file is edited with no patch (needs the tag; required in CI), or an edit has no marker
#   gemini/scripts/upstream-series.sh markers            # only the marker check: every upstream code file the series edits names GEMINI-FORK
#   gemini/scripts/upstream-series.sh apply <tag>        # in a checkout of <tag>: apply the series and copy the fork's files from <from>
#   gemini/scripts/upstream-series.sh rehearse           # the move's own steps, tried on the pinned tag in a scratch worktree: the result must be HEAD
#   gemini/scripts/upstream-series.sh prune              # remove upstream's GitHub automation (after merging a tag by hand)
#   gemini/scripts/upstream-series.sh files              # list the upstream files the fork modifies
#   gemini/scripts/upstream-series.sh tests              # list the fork's tests in upstream code (src/**/*.test.ts it adds or edits), for upstream's runner
#
# `apply` takes the branch to copy fork-only files from in FROM (default: main).
# A checkout of a bare upstream tag has no gemini/ folder, so this script is not
# there to run: bring the folder over first (git checkout main -- gemini), as
# the Gemini Upstream workflow does and `rehearse` tries.
# Patches carry binary data (`git diff --binary`), so icons are part of the
# series too; a binary that upstream also changed has to be redone by hand.
# The fork runs only its own workflows (gemini-*.yml): upstream's workflows and
# Dependabot config are removed, `apply` and `prune` remove them again, and
# `check` fails while any is there. Upstream's composite actions stay, since the
# Gemini workflows use some (setup-pnpm, setup-electron).
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
patches=gemini/patches

# The pinned tag, read when a mode needs it (a checkout of a bare upstream tag has no gemini/ folder yet).
pin() { node -p "require('$(pwd)/gemini/upstream.json').tag"; }
fork_owned=(':(exclude)extensions/gemini' ':(exclude)gemini' ':(exclude).github/workflows/gemini-*.yml')

# Upstream files the fork modifies (M) and files it adds beside upstream's (A), against the pinned tag.
# The working tree is compared, not HEAD, so an edit shows up before it is committed (stage a new file first).
modified() { git diff --name-status "$1" -- . "${fork_owned[@]}" | awk '$1=="M"{print $2}'; }
added() { git diff --name-status "$1" -- . "${fork_owned[@]}" | awk '$1=="A"{print $2}'; }

# Upstream's GitHub automation, which would run in the fork: its workflows (any but gemini-*.yml) and Dependabot config.
upstream_automation() {
	git ls-files -- .github/workflows .github/dependabot.yml | awk '/^\.github\/workflows\/[^\/]+\.ya?ml$/ && !/^\.github\/workflows\/gemini-/ || $0 == ".github/dependabot.yml"'
}

prune_automation() {
	local files
	files=$(upstream_automation)
	if [[ -n "$files" ]]; then
		echo "$files" | xargs git rm -q --
		echo "Removed upstream's GitHub automation: $(echo "$files" | wc -l | tr -d ' ') files."
	fi
}

need_tag() {
	if ! git rev-parse --verify --quiet "refs/tags/$1^{commit}" >/dev/null; then
		echo "Tag $1 is not here. Fetch it: git fetch upstream tag $1 (git remote add upstream https://github.com/microsoft/vscode.git first)." >&2
		exit 2
	fi
}

# Files that cannot carry a comment, or where one would ship to users as text (images, data, docs, packaging
# metadata), need no GEMINI-FORK marker; every other file the series edits must name it at least once.
no_marker='\.(json|svg|png|ico|icns|bmp|md|xml|ya?ml)$|/control\.template$|\.spec\.template$'

# The upstream files the series edits, read from the patches themselves, so this needs no tag object.
series_files() { sed -n 's|^diff --git a/\(.*\) b/.*|\1|p' "$patches"/*.patch | sort -u; }

# Prints each upstream code file the series edits without a GEMINI-FORK marker; fails if there is one.
check_markers() {
	local missing=0 file
	while read -r file; do
		if [[ "$file" =~ $no_marker ]]; then
			continue
		fi
		if ! grep -q 'GEMINI-FORK' "$file"; then
			echo "No GEMINI-FORK marker: $file. Mark the fork's edit with a comment that says why." >&2
			missing=1
		fi
	done < <(series_files)
	return $missing
}

patch_name() {
	# resources/win32/code.ico -> 0007-resources-win32-code.ico.patch
	printf '%04d-%s.patch' "$1" "$(echo "$2" | tr '/' '-')"
}

write_series() {
	local tag=$1 dir=$2 n=0
	rm -rf "$dir"
	mkdir -p "$dir"
	modified "$tag" | sort | while read -r file; do
		n=$((n + 1))
		# Full blob hashes, so the series reads the same on every machine; abbreviated ones vary with the repository.
		git diff --binary --full-index "$tag" -- "$file" > "$dir/$(patch_name "$n" "$file")"
	done
	added "$tag" | sort > "$dir/ADDED"
	echo "$tag" > "$dir/TAG"
}

case "${1:-}" in
	files)
		pin=$(pin)
		need_tag "$pin"
		echo "## Modified upstream files against $pin"
		modified "$pin"
		echo
		echo "## Files the fork adds beside upstream's"
		added "$pin"
		;;
	regenerate)
		pin=$(pin)
		need_tag "$pin"
		write_series "$pin" "$patches"
		echo "Wrote $(ls "$patches"/*.patch | wc -l | tr -d ' ') patches against $pin to $patches/, and $(wc -l < "$patches/ADDED" | tr -d ' ') added files in $patches/ADDED."
		;;
	check)
		pin=$(pin)
		# Every patch's result must be what HEAD has, so an upstream file changed
		# without regenerating the series fails here. This needs no tag object.
		status=0
		if [[ "$(cat "$patches/TAG" 2>/dev/null)" != "$pin" ]]; then
			echo "$patches/TAG says $(cat "$patches/TAG" 2>/dev/null || echo nothing) but gemini/upstream.json pins $pin. Run: gemini/scripts/upstream-series.sh regenerate" >&2
			status=1
		fi
		for p in "$patches"/*.patch; do
			if ! git apply --check -R "$p" >/dev/null 2>&1; then
				echo "Stale: $(basename "$p") no longer matches HEAD. Run: gemini/scripts/upstream-series.sh regenerate" >&2
				status=1
			fi
		done
		# A modified upstream file with no patch is also stale. Only the tag can tell: the patches
		# above say nothing of a file none of them names. A clone without the tag skips this with a
		# note; CI (or GEMINI_REQUIRE_TAG=1) fails instead, since there a skipped comparison would
		# pass a first edit to an upstream file, and the next upstream move would drop it.
		if ! git rev-parse --verify --quiet "refs/tags/$pin^{commit}" >/dev/null; then
			if [[ -n "${CI:-}" || "${GEMINI_REQUIRE_TAG:-}" == 1 ]]; then
				echo "Tag $pin is not here, so an upstream file edited without a patch cannot be seen. Fetch it: git fetch --no-tags --depth 1 https://github.com/microsoft/vscode.git refs/tags/$pin:refs/tags/$pin" >&2
				status=1
			else
				echo "Tag $pin is not here: not checked for upstream files edited without a patch. Fetch it: git fetch --no-tags --depth 1 https://github.com/microsoft/vscode.git refs/tags/$pin:refs/tags/$pin" >&2
			fi
		else
			tmp=$(mktemp -d)
			write_series "$pin" "$tmp/patches"
			if ! diff -rq "$tmp/patches" "$patches" >/dev/null; then
				echo "The series differs from a fresh one against $pin:" >&2
				diff -rq "$tmp/patches" "$patches" >&2 || true
				status=1
			fi
			rm -rf "$tmp"
		fi
		if ! check_markers; then
			status=1
		fi
		if [[ -n "$(upstream_automation)" ]]; then
			echo "Upstream's GitHub automation is back, and would run in the fork:" >&2
			upstream_automation | sed 's/^/  /' >&2
			echo "GeminiCode runs only its own workflows. Run: gemini/scripts/upstream-series.sh prune" >&2
			status=1
		fi
		if [[ $status -eq 0 ]]; then
			echo "The patch series matches HEAD ($(ls "$patches"/*.patch | wc -l | tr -d ' ') patches against $pin)."
		fi
		exit $status
		;;
	prune)
		prune_automation
		;;
	tests)
		# Added tests from the list of added files, edited ones from the patches: no tag needed.
		{ cat "$patches/ADDED"; series_files; } | grep -E '^src/.*\.test\.ts$' | sort -u
		;;
	markers)
		check_markers
		echo "Every upstream code file the series edits carries a GEMINI-FORK marker."
		;;
	apply)
		tag=${2:?the upstream tag to apply the series to}
		from=${FROM:-main}
		need_tag "$tag"
		if [[ "$(git rev-parse HEAD)" != "$(git rev-parse "$tag^{commit}")" ]]; then
			echo "Check out $tag first (git checkout -b upstream/$tag $tag), then run this." >&2
			exit 2
		fi
		# The fork's own folder first: the series and its scripts live there, and a bare tag has none of it.
		git checkout "$from" -- gemini extensions/gemini .github/workflows/gemini-*.yml
		failed=()
		for p in "$patches"/*.patch; do
			if ! git apply --3way --index "$p" 2>/dev/null; then
				failed+=("$(basename "$p")")
			fi
		done
		# Files the fork adds beside upstream's come over as they are, unless upstream has
		# added a file at the same path since: the fork's copy would replace it without a word.
		shadowed=()
		while read -r file; do
			[[ -z "$file" ]] && continue
			if git cat-file -e "$tag:$file" 2>/dev/null; then
				shadowed+=("$file")
			else
				git checkout "$from" -- "$file"
			fi
		done < "$patches/ADDED"
		prune_automation
		if [[ ${#shadowed[@]} -gt 0 ]]; then
			echo "$tag has its own file at ${#shadowed[@]} paths the fork added, and upstream's was kept. Move what the fork still needs to a file named gemini*, and take the path out of $patches/ADDED:" >&2
			printf '  %s\n' "${shadowed[@]}" >&2
		fi
		if [[ ${#failed[@]} -gt 0 ]]; then
			echo "Applied the series to $tag with ${#failed[@]} patches to resolve by hand (conflict markers are in the files):" >&2
			printf '  %s\n' "${failed[@]}" >&2
		fi
		if [[ ${#failed[@]} -gt 0 || ${#shadowed[@]} -gt 0 ]]; then
			exit 1
		fi
		echo "Applied the series to $tag cleanly."
		;;
	rehearse)
		# What the Gemini Upstream workflow does on a new tag, on the tag the fork is on: a bare
		# checkout of it, the fork's folder brought over, then `apply`. The series and the fork's
		# files over the pinned tag must give HEAD, file for file; a step that only fails on a
		# bare tag (this script missing there, say) fails here, before a release week.
		pin=$(pin)
		need_tag "$pin"
		head=$(git rev-parse HEAD)
		tmp=$(mktemp -d)
		trap 'git worktree remove --force "$tmp/tree" >/dev/null 2>&1 || true; rm -rf "$tmp"' EXIT
		git worktree add --quiet --detach "$tmp/tree" "$pin"
		(
			cd "$tmp/tree"
			git checkout "$head" -- gemini
			FROM=$head gemini/scripts/upstream-series.sh apply "$pin" >/dev/null
		)
		if ! git -C "$tmp/tree" diff --cached --quiet "$head"; then
			echo "The series applied to $pin does not give HEAD:" >&2
			git -C "$tmp/tree" diff --cached --stat "$head" | tail -20 >&2
			exit 1
		fi
		echo "The move's steps on $pin give HEAD."
		;;
	*)
		sed -n '2,25p' "$0"
		exit 2
		;;
esac
