# rclone Import Tabs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Ship the approved four-tab rclone import UI with independent drafts, reusable starter templates, and real preview/import behavior.

**Architecture:** Extract the import form from the remote workspace module; retain existing backend endpoints and token/revision checks. Keep personal discovery isolated and template generation pure so browser and Node tests can exercise meaningful behavior separately.

**Tech Stack:** Existing React 19, Vite 6, Node 22, and Playwright; no added dependencies.

**Spec:** `docs/superpowers/specs/2026-12-30-rclone-import-tabs-design.md`

## Global Constraints

- Tab order: 粘贴文本、上传文件、个人配置、NAS 文件. Default: 个人配置.
- Preserve the approved demo's independent drafts, append-only templates, source information, preview/back and replacement confirmation.
- Upload/paste accept UTF-8 plaintext up to 65,536 bytes; no source credentials appear in preview UI.
- Preserve current authorization, source-token, revision, and supported-backend rules.
- Work only in the existing project-local feature worktree; English Conventional Commits without Co-Authored-By.

## Review Focus

- Personal discovery unavailable or delayed: other tabs remain usable and automatic responses do not steal selection.
- Upload selection cancelled, invalid, oversized, or superseded: never submit a stale file or copy it into the paste draft.
- Preview/back across different source kinds: submission always uses the current preview's source/config and preserves each draft.
- Templates repeated beside existing/commented sections and near byte limit: preserve content and generate unique valid names.
- Narrow panel with long filenames, paths, or errors: no horizontal overflow; keyboard navigation follows displayed order.

---

### Task 1: Template generation

**Files:** Create `src/backup-rclone-templates.mjs`, `backup-rclone-templates.test.mjs`.

**Interfaces:** Export `rcloneTemplates` (type to fields/help) and `appendRcloneTemplate(config, type)` returning `{config, name, selectionStart, selectionEnd}`; reject invalid types and results over 65,536 UTF-8 bytes.

- [x] Add failing Node tests for four templates parsed by `parseRcloneFile`, allowed fields, incomplete SFTP handling, preserving existing text, repeated/colliding names, comment-bearing section lines, unsupported type, and Unicode size boundary.
- [x] Run `node --test backup-rclone-templates.test.mjs`; expected failure before the module exists.
- [x] Implement the approved template fields and append function, then rerun; expected all pass.
- [x] Commit the template module and tests as `feat(rclone): add starter configuration templates`.

### Task 2: Four-tab real import UI

**Files:** Create `src/backup-rclone-import.jsx`; modify `src/backup-rclone.jsx`, `src/backup-rclone-sources.jsx`, `src/backup-app.css`, `scripts/check-rclone-ui.mjs`, `scripts/check-rclone-imports.mjs`, `scripts/check-rclone-import-edges.mjs`, the main app callback, Docker CI, and standalone UI checks.

**Interfaces:** Preserve `RcloneImportForm({shares,onDiscover,onPreview,onSave,onCancel,onDirty,busy})` and request bodies. `RclonePersonalSource({onDiscover,onSelect,busy})` reports the readable selection or null. Consume Task 1 templates without reproducing generation logic.

- [x] Extend browser regression before UI edits: fixed tab order/default, independent drafts, template insertion/name selection, keyboard movement, preview source/back, real upload/paste/NAS/personal saves, upload rejection/cancel, late discovery/no available personal source, and five viewport widths.
- [x] Build and run `DB_PLAYWRIGHT_MODULE=/Users/timandes/Projects/fnos/duplicity-backup/scripts/browser-tools/node_modules/playwright node scripts/check-ui-parity.mjs`; expected failure for missing tab UI. The final dedicated runner is `scripts/check-rclone-imports.mjs`, because the old parity suite has an unrelated baseline failure documented in validation.
- [x] Extract and implement the form and personal-source component; apply scoped styles matching the approved demo. Keep drafts mounted in state across preview and submit only the active source; retain server tokens and expected revisions.
- [x] Run template tests, `npm test`, `npm run build`, source browser HTTP/HTTPS checks, and `node scripts/check-standalone-ui.mjs` with the existing browser tool path; expected all applicable checks pass.
- [x] Record validation, inspect the final diff, and commit implementation as `feat(rclone): separate configuration imports into tabs`.

## Completion

Review the complete branch against the approved design with a fresh reviewer, resolve material findings with targeted regression coverage, and leave the feature branch reviewable. Report validation and any environment-limited checks. Do not merge, push, publish, or upgrade a NAS as part of this request.
