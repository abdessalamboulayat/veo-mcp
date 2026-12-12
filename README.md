# veo-mcp

An [MCP](https://modelcontextprotocol.io) server that lets AI agents generate videos with Google's **Veo** models, built for the parts that go wrong in practice: videos take minutes to render, every second costs money, and agents retry.

## Why this exists

A naive "generate video" tool has three problems when an agent drives it:

| Problem               | What goes wrong                                                                    | How veo-mcp handles it                                                                                                                     |
| --------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| **Long-running jobs** | A render takes minutes. A blocking tool call times out, and a crash loses the job. | `generate_video` returns a job ID immediately. Jobs are stored in SQLite and a background poller finishes them, including after a restart. |
| **Real money**        | Veo bills per second of output. A looping agent can burn a budget fast.            | Every job gets a cost estimate. Per-job, daily and monthly caps are enforced before anything is submitted.                                 |
| **Retries**           | A timed-out request may have been accepted. Retrying blindly means paying twice.   | Requests carry an idempotency key, and ambiguous submissions are flagged for review instead of resubmitted.                                |

## Status

Early development. The job, budget and recovery logic is covered by unit tests against a mock client. **A full end-to-end run against the live Veo API is still pending**, so treat real-API behaviour as unverified until that is done. See [Limitations](#limitations).

## Features

- Asynchronous, durable video generation jobs (SQLite, survives restarts)
- Cost estimation and enforced budgets (per job, per day, per month)
- Idempotent submissions via a caller-supplied `requestId`
- Crash recovery: unfinished jobs resume on startup; ambiguous submissions are never auto-resubmitted
- Atomic downloads (written to a `.part` file, then renamed)
- `--no-spend` mode that hides the paid tool entirely
- Free mock mode for demos and development
- Provider-agnostic core: Veo sits behind a small `VideoGenerationClient` interface

## Quick start

### Requirements

- Node.js 20 or newer
- A Gemini API key with **paid billing enabled** (Veo is not available on the free tier). Create one in [Google AI Studio](https://aistudio.google.com).

### Try it for free (mock mode)

No API key and no cost. The mock client simulates a render and writes a dummy file.

```json
{
  "mcpServers": {
    "veo-mcp": {
      "command": "node",
      "args": ["/absolute/path/to/veo-mcp/dist/index.js"],
      "env": {
        "VEO_MOCK": "1",
        "VEO_DATA_DIR": "/absolute/path/to/veo-data"
      }
    }
  }
}
```

### Real use

```json
{
  "mcpServers": {
    "veo-mcp": {
      "command": "npx",
      "args": ["-y", "veo-mcp"],
      "env": {
        "GEMINI_API_KEY": "your-key-here",
        "VEO_DATA_DIR": "/absolute/path/to/veo-data",
        "VEO_MODEL": "veo-3.1-fast-generate-preview",
        "VEO_DAILY_BUDGET_USD": "3"
      }
    }
  }
}
```

The `npx` form works once the package is published. Until then, build from source (see [Development](#development)) and use `node /absolute/path/to/dist/index.js` as the command.

### Adding it to Claude Desktop

Open **Settings → Developer → Edit Config**, add the entry inside the `mcpServers` object, save, and fully restart the app. Use absolute paths, and on Windows write them with forward slashes or doubled backslashes. Other MCP clients that support local stdio servers use the same `command`, `args` and `env` fields.

## Tools

| Tool             | Cost     | Purpose                                                                       |
| ---------------- | -------- | ----------------------------------------------------------------------------- |
| `generate_video` | **Paid** | Starts a generation and returns a job ID immediately.                         |
| `get_job_status` | Free     | Returns the current state of a job.                                           |
| `estimate_cost`  | Free     | Dry run: price of a request and whether the budget allows it. Creates no job. |

### `generate_video` / `estimate_cost` input

| Field             | Type                            | Default   | Notes                                                                     |
| ----------------- | ------------------------------- | --------- | ------------------------------------------------------------------------- |
| `prompt`          | string                          | required  | Description of the video.                                                 |
| `aspectRatio`     | `"16:9"` \| `"9:16"`            | `"16:9"`  |                                                                           |
| `resolution`      | `"720p"` \| `"1080p"` \| `"4k"` | `"720p"`  | Not every model supports every resolution.                                |
| `durationSeconds` | `4` \| `6` \| `8`               | `8`       | **1080p and 4k require 8 seconds.**                                       |
| `requestId`       | string (optional)               | generated | Reuse the same value when retrying a request so it is never billed twice. |

The model is **server configuration** (`VEO_MODEL`), not a tool argument. An agent cannot switch itself to a more expensive model.

### Typical flow

1. The agent calls `estimate_cost` (optional) to see the price and remaining budget.
2. The agent calls `generate_video` with a `requestId` and gets back a job ID.
3. The agent calls `get_job_status` every so often until the status is `completed`.
4. The video is at `outputPath` on the machine running the server.

Example `get_job_status` result:

```json
{
  "jobId": "req-42",
  "executionId": 7,
  "attempt": 1,
  "status": "completed",
  "operationId": "operations/abc123",
  "outputPath": "/home/me/veo-data/outputs/execution-7.mp4",
  "errorReason": null,
  "retryable": null
}
```

Example `estimate_cost` result:

```json
{
  "model": "veo-3.1-fast-generate-preview",
  "estimatedCostUsd": 0.8,
  "allowed": true,
  "reason": null,
  "remainingUsd": { "today": 4.2, "month": 19.2 }
}
```

### Job states

| Status         | Meaning                                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------------- |
| `submitting`   | Recorded locally, request being sent to Veo.                                                                  |
| `running`      | Accepted by Veo, rendering.                                                                                   |
| `downloading`  | Render finished, saving the file.                                                                             |
| `completed`    | File saved; `outputPath` is set.                                                                              |
| `failed`       | Rejected or failed. `errorReason` explains, and `retryable` says whether trying again makes sense.            |
| `needs_review` | The submission outcome is unknown and it may have been billed. See [Reliability design](#reliability-design). |
| `cancelled`    | Reserved for future use.                                                                                      |

## Configuration

Only `GEMINI_API_KEY` is required, and only outside mock mode. Everything else has a default.

| Variable                   | Default                    | Purpose                                                          |
| -------------------------- | -------------------------- | ---------------------------------------------------------------- |
| `GEMINI_API_KEY`           | none                       | Gemini API key. Required unless `VEO_MOCK=1`.                    |
| `VEO_DATA_DIR`             | `./veo-data`               | Where `jobs.db` and `outputs/` live. Use an absolute path.       |
| `VEO_MODEL`                | `veo-3.1-generate-preview` | Veo model ID.                                                    |
| `VEO_MOCK`                 | off                        | `1` uses the free mock client.                                   |
| `VEO_NO_SPEND`             | off                        | `1` hides `generate_video`. Same as the `--no-spend` argument.   |
| `VEO_MAX_COST_PER_JOB_USD` | `4`                        | Cap on one job's estimated cost.                                 |
| `VEO_DAILY_BUDGET_USD`     | `5`                        | Daily cap (UTC day).                                             |
| `VEO_MONTHLY_BUDGET_USD`   | `20`                       | Monthly cap (UTC month).                                         |
| `VEO_PRICE_PER_SECOND_USD` | none                       | Overrides the built-in price table. Needed for models not in it. |

Invalid values (for example a non-numeric budget) stop the server at startup with a clear error.

The defaults are deliberately small. Raise them when you are comfortable with how the server behaves.

### No-spend mode

Start the server with `--no-spend` (or `VEO_NO_SPEND=1`) and `generate_video` is not registered at all, so a connected agent cannot see or call it. `estimate_cost` and `get_job_status` still work, and the poller keeps finishing jobs you already submitted, since polling and downloading are free.

```json
"args": ["/absolute/path/to/dist/index.js", "--no-spend"]
```

## Cost controls

- **Estimates** are `price per second × duration`, from a built-in price table keyed by model and resolution.
- **Fail closed.** An unknown model or an unsupported resolution is an error, never a guess. Set `VEO_PRICE_PER_SECOND_USD` to use a model that is not in the table.
- **Checked atomically.** The budget check and the job insert happen in the same database transaction, so two simultaneous calls cannot both slip under the cap.
- **What counts as spent.** Every job counts at its estimated cost, except requests that Veo rejected at submission and never started. Jobs that failed _after_ Veo started them, and jobs in `needs_review`, still count, because billing for those is not certain. The guard errs toward over-counting.
- **Windows are UTC.** The daily and monthly budgets reset at midnight UTC, not local time.
- **Prices change.** The built-in table was compiled from public summaries of Google's pricing and may be out of date. Check [Google's pricing page](https://ai.google.dev/gemini-api/docs/pricing) and use `VEO_PRICE_PER_SECOND_USD` if it differs. Estimates are estimates: your Google Cloud bill is the source of truth.

## Reliability design

**Durable jobs.** Each job is a row in SQLite, written _before_ the paid call is made. A background poller picks up every `running` or `downloading` job on startup, so a restart or crash does not lose work.

**Idempotency.** `requestId` is stored as a unique key. Sending the same one again returns the existing job and never calls Veo a second time. Without one, the server generates a key, which protects its own internal retries but not an agent that simply calls the tool twice. Tell agents to reuse a `requestId` when retrying.

**The crash window.** If the process dies after sending a request but before recording Veo's operation ID, nobody knows whether Veo accepted it. On startup these jobs are moved to `needs_review` and are **never resubmitted automatically**. Likewise, errors that do not clearly mean "rejected" (network failures, timeouts, 5xx responses) lead to `needs_review` instead of `failed`. Check your Veo usage and resubmit with a new `requestId` if appropriate.

**Poll errors are not job failures.** If a status check throws (a network blip, say), the job stays `running` and is checked again on the next pass. Only after several consecutive errors does it become `failed`.

**Atomic downloads.** Videos are downloaded to `<file>.part`, checked for a non-zero size, then renamed. A crash mid-download never leaves a corrupt file at the final path.

**Guarded state changes.** Every transition checks the current status in the SQL `WHERE` clause. A late or duplicate update cannot move a job backwards, for example from `completed` to `failed`.

**Safe file paths.** Output filenames come from the internal execution ID, never from agent input, so an agent cannot choose where files are written.

**Protocol hygiene.** The server speaks MCP over stdio, so nothing may write to stdout except the protocol. All logging goes to stderr.

```mermaid
stateDiagram-v2
    [*] --> submitting
    submitting --> running: Veo accepted
    submitting --> failed: clearly rejected
    submitting --> needs_review: outcome unknown
    running --> downloading: render finished
    running --> failed: Veo reported failure
    downloading --> completed: file saved
    downloading --> failed
    completed --> [*]
    failed --> [*]
    needs_review --> [*]
```

## Architecture

```mermaid
flowchart LR
    Agent[MCP client / agent] -->|stdio| Server[MCP server<br/>tools]
    Server --> Service[JobService<br/>validation, cost, idempotency]
    Service --> Store[(JobStore<br/>SQLite)]
    Service --> Client[VideoGenerationClient]
    Poller[JobPoller<br/>background] --> Store
    Poller --> Client
    Client --> Veo[VeoClient<br/>Gemini API]
    Client --> Mock[MockVideoClient]
    Poller --> Files[(outputs/*.mp4)]
```

```
src/
├── index.ts                  entry point: wiring and shutdown
├── config.ts                 environment parsing and validation
├── server.ts                 MCP tool registration
├── budget/
│   ├── pricing.ts            price table and cost estimation
│   └── guard.ts              budget rules (pure functions)
├── jobs/
│   ├── store.ts              SQLite persistence and state transitions
│   ├── jobService.ts         generate / estimate / lookup
│   └── poller.ts             background completion of jobs
└── veo/
    ├── models.ts             request schema and shared types
    ├── videoGenerationClient.ts   provider interface
    ├── veoClient.ts          Gemini API implementation
    └── mockVideoClient.ts    free fake for tests and demos
```

The `VideoGenerationClient` interface has three methods: `submit`, `getStatus`, and `download`. Everything above it is tested without network access, and another provider could be added behind it.

### Data directory

```
veo-data/
├── jobs.db              SQLite database (job_instance, job_execution)
├── jobs.db-wal / -shm   SQLite write-ahead log files, present while running
└── outputs/
    └── execution-<id>.mp4
```

Don't delete `jobs.db` while jobs are running: it is how unfinished jobs resume. Run only one server per data directory.

## Development

```bash
git clone https://github.com/<your-github-user>/veo-mcp.git
cd veo-mcp
npm install
npm run build
```

| Script                                  | Purpose                     |
| --------------------------------------- | --------------------------- |
| `npm run build`                         | Bundle to `dist/`           |
| `npm run dev`                           | Rebuild on change           |
| `npm test`                              | Run the test suite (Vitest) |
| `npm run typecheck`                     | TypeScript check, no output |
| `npm run lint` / `npm run format:check` | ESLint and Prettier         |

Tests use an in-memory SQLite database and a fake client, so they never touch the network or cost anything. Run the server against the mock with `VEO_MOCK=1`. Note that mock mode still applies the budget guard using the real price table, so a demo can hit the daily cap; raise the limits if that gets in the way.

## Limitations

- **Not yet verified end to end against the live Veo API.** Details such as the exact error shape and whether polling works with only a stored operation name still need a real run.
- **Model availability changes.** Google retires preview model IDs. If `VEO_MODEL` stops working, set it to a current model and make sure it has a price (table entry or `VEO_PRICE_PER_SECOND_USD`).
- **Text-to-video only.** No image-to-video, video extension, or reference images yet.
- **Local stdio only.** No remote (HTTP) transport or authentication.
- **One server per data directory.**
- **No automatic retries yet.** The store records attempts and a `retryable` flag, but a failed job is not resubmitted automatically.
- **Costs are estimates**, based on a price table that can go stale.

## Roadmap

- [ ] End-to-end verification against the live API
- [ ] `list_jobs` and `cancel_job` tools
- [ ] Automatic retry of retryable failures as new attempts
- [ ] Maximum runtime for jobs stuck in `running`
- [ ] Image-to-video and video extension
- [ ] Streamable HTTP transport with authentication
- [ ] Support for Gemini Omni Flash behind the same client interface

## Security notes

- Keep your API key out of the repository. Put it in the MCP client's `env` block or your environment, and add `.env` to `.gitignore`.
- The server writes only inside `VEO_DATA_DIR`.
- Budgets protect against accidents and runaway agents, not against someone with direct access to your API key.

## License

MIT © Abdessalam Boulayat
