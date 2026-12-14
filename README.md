# Quizbeam

A mobile-friendly, Kahoot-style live quiz app hosted on Cloudflare Workers. Build questionnaires in an interactive host studio, invite players with a six-digit code or QR, run timed rounds, and show the top five.

## Run locally

Requires Node.js 22+ and npm.

```powershell
npm install
Copy-Item .dev.vars.example .dev.vars
# Edit .dev.vars and set a long, unique HOST_PASSWORD.
npm run dev
```

Open the local URL printed by Wrangler. Use separate browsers or private windows for the host and players. QR codes use the current site's URL: a localhost QR cannot be used from another device. Deploy to get a public HTTPS join link.

## Deploy to Cloudflare

```powershell
npx wrangler login
npx wrangler secret put HOST_PASSWORD
npm run deploy
```

Enter your host password at the secret prompt; never commit it. Wrangler deploys static assets, the API, and SQLite-backed Durable Objects for persistent game rooms. Use the resulting `workers.dev` HTTPS URL, or attach a custom domain in the Cloudflare dashboard. No Tunnel or always-on personal computer is needed. You need a Cloudflare account with Workers and Durable Objects available; billing and usage limits depend on your plan.

### Deploy through the GitHub-connected Cloudflare dashboard

The Worker name in `wrangler.jsonc` is `cetirizine`, matching the Cloudflare project. Quizbeam remains the app's display name.

Push the latest code to your connected GitHub branch, then use these build settings:

- **Root directory:** repository root (`/`)
- **Build command:** leave empty; Wrangler's custom build runs `npm run build`
- **Deploy command:** `npx wrangler deploy`

Wrangler builds the browser bundle automatically during development and deployment. Do not commit the generated `public/app.js`.

In the Worker's **Settings > Variables and Secrets**, add `HOST_PASSWORD` as a **Secret** for production. This is a runtime secret, not a build variable; never add its value to GitHub or `wrangler.jsonc`. Redeploy after configuring it.

An **Initializing build environment** log alone does not indicate an application failure. If the build fails, inspect the later build/deploy logs.

## Play

1. Select **Host a quiz**, sign in, and enter a title.
2. Add 1-50 questions manually, or import CSV/Excel questions. Choose the correct answer and a 5-120 second timer.
3. **Save draft** keeps the questionnaire in this browser's local storage. **Open the lobby** creates a fresh game.
4. Display the lobby QR or share its link. Up to 200 players join with unique nicknames, without accounts.
5. Start the quiz. The host sees questions but cannot submit answers. Players lock in one answer per round.
6. Answers reveal when everyone has answered, the timer expires, or the host closes the round. The host advances to the next question.
7. Show the top five after the final round. Download all player results as CSV.

Each correct answer earns **1,000 points**, with **no speed bonus**. Incorrect or missing answers earn zero. Tied scores share competition ranks (1, 1, 3); join order is only a stable display tie-breaker. The top-five display contains at most five players, even when the fifth-place score is tied.

## Import questions in the host studio

Select **Download a template with five test questions**, edit it, choose a file, and click **Import questions**. CSV files must be comma-separated UTF-8; Excel files must use `.xlsx` (not legacy `.xls`). Only the first Excel worksheet is imported. Files are read locally, not uploaded to a third-party service.

Use these headers (case-insensitive; spaces may replace underscores):

| Column | Value |
| --- | --- |
| `question` | Question text |
| `option_a`, `option_b` | Required answer options |
| `option_c`, `option_d` | Optional additional options; do not leave gaps |
| `correct_answer` | A-D (case-insensitive), or matching answer text (case-insensitive); a single A-D is interpreted as an option letter |
| `seconds` | Optional integer from 5-120; blank defaults to 30 |

Imports support 2-4 distinct options, up to 50 questions, and files up to 2 MB. Extra or duplicate column headers and invalid rows are rejected with an error; no partial questionnaire is imported. Blank rows are ignored. Excel date/boolean cells are rejected; format question and answer cells as text when necessary.

Choose **Add to existing questions** (default) or **Replace existing questions**. Replacement asks for confirmation when questions already exist. The empty starting question is treated as a placeholder when adding. Imported questions remain editable and are not saved automatically; select **Save draft** to persist them. The title is preserved, or derived from the filename when blank.

### Export a questionnaire for reuse

In the host studio, complete the quiz title and questions, then select **Export CSV**. The downloaded UTF-8 CSV uses the quiz title as its filename and includes all questions, answer options, correct-answer letters, and timers. You do not need to save the draft first.

To reuse it, select the exported file under **Question file**, choose add or replace mode, and click **Import questions**. You can edit it in Excel and save it as CSV or `.xlsx` before importing. The quiz title is not a CSV column: on import an existing title is retained, or a blank title is filled from the filename.

Exports escape formula-like text for spreadsheet safety. Keep the generated `quizbeam_export` column (value `1`) so re-import restores the original text, including genuine apostrophes. Ordinary template imports without this column remain unchanged. Exported files contain the answer key; share them only with hosts.

## Persistence and boundaries

- Room state and scores survive Worker restarts. Rooms expire **24 hours after creation**, including their player nicknames and results. Download results before expiry.
- Refreshing the same browser tab restores its host/player session via session storage. Keep the host tab available; there is no cross-device host recovery in this first version.
- Host login lasts eight hours. An existing room's host session lasts until that room expires. Rotating the password invalidates login tokens, but does not revoke already-created room tokens.
- Players cannot join after the quiz starts. All players see the current question on their devices.
- Correct answers and future questions are withheld from players until appropriate; room and player tokens never appear in public snapshots.
- Live updates use one-second polling. The displayed timer synchronizes with server time; the server enforces deadlines.
- Drafts are local to the host's browser. There is no account system or shared question library.
- This first version is intended for small, trusted groups. Use a strong password. Before broadly advertising it, configure Cloudflare rate limiting for `/api/login`, `/api/rooms/*/join`, and other API endpoints to limit password guessing, join spam, and polling abuse. The player limit is a guardrail, not a verified load-test capacity.

## Checks

```powershell
npm test
npm run build
npx wrangler deploy --dry-run
```

To exercise the real local Worker API, leave `npm run dev` running on port 8787 and run in another PowerShell window:

```powershell
$env:QUIZ_TEST_PASSWORD = "your-local-host-password"
npm run test:integration
Remove-Item Env:\QUIZ_TEST_PASSWORD
```

This creates a test room on localhost and checks authentication, concurrent answers, timers, scoring, stale host commands, and the top five.

The build runs TypeScript checking and bundles the browser app locally; no third-party CDN scripts or fonts are required.
