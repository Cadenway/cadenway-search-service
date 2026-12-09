import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { SystemTransactionRunner } from '@cadenway/nest-common/database';
import type { DatabaseSchema } from '@cadenway/nest-common/database';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { SearchAuthorityReadError } from '../src/modules/search-index/domain/errors/authority/search-authority-read.error.js';
import type { SearchDeletedOrganizationReader } from '../src/modules/search-index/application/ports/outbound/http/organization-deletion/search-deleted-organization-reader.port.js';
import { EraseDeletedOrganization } from '../src/modules/search-index/application/use-cases/commands/organization-deletion/erase-deleted-organization/erase-deleted-organization.use-case.js';
import { RecordOrganizationDeletionTransition } from '../src/modules/search-index/application/use-cases/commands/organization-deletion/record-organization-deletion-transition/record-organization-deletion-transition.use-case.js';
import { RecoverDeletedOrganizations } from '../src/modules/search-index/application/use-cases/commands/organization-deletion/recover-deleted-organizations/recover-deleted-organizations.use-case.js';
import { MeilisearchIndexAdapter } from '../src/modules/search-index/infrastructure/adapters/meilisearch/meilisearch-index.adapter.js';
import { MeilisearchSearchOrganizationEraserAdapter } from '../src/modules/search-index/infrastructure/adapters/meilisearch/meilisearch-search-organization-eraser.adapter.js';
import { DrizzleSearchOrganizationDeletionUnitOfWork } from '../src/modules/search-index/infrastructure/persistence/drizzle/transactions/organization-deletion/drizzle-search-organization-deletion.unit-of-work.js';
import { DrizzleSearchParentReconciliation } from '../src/modules/search-index/infrastructure/persistence/drizzle/transactions/rebuild/drizzle-search-parent-reconciliation.unit-of-work.js';
import { DrizzleSearchRebuildExportUnitOfWork } from '../src/modules/search-index/infrastructure/persistence/drizzle/transactions/rebuild/drizzle-search-rebuild-export.unit-of-work.js';
import { DrizzleSearchRefreshUnitOfWork } from '../src/modules/search-index/infrastructure/persistence/drizzle/transactions/rebuild/drizzle-search-refresh.unit-of-work.js';

// The deletion of an organization against the PostgreSQL and Meilisearch of compose.dev.yaml,
// started as a throwaway Compose project on free ports.

const composeFile = fileURLToPath(new URL('../compose.dev.yaml', import.meta.url));
const project = `cadenway-search-deletion-test-${String(process.pid)}`;
const fixtureKey = 'local-development-master-key';

/** Atelier Nord, the organization of the mockup, deleted by its owner Camille Martin. */
const atelierNordId = '01938f6e-6d1a-7c3e-9a51-2f0c4b8d7e10';

/** Another organization, whose documents must survive the deletion of Atelier Nord. */
const otherOrganizationId = '01938f6e-0000-7000-8000-000000000002';

const activeId = '01938f6e-0000-7000-8000-000000000081';
const buildingId = '01938f6e-0000-7000-8000-000000000082';
const hits = z.object({ hits: z.array(z.object({ sourceId: z.string() })) });

function compose(...args: readonly string[]): string {
  return execFileSync(
    'docker',
    ['compose', '--project-name', project, '--file', composeFile, ...args],
    {
      encoding: 'utf8',
      env: { ...process.env, DEV_POSTGRES_PORT: '0', DEV_MEILI_PORT: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 180_000,
    },
  );
}

function hostPort(service: string, port: string): string {
  const published = compose('port', service, port).trim().split(':').at(-1);
  if (published === undefined || !/^[1-9]\d*$/u.test(published)) {
    throw new Error(`The ${service} fixture has no published port.`);
  }
  return published;
}

describe('organization deletion', () => {
  let pool: pg.Pool;
  let system: SystemTransactionRunner<DatabaseSchema>;
  let engine: MeilisearchIndexAdapter;
  let baseUrl: string;
  let record: RecordOrganizationDeletionTransition;
  let erase: EraseDeletedOrganization;

  async function sql(text: string, values: readonly unknown[] = []): Promise<readonly unknown[]> {
    return system.run(async ({ client }) => (await client.query(text, [...values])).rows);
  }

  async function indexedSources(indexUid: string, organizationId: string): Promise<string[]> {
    const response = await fetch(new URL(`/indexes/${indexUid}/search`, baseUrl), {
      method: 'POST',
      headers: { Authorization: `Bearer ${fixtureKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ q: '', filter: `organizationId = "${organizationId}"` }),
      signal: AbortSignal.timeout(5_000),
    });
    expect(response.status).toBe(200);
    return hits
      .parse(await response.json())
      .hits.map((hit) => hit.sourceId)
      .sort();
  }

  async function seedDocuments(indexUid: string, createdAt: string): Promise<void> {
    for (const organizationId of [atelierNordId, otherOrganizationId]) {
      await engine.upsertDocuments(indexUid, createdAt, organizationId, [
        {
          organizationId,
          kind: 'task',
          sourceId: 'CAD-482',
          version: 3,
          title: 'Redesign the sign-in screen for SSO',
          status: 'progress',
          listId: '019a7001-1a2b-7c3d-8e4f-5a6b7c8d9e01',
          spaceId: '019a7000-1a2b-7c3d-8e4f-5a6b7c8d9e01',
        },
      ]);
    }
  }

  beforeAll(async () => {
    compose('up', '--detach', '--wait', '--wait-timeout', '120', 'postgres', 'meilisearch');
    const postgresPort = hostPort('postgres', '5432');
    baseUrl = `http://127.0.0.1:${hostPort('meilisearch', '7700')}`;

    vi.stubEnv(
      'MIGRATION_DATABASE_URL',
      `postgres://search_migrator:search_migrator@127.0.0.1:${postgresPort}/search`,
    );
    vi.resetModules();
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await import('../src/migrate.js');
    } finally {
      log.mockRestore();
    }

    pool = new pg.Pool({
      connectionString: `postgres://search_app:search_app@127.0.0.1:${postgresPort}/search`,
      max: 4,
    });
    system = new SystemTransactionRunner(pool);
    engine = new MeilisearchIndexAdapter({ baseUrl, apiKey: fixtureKey, timeoutMs: 15_000 });
    const unitOfWork = new DrizzleSearchOrganizationDeletionUnitOfWork(system);
    record = new RecordOrganizationDeletionTransition(unitOfWork);
    erase = new EraseDeletedOrganization(
      unitOfWork,
      new MeilisearchSearchOrganizationEraserAdapter(engine),
    );
  });

  afterEach(async () => {
    await sql('delete from search_index_generations');
    await sql('delete from search_organization_deletions');
    await sql(
      `update search_organization_deletion_recovery set cursor = null, next_scan_at = now() where id = 1`,
    );
  });

  afterAll(async () => {
    try {
      await pool.end();
    } finally {
      vi.unstubAllEnvs();
      compose('down', '--volumes', '--remove-orphans');
    }
  });

  it('applies the deletion events by sequence, and the final deletion over any later one', async () => {
    const transition = (kind: 'scheduled' | 'cancelled' | 'deleted', sequence: number | null) =>
      record.execute({ organizationId: atelierNordId, transition: { kind, sequence } });
    const state = async (): Promise<readonly unknown[]> =>
      sql(
        `select deletion_sequence::int as sequence, deleted_at is not null as deleted
         from search_organization_deletions where organization_id = $1`,
        [atelierNordId],
      );

    // The cancellation of deletion 1 overtakes its scheduling.
    await expect(transition('cancelled', 2)).resolves.toBe('applied');
    await expect(transition('scheduled', 1)).resolves.toBe('ignored');
    expect(await state()).toEqual([{ sequence: 2, deleted: false }]);

    await expect(transition('scheduled', 3)).resolves.toBe('applied');
    await expect(transition('cancelled', 2)).resolves.toBe('ignored');
    // The final deletion wins even when a later transition was applied first.
    await expect(transition('cancelled', 5)).resolves.toBe('applied');
    await expect(transition('deleted', 4)).resolves.toBe('applied');
    expect(await state()).toEqual([{ sequence: 5, deleted: true }]);

    await expect(transition('scheduled', 6)).resolves.toBe('ignored');
    await expect(transition('deleted', 4)).resolves.toBe('ignored');
    await expect(transition('deleted', null)).resolves.toBe('ignored');
    expect(await state()).toEqual([{ sequence: 5, deleted: true }]);
  });

  it('drops later refreshes, roster entries and claims of a deleted organization', async () => {
    await sql(
      `insert into search_index_generations (id, index_uid, status, engine_created_at, broker_at_start)
       values ($1, 'search_drop_active', 'active', '2026-11-20T13:05:00.100Z', '{}'),
              ($2, 'search_drop_building', 'building', '2026-11-20T13:06:00.100Z', '{}')`,
      [activeId, buildingId],
    );
    await sql(
      `insert into search_export_checkpoints (generation_id, source) values ($1, 'organization')`,
      [buildingId],
    );
    await record.execute({
      organizationId: atelierNordId,
      transition: { kind: 'deleted', sequence: 3 },
    });

    const refresh = new DrizzleSearchRefreshUnitOfWork(system);
    await refresh.run((transaction) =>
      transaction.enqueue(
        '019a7a10-2b3c-7d4e-8f5a-6b7c8d9e0f31',
        [
          { organizationId: atelierNordId, kind: 'task', sourceId: 'CAD-482' },
          { organizationId: otherOrganizationId, kind: 'task', sourceId: 'CAD-482' },
        ],
        10,
      ),
    );
    expect(await sql('select distinct organization_id from search_pending_refreshes')).toEqual([
      { organization_id: otherOrganizationId },
    ]);

    const exports = new DrizzleSearchRebuildExportUnitOfWork(system);
    await exports.run((transaction) =>
      transaction.recordRosterPage({
        generationId: buildingId,
        expectedCursor: null,
        nextCursor: null,
        organizationIds: [atelierNordId.toUpperCase(), otherOrganizationId],
      }),
    );
    expect(
      await sql(
        `select distinct organization_id from search_export_checkpoints
         where organization_id is not null`,
      ),
    ).toEqual([{ organization_id: otherOrganizationId }]);

    // A parent cascade claimed before the tombstone can still insert child rows; none is claimed.
    await sql(
      `insert into search_pending_refreshes
         (generation_id, organization_id, resource_kind, source_id, max_broker_sequence)
       values ($1, $2, 'task', 'CAD-483', 11), ($1, $2, 'list', $3, 11)`,
      [activeId, atelierNordId, '019a7001-1a2b-7c3d-8e4f-5a6b7c8d9e01'],
    );
    await sql(`delete from search_pending_refreshes where organization_id = $1`, [
      otherOrganizationId,
    ]);
    const deadline = new Date(Date.now() + 30_000);
    await expect(
      refresh.run((transaction) =>
        transaction.claimNext(activeId, '019a7a10-0000-7000-8000-000000000001', deadline),
      ),
    ).resolves.toBeNull();
    await expect(
      new DrizzleSearchParentReconciliation(system).claimNextParent(
        activeId,
        '019a7a10-0000-7000-8000-000000000002',
        deadline,
      ),
    ).resolves.toBeNull();
  });

  it('erases the documents of every generation after in-flight writes settle, idempotently', async () => {
    const activeUid = `search_${'a'.repeat(32)}`;
    const retiredUid = `search_${'b'.repeat(32)}`;
    const activeCreatedAt = await engine.createGeneration(activeUid);
    const retiredCreatedAt = await engine.createGeneration(retiredUid);
    await seedDocuments(activeUid, activeCreatedAt);
    await seedDocuments(retiredUid, retiredCreatedAt);
    await sql(
      `insert into search_index_generations (id, index_uid, status, engine_created_at, broker_at_start)
       values ($1, $2, 'active', $3, '{}'), ($4, $5, 'retired', $6, '{}'),
              (uuidv7(), 'search_purged', 'retired', '2026-11-18T13:05:00.100Z', '{}')`,
      [activeId, activeUid, activeCreatedAt, buildingId, retiredUid, retiredCreatedAt],
    );
    await sql(
      `update search_index_generations set purged_at = now() where index_uid = 'search_purged'`,
    );
    // A refresh of Atelier Nord claimed before the deletion may still write to the index.
    await sql(
      `insert into search_pending_refreshes
         (generation_id, organization_id, resource_kind, source_id, max_broker_sequence,
          claim_token, claim_deadline)
       values ($1, $2, 'task', 'CAD-482', 5, uuidv7(), now() + interval '30 seconds'),
              ($1, $2, 'task', 'CAD-483', 6, null, null),
              ($3, $2, 'task', 'CAD-484', 6, uuidv7(), now() + interval '30 seconds')`,
      [activeId, atelierNordId, buildingId],
    );
    await record.execute({
      organizationId: atelierNordId,
      transition: { kind: 'deleted', sequence: 3 },
    });
    expect(
      await sql('select source_id from search_pending_refreshes where organization_id = $1', [
        atelierNordId,
      ]),
    ).toEqual([{ source_id: 'CAD-482' }, { source_id: 'CAD-484' }]);

    const attempt = (): ReturnType<EraseDeletedOrganization['execute']> =>
      erase.execute({ token: randomUUID(), retryAt: new Date(Date.now() - 1_000) });
    await expect(attempt()).resolves.toBe('waiting');
    expect(await indexedSources(activeUid, atelierNordId)).toEqual(['CAD-482']);

    // The holder of the live claim settles its write; the claim in the retired generation still
    // holds the erasure until its deadline has passed by a minute.
    await sql(
      'delete from search_pending_refreshes where organization_id = $1 and generation_id = $2',
      [atelierNordId, activeId],
    );
    await expect(attempt()).resolves.toBe('waiting');
    await sql(
      `update search_pending_refreshes set claim_deadline = now() - interval '2 minutes'
       where organization_id = $1`,
      [atelierNordId],
    );
    await expect(attempt()).resolves.toBe('erased');
    expect(
      await sql('select source_id from search_pending_refreshes where organization_id = $1', [
        atelierNordId,
      ]),
    ).toEqual([]);
    expect(await indexedSources(activeUid, atelierNordId)).toEqual([]);
    expect(await indexedSources(retiredUid, atelierNordId)).toEqual([]);
    expect(await indexedSources(activeUid, otherOrganizationId)).toEqual(['CAD-482']);
    expect(await indexedSources(retiredUid, otherOrganizationId)).toEqual(['CAD-482']);
    expect(
      await sql(
        `select erased_at is not null as erased, next_attempt_at, attempts, erasure_token
         from search_organization_deletions where organization_id = $1`,
        [atelierNordId],
      ),
    ).toEqual([{ erased: true, next_attempt_at: null, attempts: 0, erasure_token: null }]);
    await expect(attempt()).resolves.toBe('idle');

    // A resumed attempt after a crash repeats the deletion harmlessly.
    await sql(
      `update search_organization_deletions set erased_at = null where organization_id = $1`,
      [atelierNordId],
    );
    await engine.removeGeneration(retiredUid, retiredCreatedAt);
    await expect(attempt()).resolves.toBe('erased');
    expect(await indexedSources(activeUid, otherOrganizationId)).toEqual(['CAD-482']);
    await engine.removeGeneration(activeUid, activeCreatedAt);
  });

  it('recovers missed deletions from the export with a persisted cursor', async () => {
    const studioPivotId = '019a5f40-2b6d-7e1a-8c3f-5d7e9a1b3c50';
    const pages = new Map<
      string | undefined,
      Awaited<ReturnType<SearchDeletedOrganizationReader['listDeletedOrganizations']>>
    >([
      [undefined, { items: [studioPivotId], nextCursor: 'after-studio-pivot' }],
      ['after-studio-pivot', { items: [atelierNordId], nextCursor: null }],
    ]);
    const listDeletedOrganizations = vi.fn<
      SearchDeletedOrganizationReader['listDeletedOrganizations']
    >((query) => {
      const page = pages.get(query.cursor);
      return page
        ? Promise.resolve(page)
        : Promise.reject(new SearchAuthorityReadError('invalid-request'));
    });
    const recover = new RecoverDeletedOrganizations(
      new DrizzleSearchOrganizationDeletionUnitOfWork(system),
      { listDeletedOrganizations },
      record,
    );
    // Atelier Nord's scheduling was seen; its final deletion was missed.
    await record.execute({
      organizationId: atelierNordId,
      transition: { kind: 'scheduled', sequence: 1 },
    });
    const scan = (): ReturnType<RecoverDeletedOrganizations['execute']> =>
      recover.execute({
        leaseUntil: new Date(Date.now() + 120_000),
        rescanAt: new Date(Date.now() + 600_000),
        nextFullScanAt: new Date(Date.now() + 86_400_000),
      });

    await expect(scan()).resolves.toBe('continued');
    await expect(scan()).resolves.toBe('caught-up');
    await expect(scan()).resolves.toBe('idle');
    expect(listDeletedOrganizations.mock.calls.map(([query]) => query)).toEqual([
      { limit: 100 },
      { cursor: 'after-studio-pivot', limit: 100 },
    ]);
    expect(
      await sql(
        `select organization_id, deletion_sequence::int as sequence, deleted_at is not null as deleted
         from search_organization_deletions order by organization_id`,
      ),
    ).toEqual([
      { organization_id: atelierNordId, sequence: 1, deleted: true },
      { organization_id: studioPivotId, sequence: 0, deleted: true },
    ]);
    expect(
      await sql(
        `select cursor, next_scan_at > now() + interval '5 minutes' as scheduled
         from search_organization_deletion_recovery`,
      ),
    ).toEqual([{ cursor: 'after-studio-pivot', scheduled: true }]);

    // The next periodic scan rereads only the last page.
    await sql('update search_organization_deletion_recovery set next_scan_at = now()');
    await expect(scan()).resolves.toBe('caught-up');
    expect(listDeletedOrganizations).toHaveBeenLastCalledWith(
      { cursor: 'after-studio-pivot', limit: 100 },
      undefined,
    );

    // The daily full rescan starts again from the first page.
    await sql(
      'update search_organization_deletion_recovery set next_scan_at = now(), next_full_scan_at = now()',
    );
    await expect(scan()).resolves.toBe('continued');
    expect(listDeletedOrganizations).toHaveBeenLastCalledWith({ limit: 100 }, undefined);
    expect(
      await sql(
        `select next_full_scan_at > now() + interval '23 hours' as scheduled
         from search_organization_deletion_recovery`,
      ),
    ).toEqual([{ scheduled: true }]);

    // A saved cursor the export rejects restarts the scan from the first page.
    await sql(
      `update search_organization_deletion_recovery set cursor = 'expired-cursor', next_scan_at = now()`,
    );
    await expect(scan()).resolves.toBe('restarted');
    expect(await sql('select cursor from search_organization_deletion_recovery')).toEqual([
      { cursor: null },
    ]);
  });

  it('leases each erasure to one attempt, with a backoff that never blocks the others', async () => {
    const studioPivotId = '019a5f40-2b6d-7e1a-8c3f-5d7e9a1b3c50';
    for (const organizationId of [atelierNordId, studioPivotId]) {
      await record.execute({ organizationId, transition: { kind: 'deleted', sequence: 2 } });
    }
    const unitOfWork = new DrizzleSearchOrganizationDeletionUnitOfWork(system);
    const crashed = randomUUID();
    const first = await unitOfWork.run((transaction) => transaction.claimNextErasure(crashed));
    expect(
      await sql(
        `select attempts, next_attempt_at > now() + interval '1 minute' as leased
         from search_organization_deletions where organization_id = $1`,
        [first],
      ),
    ).toEqual([{ attempts: 1, leased: true }]);
    // The crashed attempt keeps its lease; the next attempt takes the other organization.
    const second = await unitOfWork.run((transaction) =>
      transaction.claimNextErasure(randomUUID()),
    );
    expect([first, second].sort()).toEqual([atelierNordId, studioPivotId].sort());
    await expect(
      unitOfWork.run((transaction) => transaction.claimNextErasure(randomUUID())),
    ).resolves.toBeNull();
    if (first === null) throw new Error('Expected a leased erasure.');
    // Only the holder of the lease may record the erasure.
    await expect(
      unitOfWork.run((transaction) => transaction.completeErasure(first, randomUUID())),
    ).resolves.toBe(false);
    await expect(
      unitOfWork.run((transaction) => transaction.completeErasure(first, crashed)),
    ).resolves.toBe(true);
  });
});
