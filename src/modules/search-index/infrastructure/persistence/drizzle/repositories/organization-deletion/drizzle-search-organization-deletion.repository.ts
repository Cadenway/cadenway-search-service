import type { DatabaseSchema, TransactionDatabase } from '@cadenway/nest-common/database';
import { and, asc, eq, inArray, isNotNull, isNull, lte, notInArray, or, sql } from 'drizzle-orm';

import type { SearchDeletionRecoveryPosition } from '../../../../../application/models/organization-deletion/search-deletion-recovery-position.model.js';
import type { SearchErasureGeneration } from '../../../../../application/models/organization-deletion/search-erasure-generation.model.js';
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

  /** Deletes unheld queue rows, and every row of a generation that no longer progresses. */
  public async purgeOrganization(organizationId: string): Promise<boolean> {
    const liveGenerations = this.db
      .select({ id: searchIndexGenerations.id })
      .from(searchIndexGenerations)
      .where(inArray(searchIndexGenerations.status, ['active', 'building']));
    const buildingGenerations = this.db
      .select({ id: searchIndexGenerations.id })
      .from(searchIndexGenerations)
      .where(eq(searchIndexGenerations.status, 'building'));
    await this.db
      .delete(searchPendingRefreshes)
      .where(
        and(
          eq(searchPendingRefreshes.organizationId, organizationId),
          or(
            isNull(searchPendingRefreshes.claimToken),
            notInArray(searchPendingRefreshes.generationId, liveGenerations),
          ),
        ),
      );
    await this.db
      .delete(searchExportCheckpoints)
      .where(
        and(
          eq(searchExportCheckpoints.organizationId, organizationId),
          or(
            isNull(searchExportCheckpoints.writeToken),
            notInArray(searchExportCheckpoints.generationId, buildingGenerations),
          ),
        ),
      );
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
    return heldRefreshes.length === 0 && heldExports.length === 0;
  }

  /** Takes the oldest due tombstone whose erasure is not complete. */
  public async claimNextErasure(leaseUntil: Date): Promise<string | null> {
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
    await this.deferErasure(organizationId, leaseUntil);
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

  /** Moves the next attempt of an unerased tombstone. */
  public async deferErasure(organizationId: string, retryAt: Date): Promise<void> {
    await this.db
      .update(searchOrganizationDeletions)
      .set({ nextAttemptAt: retryAt, updatedAt: sql`statement_timestamp()` })
      .where(
        and(
          eq(searchOrganizationDeletions.organizationId, organizationId),
          isNull(searchOrganizationDeletions.erasedAt),
        ),
      );
  }

  /** Marks the tombstone erased; it stays to drop any later event of the organization. */
  public async completeErasure(organizationId: string): Promise<void> {
    await this.db
      .update(searchOrganizationDeletions)
      .set({
        erasedAt: sql`statement_timestamp()`,
        nextAttemptAt: null,
        updatedAt: sql`statement_timestamp()`,
      })
      .where(
        and(
          eq(searchOrganizationDeletions.organizationId, organizationId),
          isNotNull(searchOrganizationDeletions.deletedAt),
          isNull(searchOrganizationDeletions.erasedAt),
        ),
      );
  }

  /** Leases the singleton scan position when its next scan is due. */
  public async claimRecoveryScan(leaseUntil: Date): Promise<SearchDeletionRecoveryPosition | null> {
    const rows = await this.db
      .update(searchOrganizationDeletionRecovery)
      .set({ nextScanAt: leaseUntil, updatedAt: sql`statement_timestamp()` })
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
