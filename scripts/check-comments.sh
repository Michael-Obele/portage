#!/usr/bin/env bash
# Comment-bloat gate. AGENTS.md ## Comments is the contract; this only counts.
# Generated files, third-party targets and bench evidence are out of scope.
set -uo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
HEADER_MAX=6
RUN_MAX=3
DOC_MAX=6
LINE_MAX=110

specs=("$@")
[ "${#specs[@]}" -gt 0 ] || specs=('*.ts' '*.svelte' '*.rs' '*.sh')

# Skipped: src/scan (CI-frozen) and components/ui (generated).
files="$(git -C "$repo" ls-files -- "${specs[@]}" \
  | grep -E '\.(ts|svelte|rs|sh)$' \
  | grep -v -E '^(apps/desktop/src/lib/components/ui/|bench/|.*(/target/)|src/scan/)')"

bad=0
while IFS= read -r f; do
  [ -n "$f" ] || continue
  awk -v F="$f" -v HEADER_MAX="$HEADER_MAX" -v RUN_MAX="$RUN_MAX" \
      -v DOC_MAX="$DOC_MAX" -v LINE_MAX="$LINE_MAX" '
    function trim(s) { sub(/^[ \t]+/, "", s); return s }
    function isc(l, ext) {
      if (ext == "sh") return l ~ /^#/
      if (l ~ /^(\/\/|\/\*|\*)/) return 1
      if (ext == "svelte" && l ~ /^<!--/) return 1
      return 0
    }
    { raw[NR] = $0; line[NR] = trim($0) }
    END {
      ext = F; sub(/.*\./, "", ext)
      bad = 0

      # Top-of-file header: first comment block, blank lines allowed before it.
      start = (line[1] ~ /^#!/) ? 2 : 1
      seen = 0; n = 0; i = start
      while (i <= NR) {
        l = line[i]
        if (l == "" && !seen) { i++; continue }
        if (isc(l, ext)) { seen = 1; n++; i++; continue }
        break
      }
      if (n > HEADER_MAX) {
        printf "%s:%d: header %d lines (max %d)\n", F, start, n, HEADER_MAX
        bad = 1
      }

      # Runs of comments.
      i = 1
      while (i <= NR) {
        if (isc(line[i], ext)) {
          j = i; n = 0; doc = (line[i] ~ /^\/\*/ || line[i] ~ /^<!--/)
          while (j <= NR && isc(line[j], ext)) { n++; j++ }
          lim = doc ? DOC_MAX : RUN_MAX
          if (n > lim) {
            printf "%s:%d: comment run %d lines (max %d)\n", F, i, n, lim
            bad = 1
          }
          i = j
        } else i++
      }

      # A single comment line past LINE_MAX.
      for (k = 1; k <= NR; k++)
        if (isc(line[k], ext) && length(raw[k]) > LINE_MAX) {
          printf "%s:%d: comment %d cols (max %d)\n", F, k, length(raw[k]), LINE_MAX
          bad = 1
        }
      exit bad
    }' "$repo/$f" || bad=1
done <<<"$files"

if [ "$bad" -eq 0 ]; then
  echo "comments: clean"
else
  echo "comments: see AGENTS.md ## Comments"
fi
exit "$bad"
