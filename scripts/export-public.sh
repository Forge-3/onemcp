#!/usr/bin/env bash
# Builds the public release of onemcp as a fresh repository with a single commit.
#
# The private repository keeps its full history and internal documents. This script takes one committed
# ref, drops every path marked `export-ignore` in .gitattributes (git archive does that), checks that no
# internal file or secret slipped through, and commits the result into a new repository. It never pushes.
#
# Usage: scripts/export-public.sh [ref] [target-dir]
#   ref         commit to export (default: HEAD); uncommitted changes are never included
#   target-dir  empty or missing directory for the new repository (default: ../onemcp-public)
#
# Identity of the release commit: PUBLIC_AUTHOR_NAME and PUBLIC_AUTHOR_EMAIL (default: Forge3 / contact@forge-3.com).
set -euo pipefail

ref="${1:-HEAD}"
root="$(git rev-parse --show-toplevel)"
target="${2:-$root/../onemcp-public}"
name="${PUBLIC_AUTHOR_NAME:-Forge3}"
email="${PUBLIC_AUTHOR_EMAIL:-contact@forge-3.com}"

sha="$(git -C "$root" rev-parse --verify "$ref^{commit}")"
if [ -e "$target" ] && [ -n "$(ls -A "$target")" ]; then
  echo "error: $target is not empty" >&2
  exit 1
fi
mkdir -p "$target"
target="$(cd "$target" && pwd)"

echo "Exporting $sha to $target"
git -C "$root" archive --format=tar "$sha" | tar -x -C "$target"

# Internal files must be absent: a missing export-ignore rule must fail loudly, not leak quietly.
forbidden=(TASKS.md PLAN.md docs/DEMO.md docs/b2b-validation.md docs/pr-4-review.md .env deploy/.env.staging deploy/.env.production .data)
for path in "${forbidden[@]}"; do
  if [ -e "$target/$path" ]; then
    echo "error: internal path $path is present in the export" >&2
    exit 1
  fi
done
if find "$target" -name '*.pdf' -o -name 'DEMO-*.md' -o -name '*.pem' -o -name '*.key' | grep -q .; then
  echo "error: PDF, demo, key or certificate files are present in the export:" >&2
  find "$target" -name '*.pdf' -o -name 'DEMO-*.md' -o -name '*.pem' -o -name '*.key' >&2
  exit 1
fi
for required in .gitleaks.toml LICENSE README.md CONTRIBUTING.md CODE_OF_CONDUCT.md SECURITY.md; do
  [ -f "$target/$required" ] || { echo "error: $required is missing" >&2; exit 1; }
done

git -C "$target" init -q -b main
git -C "$target" add -A
GIT_AUTHOR_NAME="$name" GIT_AUTHOR_EMAIL="$email" GIT_COMMITTER_NAME="$name" GIT_COMMITTER_EMAIL="$email" \
  git -C "$target" commit -q -m "Initial public release"

if command -v gitleaks >/dev/null 2>&1; then
  gitleaks dir "$target" --config "$target/.gitleaks.toml" --redact --no-banner
elif command -v docker >/dev/null 2>&1; then
  docker run --rm -v "$target:/repo:ro" zricethezav/gitleaks:v8.30.0 dir /repo --config /repo/.gitleaks.toml --redact --no-banner
else
  echo "warning: gitleaks not available, secret scan skipped" >&2
fi

echo
echo "Done: $(git -C "$target" rev-parse --short HEAD) in $target ($(git -C "$target" ls-files | wc -l) files)."
echo "Review it, then push it yourself, for example:"
echo "  git -C \"$target\" remote add origin git@github.com:<org>/<repo>.git && git -C \"$target\" push -u origin main"
