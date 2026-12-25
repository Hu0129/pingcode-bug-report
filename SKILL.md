---
name: pingcode-bug-report
description: Turn a test screenshot and short note into a PingCode bug with the original image shown directly in the description; also update existing bugs without losing images.
---

# PingCode Bug Report

Use this skill when the user asks to file or update a PingCode bug. Prefer the REST-backed CLI. Browser or desktop UI automation is a last resort. The CLI submits a structured report; screenshot interpretation and triage happen in the current agent session, not in the script.

## Assess the evidence

Read the user's screenshot and note. Use only supported facts:

```text
Title: [frontend/backend/both][module or rule] observed abnormality
Scene: material/data and action, with up to three steps if needed
Actual: observed incorrect result
Expected: correct result supported by the requirement or user
Evidence: original screenshot, locator link, material ID when available
```

In Chinese reports, use the natural equivalents: 标题、场景、实际、预期、证据. Do not invent an expected result, root cause, link, or material ID. Distinguish severity (impact) from priority (urgency), and select labels from the target project's live options. Escalate uncertain P0/P1 impact for user confirmation.

Classify frontend only when rendering or interaction is wrong despite correct API data. Classify backend when an API response, server log, or persisted data supports it. If a screenshot alone cannot distinguish them, ask for the relevant response, log, related screenshot, or the user's manual classification. Do not infer an assignee from a past example.

Confirm the project and a usable locator when they are not clear. A screenshot visible in chat is not automatically a local file: obtain its actual local path before submission. If the image bytes are inaccessible, ask for a file or path and do not claim it was attached.

Assign the bug with `assignee` when requested. Set `frontendDevelopers` or `backendDevelopers` only when the user names those developers; the tool validates the corresponding project properties. Do not assume an old assignee or developer is the current user.

## Create

See [README.md](README.md) for the JSON schema and credential setup. Save a report JSON outside the repository, with absolute local image paths. Run `node bin/pingcode-bug-report.js create --input FILE --dry-run` and inspect resolved fields and upload plan. Then, when the user has requested submission and the facts are clear, run `--submit` without redundant approval.

The script uploads each original image with PingCode's public-image API and writes an `<img>` into the evidence section of the bug description. After creation it reads the item back and checks both the saved image tags and the image bytes. A partial result needs investigation; do not blindly resubmit after an uncertain response. Search the exact title before retrying.

## Update

Read and identify the existing bug before replacement. Preserve unrelated evidence. Use a local HTML description and `node bin/pingcode-bug-report.js update --input FILE --dry-run`, then `--submit` after confirming the patch and attachment plan. The update helper retains existing `<img>` tags and skips attachments with matching title and size; that match is not a content-hash proof. Never put credentials, temporary image tokens, real screenshots, or work-item exports into this repository.
