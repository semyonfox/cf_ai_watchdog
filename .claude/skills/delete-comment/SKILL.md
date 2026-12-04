---
name: delete-comment
description: Use when auditing or deleting code comments, or updating the comment baseline.
---

# Delete comments

1. Read the surrounding code. Delete comments that repeat it or describe old
   behaviour. Delete comments that justify a workaround and file a GitHub issue
   per underlying fix, grouping trivial ones.
2. Keep a one- or two-line comment when it explains a decision that matters at
   that spot. Move longer or cross-file decisions to an ADR and use a one-line
   `ADR-NNNN` pointer where the reason is needed. Use an existing ADR directory
   when available. Skip creating a directory for a single record.
3. Leave generated, vendored, fixture and migration files out of the audit.
   Never edit an applied migration.
4. Run `pnpm check:comments`. The count for each file must match
   `.comment-baseline.json`. Lower the entry when deleting comments and remove
   zero-count entries. New files start at zero. If a necessary new comment
   raises a count, update that file's entry in the same PR so it is visible in
   review. The check exempts tool directives, licence headers, shebangs and ADR
   pointers.
5. Run `pnpm run check`. Report the audit counts, lines removed and any issues
   filed.
