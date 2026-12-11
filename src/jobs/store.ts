import Database from 'better-sqlite3';
import type { GenerateVideoRequest } from '../veo/models.js';
import { number } from 'zod';
import { assertWithinBudget, BudgetLimits, Spend } from '../budget/guard.js';

export type ExecutionStatus = 'submitting' | 'running' | 'downloading' | 'completed' | 'failed' | 'cancelled' | 'needs_review';

const TERMINAL: ExecutionStatus[] = ['completed', 'failed', 'cancelled', 'needs_review'];

export interface JobSummary {
  jobId: string;
  executionId: number;
  attempt: number;
  status: ExecutionStatus;
  operationId: string | null;
  outputPath: string | null;
  errorReason: string | null;
  retryable: boolean | null;
}

interface Patch {
  operationId?: string;
  outputPath?: string;
  errorReason?: string;
  retryable?: boolean;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS job_instance (
  id              INTEGER PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  request_json    TEXT NOT NULL,
  model           TEXT NOT NULL,
  created_at      TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS job_execution (
  id                 INTEGER PRIMARY KEY,
  job_instance_id    INTEGER NOT NULL REFERENCES job_instance(id),
  attempt            INTEGER NOT NULL,
  operation_id       TEXT UNIQUE,
  status             TEXT NOT NULL CHECK (status IN
    ('submitting','running','downloading','completed','failed','cancelled','needs_review')),
  estimated_cost_usd REAL NOT NULL,
  output_path        TEXT,
  error_reason       TEXT,
  retryable          INTEGER,
  version            INTEGER NOT NULL DEFAULT 0,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  ended_at           TEXT,
  UNIQUE (job_instance_id, attempt)
);
CREATE INDEX IF NOT EXISTS idx_execution_status ON job_execution(status);
`;

export class JobStore {
  private readonly db: Database.Database;

  constructor(path: string) {
    this.db = new Database(path);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.exec(SCHEMA);
  }

  /** Inserts instance + first execution atomically. created=false means duplicate key. */
  createJob(
    key: string,
    request: GenerateVideoRequest,
    model: string,
    estimatedCostUsd: number,
    limits: BudgetLimits,
  ): { executionId: number; created: boolean } {
    return this.db.transaction(() => {
      const existing = this.db.prepare('SELECT id FROM job_instance WHERE idempotency_key = ?').get(key) as
        { id: number } | undefined;

      if (existing) {
        const latest = this.db
          .prepare('SELECT id FROM job_execution WHERE job_instance_id = ? ORDER BY attempt DESC LIMIT 1')
          .get(existing.id) as { id: number };
        return { executionId: latest.id, created: false };
      }

      if (limits) assertWithinBudget(estimatedCostUsd, this.spendSummary(), limits);

      const now = new Date().toISOString();
      const instance = this.db
        .prepare(
          `INSERT INTO job_instance (idempotency_key, request_json, model, created_at)
           VALUES (?, ?, ?, ?)`,
        )
        .run(key, JSON.stringify(request), model, now);

      const execution = this.db
        .prepare(
          `INSERT INTO job_execution
             (job_instance_id, attempt, status, estimated_cost_usd, created_at, updated_at)
           VALUES (?, 1, 'submitting', ?, ?, ?)`,
        )
        .run(instance.lastInsertRowid, estimatedCostUsd, now, now);

      return { executionId: Number(execution.lastInsertRowid), created: true };
    })();
  }

  spendSummary(now = new Date()): Spend {
    const y = now.getUTCFullYear(),
      m = now.getUTCMonth(),
      d = now.getUTCDate();
    return {
      todayUsd: this.spentSince(new Date(Date.UTC(y, m, d)).toISOString()),
      monthUsd: this.spentSince(new Date(Date.UTC(y, m, 1)).toISOString()),
    };
  }

  private spentSince(isoStart: string): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(estimated_cost_usd), 0) AS total
       FROM job_execution
       WHERE created_at >= ?
         AND NOT (status = 'failed' AND operation_id IS NULL)`,
      )
      .get(isoStart) as { total: number };
    return row.total;
  }

  markRunning(executionId: number, operationId: string): boolean {
    return this.transition(executionId, ['submitting'], 'running', { operationId });
  }

  markDownloading(executionId: number): boolean {
    return this.transition(executionId, ['running'], 'downloading');
  }

  markCompleted(executionId: number, outputPath: string): boolean {
    return this.transition(executionId, ['downloading'], 'completed', { outputPath });
  }

  markFailed(executionId: number, reason: string, retryable: boolean): boolean {
    return this.transition(executionId, ['submitting', 'running', 'downloading'], 'failed', { errorReason: reason, retryable });
  }

  markNeedsReview(executionId: number, reason: string): boolean {
    return this.transition(executionId, ['submitting'], 'needs_review', {
      errorReason: reason,
      retryable: false,
    });
  }

  /** Startup recovery: submissions with no operation id are ambiguous, never auto-resubmit. */
  flagStuckSubmissions(): number {
    const now = new Date().toISOString();
    return this.db
      .prepare(
        `UPDATE job_execution
         SET status = 'needs_review',
             error_reason = 'Process stopped before the submission result was recorded',
             retryable = 0, version = version + 1, updated_at = ?, ended_at = ?
         WHERE status = 'submitting'`,
      )
      .run(now, now).changes;
  }

  /** Executions the poller must keep working on. */
  listActive(): { executionId: number; operationId: string | null; status: ExecutionStatus }[] {
    return this.db
      .prepare(
        `SELECT id AS executionId, operation_id AS operationId, status
         FROM job_execution WHERE status IN ('running', 'downloading')`,
      )
      .all() as { executionId: number; operationId: string | null; status: ExecutionStatus }[];
  }

  /** Latest execution of a job, looked up by the id the agent sees. */
  getJobStatus(key: string): JobSummary | undefined {
    const row = this.db
      .prepare(
        `SELECT i.idempotency_key AS jobId, e.id AS executionId, e.attempt,
                e.status, e.operation_id AS operationId, e.output_path AS outputPath,
                e.error_reason AS errorReason, e.retryable
         FROM job_instance i
         JOIN job_execution e ON e.job_instance_id = i.id
         WHERE i.idempotency_key = ?
         ORDER BY e.attempt DESC LIMIT 1`,
      )
      .get(key) as (Omit<JobSummary, 'retryable'> & { retryable: number | null }) | undefined;

    return row && { ...row, retryable: row.retryable === null ? null : row.retryable === 1 };
  }

  close(): void {
    this.db.close();
  }

  /** Guarded state change: only applies if the current status is one of `from`. */
  private transition(executionId: number, from: ExecutionStatus[], to: ExecutionStatus, patch: Patch = {}): boolean {
    const now = new Date().toISOString();
    const endedAt = TERMINAL.includes(to) ? now : null;
    const placeholders = from.map(() => '?').join(', ');

    const result = this.db
      .prepare(
        `UPDATE job_execution SET
           status = ?,
           operation_id = COALESCE(?, operation_id),
           output_path = COALESCE(?, output_path),
           error_reason = COALESCE(?, error_reason),
           retryable = COALESCE(?, retryable),
           version = version + 1,
           updated_at = ?,
           ended_at = COALESCE(?, ended_at)
         WHERE id = ? AND status IN (${placeholders})`,
      )
      .run(
        to,
        patch.operationId ?? null,
        patch.outputPath ?? null,
        patch.errorReason ?? null,
        patch.retryable === undefined ? null : patch.retryable ? 1 : 0,
        now,
        endedAt,
        executionId,
        ...from,
      );

    return result.changes === 1;
  }
}
