# PingCode Bug Report

Screenshot-first bug reporting for PingCode. An agent analyzes the screenshot and writes the short report; this CLI resolves project fields, uploads the original image, creates the bug with the image **visible in the description**, and verifies the saved result. It also supports controlled updates to existing bugs.

This is an independent tool built on `@metaphorli/pingcode-cli`. It does not include a vision model: the agent must inspect the screenshot and prepare the JSON input.

## Install

Requires Node.js 20 or newer.

```sh
npm ci
```

Use either `PINGCODE_ACCESS_TOKEN`, `PINGCODE_CLIENT_ID` plus `PINGCODE_CLIENT_SECRET`, or a user token cached by `pingcode auth login`. These are environment variables or an existing token cache, never repository files. Optional: `PINGCODE_TOKEN_CACHE`, `PINGCODE_BASE_URL`, `PINGCODE_WORKSPACE_CACHE`. The workspace cache is disabled by default for this tool. For an existing local encrypted-token bridge, set `PINGCODE_TOKEN_HELPER` to a JavaScript module exporting `configureToken()`; on Codex machines, the tool also detects `~/.codex/mcp/pingcode-cli/token.js` when no other credentials or token cache are configured. The bridge and its encrypted token file stay outside this repository.

For Codex, the repository root is also a skill: place it at `~/.codex/skills/pingcode-bug-report` and run `npm ci` there. `SKILL.md` describes the screenshot triage workflow.

## Create a bug

Save a UTF-8 JSON file outside this repository:

```json
{
  "project": "DEMO",
  "title": "[Import] Submitted document shows an incorrect status",
  "area": "backend",
  "scene": "Submit document DOC-1 and open its processing result",
  "actual": "The status is shown as complete while parsing failed",
  "expected": "A failed parse should be shown as failed",
  "images": ["C:/absolute/path/evidence.png"],
  "links": ["https://example.com/record/1"],
  "materialId": "DOC-1",
  "priority": "Normal",
  "severity": "P2",
  "assignee": "Current User",
  "backendDevelopers": ["Current User"]
}
```

`area` is `frontend`, `backend`, or `both`. The tool adds its Chinese area prefix to the title. Project, priority, severity, and assignee names or IDs must uniquely match live PingCode options. `assignee`, `links`, `materialId`, `frontendDevelopers`, and `backendDevelopers` are optional; `images` must contain at least one absolute PNG, JPEG, or WebP path. Developer arrays are only written when supplied, using the legacy field IDs `qianduankaifa` and `houduankaifa`; override these with `developerPropertyIds: {"frontend":"field_id","backend":"field_id"}` if your project differs. The tool validates the fields against the target project. If the project uses a nonstandard severity field, set `severityPropertyId` to its field ID. The agent should not infer priority, severity, ownership, or an expected result without evidence.

```sh
node bin/pingcode-bug-report.js create --input C:/path/report.json --dry-run
node bin/pingcode-bug-report.js create --input C:/path/report.json --submit
```

Dry-run performs live dictionary lookups but no writes. Submission checks for an exact-title duplicate, uploads the original image through `/v2/public_images`, embeds its stable `src` as `<img>` in the evidence section, creates the work item, then reads it back. `status: partial` (exit code 2) means creation may have succeeded but verification did not; inspect the item before any retry. Uploaded images may remain if work-item creation fails.

## Update an existing bug

Use this when replacing a known bug's description or adding task-specific logs. The HTML file should contain the scene, actual result, expected result, and evidence. Existing image tags are preserved.

```json
{
  "identifier": "DEMO-123",
  "project": "DEMO",
  "title": "[Import] Submitted document shows an incorrect status",
  "descriptionFile": "C:/absolute/path/description.html",
  "replaceDescription": true,
  "assignee": "Current User",
  "priority": "Normal",
  "severity": "P2",
  "attachments": [
    { "path": "C:/absolute/path/task.log", "title": "task.log" }
  ]
}
```

`assignee`, `priority`, `severity`, and `attachments` are optional. Replacing a description always requires `replaceDescription: true`. The update helper resolves the exact identifier to a raw work-item ID, shows a dry-run patch and attachment plan, verifies changed fields, and skips an attachment when its title and size match an existing one. A title-and-size match does not prove identical bytes.

```sh
node bin/pingcode-bug-report.js update --input C:/path/update.json --dry-run
node bin/pingcode-bug-report.js update --input C:/path/update.json --submit
```

No live PingCode write is needed to run the test suite: `npm test` uses mocks and temporary fixtures.
