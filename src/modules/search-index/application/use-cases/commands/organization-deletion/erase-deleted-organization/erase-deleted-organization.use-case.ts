import type { SearchErasureGeneration } from '../../../../models/organization-deletion/search-erasure-generation.model.js';
import type { SearchOrganizationDeletionUnitOfWork } from '../../../../ports/outbound/persistence/organization-deletion/search-organization-deletion-unit-of-work.port.js';
import type { SearchOrganizationEraserPort } from '../../../../ports/outbound/search/organization-deletion/search-organization-eraser.port.js';

import type { EraseDeletedOrganizationInput } from './erase-deleted-organization.input.js';
import type { EraseDeletedOrganizationOutput } from './erase-deleted-organization.output.js';

/**
 * Erases one deleted organization from every physical index generation.
 *
 * Once the tombstone commits, no refresh, parent cascade or export page of the organization can
 * be claimed. A physical write claimed before it may still land, so the erasure waits until no
 * such claim remains, then deletes the organization's documents by filter and confirms each
 * engine task. The engine processes the tasks of an index in order, so a write confirmed before
 * the deletion never survives it.
 *
 * Each attempt leases the organization to its token, and the lease grows with the attempts, so
 * erasures never overlap and a failing one never blocks the others. Only the holder of the lease
 * records the erasure as complete, and only after a final purge pass that found nothing; a pass
 * that still removed rows is followed at once by another attempt. Every step is idempotent.
 */
export class EraseDeletedOrganization {
  // #region Constructor
  /** Receives the tombstone store and the physical eraser. */
  public constructor(
    private readonly unitOfWork: SearchOrganizationDeletionUnitOfWork,
    private readonly eraser: SearchOrganizationEraserPort,
  ) {}
  // #endregion

  // #region Methods
  /** Advances at most one organization without holding a transaction across engine calls. */
  public async execute(
    input: EraseDeletedOrganizationInput,
  ): Promise<EraseDeletedOrganizationOutput> {
    const claimed = await this.unitOfWork.run(
      async (
        transaction,
      ): Promise<{
        readonly organizationId: string;
        readonly generations: readonly SearchErasureGeneration[] | null;
      } | null> => {
        const organizationId = await transaction.claimNextErasure(input.token);
        if (organizationId === null) return null;
        if ((await transaction.purgeOrganization(organizationId)).held) {
          await transaction.deferErasure(organizationId, input.token, input.retryAt);
          return { organizationId, generations: null };
        }
        return { organizationId, generations: await transaction.listErasureGenerations() };
      },
    );
    if (claimed === null) return 'idle';
    const { organizationId, generations } = claimed;
    if (generations === null) return 'waiting';

    for (const generation of generations) {
      input.signal?.throwIfAborted();
      await this.eraser.erase(generation, organizationId, input.signal);
    }

    return this.unitOfWork.run(async (transaction) => {
      const purge = await transaction.purgeOrganization(organizationId);
      if (purge.held || purge.removed > 0) {
        await transaction.deferErasure(
          organizationId,
          input.token,
          purge.held ? input.retryAt : new Date(),
        );
        return 'waiting';
      }
      return (await transaction.completeErasure(organizationId, input.token))
        ? 'erased'
        : 'waiting';
    });
  }
  // #endregion
}
