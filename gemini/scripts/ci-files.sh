#!/usr/bin/env bash
# The file lists and path patterns Gemini CI's checks work on, in one place:
# .github/workflows/gemini-ci.yml and gemini/scripts/ci-checks.sh (which the
# pre-push hook runs) both read them here, so the hook checks what CI checks.
#
#   ci-files.sh lint                 what CI lints: the fork's folders, the build scripts it edits, its own .ts files beside upstream's
#   ci-files.sh lint-changed         of the changed files named on stdin, those CI's lint covers and that still exist
#   ci-files.sh hygiene              what CI's "Hygiene (fork files)" step checks
#   ci-files.sh pattern fork         a regular expression (grep -E) for GeminiCode's own files; a change outside them needs the full compile
#   ci-files.sh pattern site         a regular expression for what the download page is built from
#
# Lists print one path per line. No path here holds a space, and callers rely on that.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

# Folders are linted whole; a changed file in one is lintable when oxlint reads its kind.
lint_folders='extensions/gemini gemini/site'
lint_files='build/hygiene.ts build/filters.ts build/npm/dirs.ts build/gulpfile.extensions.ts build/lib/extensions.ts'
lintable='\.(ts|mts|cts|tsx|js|mjs|cjs)$'

added_ts() { grep '\.ts$' gemini/patches/ADDED || true; }

lint() {
	local path
	for path in $lint_folders $lint_files; do
		printf '%s\n' "$path"
	done
	added_ts
}

lint_changed() {
	local file folder single singles
	singles=$( { for single in $lint_files; do printf '%s\n' "$single"; done; added_ts; } )
	while IFS= read -r file; do
		[ -n "$file" ] && [ -f "$file" ] || continue
		for folder in $lint_folders; do
			case "$file" in
				"$folder"/*)
					if printf '%s\n' "$file" | grep -E "$lintable" > /dev/null; then
						printf '%s\n' "$file"
					fi
					continue 2
					;;
			esac
		done
		if printf '%s\n' "$singles" | grep -Fx -- "$file" > /dev/null; then
			printf '%s\n' "$file"
		fi
	done
}

case "${1:-}" in
	lint)
		lint
		;;
	lint-changed)
		lint_changed
		;;
	hygiene)
		printf '%s\n' product.json .eslint-ignore build/lib/extensions.ts
		git ls-files extensions/gemini gemini '.github/workflows/gemini-*.yml'
		cat gemini/patches/ADDED
		;;
	pattern)
		case "${2:-}" in
			# Top-level Markdown files count as the fork's: no compile reads them.
			fork) echo '^(extensions/gemini/|gemini/|\.github/workflows/gemini-|[^/]*\.md$)' ;;
			# The site, the guide pages it renders, the settings it lists from the extension's manifest, and the workflow that checks it.
			site) echo '^(gemini/site/|gemini/docs/|extensions/gemini/package\.json$|\.github/workflows/gemini-ci\.yml$)' ;;
			*)
				echo "Usage: $0 pattern fork|site" >&2
				exit 2
				;;
		esac
		;;
	*)
		sed -n '2,12p' "$0" >&2
		exit 2
		;;
esac
