#!/bin/sh
# Publish a static snapshot without checking out the Pages branch or staging
# local application changes. The first Pages commit is already on origin.
set -eu
cd "$(dirname "$0")/.."
branch=codex/gh-pages
case "$(git remote get-url --push origin)" in
  https://github.com/Manannikov-Nikita/miracle|https://github.com/Manannikov-Nikita/miracle.git|git@github.com:Manannikov-Nikita/miracle.git) ;;
  *) echo 'Unexpected push target for Miracle Pages' >&2; exit 1 ;;
esac
case "${1-}" in
  "") npm run landing:build ;;
  --built|--check) test -s landing/dist/index.html ;;
  *) echo 'Usage: sh landing/publish.sh [--built|--check]' >&2; exit 1 ;;
esac
version=$(node -p 'require("./package.json").version')
grep -Fq "id=\"changelog-$version\"" landing/dist/index.html
if [ "${1-}" = --check ]; then
  previous=$(git rev-parse --verify "refs/remotes/origin/$branch^{commit}")
else
  git fetch --no-tags origin "refs/heads/$branch"
  previous=$(git rev-parse --verify 'FETCH_HEAD^{commit}')
fi
cp LICENSE landing/dist/LICENSE.txt
cp THIRD_PARTY_NOTICES.md landing/dist/THIRD_PARTY_NOTICES.txt
touch landing/dist/.nojekyll

temp=$(mktemp -d)
trap 'rm -f "$temp/index" "$temp/index.lock"; rmdir "$temp"' EXIT
export GIT_INDEX_FILE="$temp/index"
git_dir=$(git rev-parse --absolute-git-dir)
export GIT_DIR="$git_dir"
cd landing/dist
export GIT_WORK_TREE="$PWD"
git read-tree --empty
git add --force -- .nojekyll index.html favicon.svg connection-engines.svg fonts/fonts.css assets LICENSE.txt THIRD_PARTY_NOTICES.txt
tree=$(git write-tree)
if [ "$tree" = "$(git rev-parse "$previous^{tree}")" ]; then
  echo 'GitHub Pages is already up to date.'
  exit 0
fi
git diff --stat "$previous" "$tree"
if [ "${1-}" = --check ]; then
  echo "Local Pages tree: $tree"
  exit 0
fi
commit=$(git commit-tree "$tree" -p "$previous" -m "Update Miracle landing page for v$version")
git push origin "$commit:refs/heads/$branch"
