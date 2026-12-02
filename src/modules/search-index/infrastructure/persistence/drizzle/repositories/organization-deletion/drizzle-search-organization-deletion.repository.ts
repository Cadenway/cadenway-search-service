import type { DatabaseSchema, TransactionDatabase } from '@cadenway/nest-common/database';
import type { SQL } from 'drizzle-orm';
import { and, asc, eq, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';

import type { SearchDeletionRecoveryPosition } from '../../../../../application/models/organization-deletion/search-deletion-recovery-position.model.js';
import type { SearchErasureGeneration } from '../../../../../application/models/organization-deletion/search-erasure-generation.model.js';
import type { SearchOrganizationPurge } from '../../../../../application/models/organization-deletion/search-organization-purge.model.js';
import type { SearchOrganizationDeletionTransaction } from '../../../../../application/ports/outbound/persistence/organization-deletion/search-organization-deletion-transaction.port.js';
import type { OrganizationDeletionState } from '../../../../../domain/value-objects/organization-deletion/organization-deletion-state.value-object.js';
import {
  searchOrganizationDeletionRecovery,
  searchOrganizationDeletions,
} from '../../schemas/organization-deletion/search-organization-deletion.schema.js';
import {
  searchExportCheckpoints,
  searchIndexGenerations,
  searchPendingRefreshes,
} from '../../schemas/rebuild/search-rebuild.schema.js';

/** A claim settles one minute after its deadline, longer than any operation it bounds. */
const settledBefore = sql`statement_timestamp() - interval '1 minute'`;

/** Deletion state, erasure leases and recovery position under the rebuild control lock. */
export class DrizzleSearchOrganizationDeletionRepository implements SearchOrganizationDeletionTransaction {
  // #region Constructor
  /** Binds the repository to the current system transaction. */
  public constructor(private readonly db: TransactionDatabase<DatabaseSchema>) {}
  // #endregion

  // #region Methods
  /** Reads and locks the organization's deletion row. */
  public async readState(organizationId: string): Promise<OrganizationDeletionState | null> {
    const rows = await this.db
      .select({
        sequence: searchOrganizationDeletions.deletionSequence,
        deletedAt: searchOrganizationDeletions.deletedAt,
      })
      .from(searchOrganizationDeletions)
      .where(eq(searchOrganizationDeletions.organizationId, organizationId))
      .for('update')
      .limit(1);
    const row = rows[0];
    return row === undefined ? null : { sequence: row.sequence, deleted: row.deletedAt !== null };
  }

  /** Upserts the state; the first tombstone time is kept. */
  public async saveState(organizationId: string, state: OrganizationDeletionState): Promise<void> {
    await this.db
      .insert(searchOrganizationDeletions)
      .values({
        organizationId,
        deletionSequence: state.sequence,
        deletedAt: state.deleted ? sql`statement_timestamp()` : null,
      })
      .onConflictDoUpdate({
        target: searchOrganizationDeletions.organizationId,
        set: {
          deletionSequence: sql`excluded.deletion_sequence`,
          deletedAt: sql`coalesce(${searchOrganizationDeletions.deletedAt}, excluded.deleted_at)`,
          updatedAt: sql`statement_timestamp()`,
        },
      });
  }

  /**
   * Deletes the queue rows whose physical write is settled: unclaimed rows, rows whose claim
   * deadline passed more than a minute ago, and rows of a generation whose index is purged. A
   * claim within its deadline stays tracked and fenced in every generation, retired and abandoned
   * included: its writer may still submit an engine task. Past the deadline it no longer can (its
   * operation is cancelled before the deadline), and an engine task it already submitted runs
   * before the erasure's own deletion, which the engine queues after it on the same index.
   */
  public async purgeOrganization(organizationId: string): Promise<SearchOrganizationPurge> {
    const purgedGenerations = this.db
      .select({ id: searchIndexGenerations.id })
      .from(searchIndexGenerations)
      .where(isNotNull(searchIndexGenerations.purgedAt));
    const refreshes = await this.db
      .delete(searchPendingRefreshes)
      .where(
        and(
          eq(searchPendingRefreshes.organizationId, organizationId),
          or(
            isNull(searchPendingRefreshes.claimToken),
            sql`${searchPendingRefreshes.claimDeadline} <= ${settledBefore}`,
            inArray(searchPendingRefreshes.generationId, purgedGenerations),
          ),
        ),
      )
      .returning({ generationId: searchPendingRefreshes.generationId });
    const checkpoints = await this.db
      .delete(searchExportCheckpoints)
      .where(
        and(
          eq(searchExportCheckpoints.organizationId, organizationId),
          or(
            isNull(searchExportCheckpoints.writeToken),
            sql`${searchExportCheckpoints.writeDeadline} <= ${settledBefore}`,
            inArray(searchExportCheckpoints.generationId, purgedGenerations),
          ),
        ),
      )
      .returning({ generationId: searchExportCheckpoints.generationId });
    const heldRefreshes = await this.db
      .select({ generationId: searchPendingRefreshes.generationId })
      .from(searchPendingRefreshes)
      .where(eq(searchPendingRefreshes.organizationId, organizationId))
      .limit(1);
    const heldExports = await this.db
      .select({ generationId: searchExportCheckpoints.generationId })
      .from(searchExportCheckpoints)
      .where(eq(searchExportCheckpoints.organizationId, organizationId))
      .limit(1);
    return {
      removed: refreshes.length + checkpoints.length,
      held: heldRefreshes.length !== 0 || heldExports.length !== 0,
    };
  }

  /**
   * Takes the oldest due tombstone whose erasure is not complete, leases it to `token` and counts
   * the attempt. The lease, which is also the backoff of a failed attempt, doubles from two
   * minutes with each attempt up to one hour.
   */
  public async claimNextErasure(token: string): Promise<string | null> {
    const rows = await this.db
      .select({ organizationId: searchOrganizationDeletions.organizationId })
      .from(searchOrganizationDeletions)
      .where(
        and(
          isNotNull(searchOrganizationDeletions.deletedAt),
          isNull(searchOrganizationDeletions.erasedAt),
          or(
            isNull(searchOrganizationDeletions.nextAttemptAt),
            lte(searchOrganizationDeletions.nextAttemptAt, sql`statement_timestamp()`),
          ),
        ),
      )
      .orderBy(
        asc(
          sql`coalesce(${searchOrganizationDeletions.nextAttemptAt}, ${searchOrganizationDeletions.deletedAt})`,
        ),
        asc(searchOrganizationDeletions.organizationId),
      )
      .limit(1);
    const organizationId = rows[0]?.organizationId;
    if (organizationId === undefined) return null;
    await this.db
      .update(searchOrganizationDeletions)
      .set({
        erasureToken: token,
        attempts: sql`least(${searchOrganizationDeletions.attempts} + 1, 1000000)`,
        nextAttemptAt: sql`statement_timestamp() + least(interval '2 minutes' * power(2, least(${searchOrganizationDeletions.attempts}, 5)), interval '1 hour')`,
        updatedAt: sql`statement_timestamp()`,
      })
      .where(eq(searchOrganizationDeletions.organizationId, organizationId));
    return organizationId;
  }

  /** Reads every physical generation whose index may still exist. */
  public async listErasureGenerations(): Promise<readonly SearchErasureGeneration[]> {
    const rows = await this.db
      .select({
        id: searchIndexGenerations.id,
        indexUid: searchIndexGenerations.indexUid,
        engineCreatedAt: searchIndexGenerations.engineCreatedAt,
        status: searchIndexGenerations.status,
      })
      .from(searchIndexGenerations)
      .where(
        and(
          isNotNull(searchIndexGenerations.engineCreatedAt),
          isNull(searchIndexGenerations.purgedAt),
        ),
      )
      .orderBy(asc(searchIndexGenerations.id));
    return rows.flatMap(({ id, indexUid, engineCreatedAt, status }) =>
      engineCreatedAt === null
        ? []
        : [{ id, indexUid, engineCreatedAt, live: status === 'active' || status === 'building' }],
    );
  }

  /** Moves the next attempt of an unerased tombstone still leased to `token`. */
  public async deferErasure(organizationId: string, token: string, retryAt: Date): Promise<void> {
    await this.db
      .update(searchOrganizationDeletions)
      .set({ nextAttemptAt: retryAt, updatedAt: sql`statement_timestamp()` })
      .where(this.leasedTo(organizationId, token));
  }

  /** Marks the tombstone erased for the lease holder; it stays to drop any later event. */
  public async completeErasure(organizationId: string, token: string): Promise<boolean> {
    const rows = await this.db
      .update(searchOrganizationDeletions)
      .set({
        erasedAt: sql`statement_timestamp()`,
        nextAttemptAt: null,
        attempts: 0,
        erasureToken: null,
        updatedAt: sql`statement_timestamp()`,
      })
      .where(this.leasedTo(organizationId, token))
      .returning({ organizationId: searchOrganizationDeletions.organizationId });
    return rows.length === 1;
  }

  /** Leases the singleton scan position when its next scan is due, from the start once a day. */
  public async claimRecoveryScan(
    leaseUntil: Date,
    nextFullScanAt: Date,
  ): Promise<SearchDeletionRecoveryPosition | null> {
    const fullScanDue = sql`${searchOrganizationDeletionRecovery.nextFullScanAt} <= statement_timestamp()`;
    const rows = await this.db
      .update(searchOrganizationDeletionRecovery)
      .set({
        nextScanAt: leaseUntil,
        cursor: sql`case when ${fullScanDue} then null else ${searchOrganizationDeletionRecovery.cursor} end`,
        nextFullScanAt: sql`case when ${fullScanDue} then ${nextFullScanAt} else ${searchOrganizationDeletionRecovery.nextFullScanAt} end`,
        updatedAt: sql`statement_timestamp()`,
      })
      .where(
        and(
          eq(searchOrganizationDeletionRecovery.id, 1),
          lte(searchOrganizationDeletionRecovery.nextScanAt, sql`statement_timestamp()`),
        ),
      )
      .returning({ cursor: searchOrganizationDeletionRecovery.cursor });
    const row = rows[0];
    return row === undefined ? null : { cursor: row.cursor };
  }

  private leasedTo(organizationId: string, token: string): SQL | undefined {
    return and(
      eq(searchOrganizationDeletions.organizationId, organizationId),
      eq(searchOrganizationDeletions.erasureToken, token),
      isNotNull(searchOrganizationDeletions.deletedAt),
      isNull(searchOrganizationDeletions.erasedAt),
    );
  }

  /** Advances the position only from the cursor that was read. */
  public async saveRecoveryScan(
    expectedCursor: string | null,
    cursor: string | null,
    nextScanAt: Date | null,
  ): Promise<void> {
    await this.db
      .update(searchOrganizationDeletionRecovery)
      .set({
        cursor,
        nextScanAt: nextScanAt ?? sql`statement_timestamp()`,
        updatedAt: sql`statement_timestamp()`,
      })
      .where(
        and(
          eq(searchOrganizationDeletionRecovery.id, 1),
          expectedCursor === null
            ? isNull(searchOrganizationDeletionRecovery.cursor)
            : eq(searchOrganizationDeletionRecovery.cursor, expectedCursor),
        ),
      );
  }
  // #endregion
}
