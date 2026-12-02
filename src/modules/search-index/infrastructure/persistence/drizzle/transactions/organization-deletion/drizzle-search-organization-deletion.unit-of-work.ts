import type { DatabaseSchema, SystemTransactionRunner } from '@cadenway/nest-common/database';
import { eq } from 'drizzle-orm';

import type { SearchOrganizationDeletionTransaction } from '../../../../../application/ports/outbound/persistence/organization-deletion/search-organization-deletion-transaction.port.js';
import type { SearchOrganizationDeletionUnitOfWork } from '../../../../../application/ports/outbound/persistence/organization-deletion/search-organization-deletion-unit-of-work.port.js';
import { SearchRebuildPromotionError } from '../../../../../domain/errors/rebuild/search-rebuild-promotion.error.js';
import { DrizzleSearchOrganizationDeletionRepository } from '../../repositories/organization-deletion/drizzle-search-organization-deletion.repository.js';
import { searchRebuildControl } from '../../schemas/rebuild/search-rebuild.schema.js';

/**
 * Serializes deletion work with refresh recording, refresh and export claims, roster recording
 * and promotion, so that no claim of a deleted organization starts after its tombstone commits.
 */
export class DrizzleSearchOrganizationDeletionUnitOfWork implements SearchOrganizationDeletionUnitOfWork {
  // #region Constructor
  /** Uses the shared system transaction runner. */
  public constructor(private readonly system: SystemTransactionRunner<DatabaseSchema>) {}
  // #endregion

  // #region Methods
  /** Runs deletion work under the singleton rebuild control lock. */
  public async run<T>(
    work: (transaction: SearchOrganizationDeletionTransaction) => Promise<T>,
  ): Promise<T> {
    return this.system.run(async (scope): Promise<T> => {
      const control = await scope.db
        .select({ id: searchRebuildControl.id })
        .from(searchRebuildControl)
        .where(eq(searchRebuildControl.id, 1))
        .for('update');
      if (control.length !== 1)
        throw new SearchRebuildPromotionError('The rebuild control row is missing.');
      return work(new DrizzleSearchOrganizationDeletionRepository(scope.db));
    });
  }
  // #endregion
}
