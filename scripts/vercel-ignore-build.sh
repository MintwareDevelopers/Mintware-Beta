#!/usr/bin/env bash
# Vercel "Ignored Build Step": exit 0 skips the build, exit 1 builds.
# Skips only when every change since the last deployed commit is documentation (docs/, .claude/, *.md),
# which the site never reads. Anything unknown (no previous SHA, shallow clone) builds.
base="${VERCEL_GIT_PREVIOUS_SHA:-}"
[ -n "$base" ] || base="$(git rev-parse -q --verify HEAD^ 2>/dev/null)" || exit 1
git cat-file -e "${base}^{commit}" 2>/dev/null || exit 1
# Redeploying the same commit is how changed environment variables go live, so it must build.
[ "$(git rev-parse "${base}^{commit}")" != "$(git rev-parse HEAD)" ] || exit 1
if git diff --quiet "$base" HEAD -- . ':(exclude)docs' ':(exclude).claude' ':(exclude)*.md'; then
  echo "Documentation-only change since ${base:0:9}: skipping build"
  exit 0
fi
exit 1
