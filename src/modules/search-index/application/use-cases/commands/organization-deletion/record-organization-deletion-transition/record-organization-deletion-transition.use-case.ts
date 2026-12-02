import { applyOrganizationDeletionTransition } from '../../../../../domain/policies/organization-deletion/organization-deletion-order.policy.js';
import type { SearchOrganizationDeletionUnitOfWork } from '../../../../ports/outbound/persistence/organization-deletion/search-organization-deletion-unit-of-work.port.js';

import type { RecordOrganizationDeletionTransitionInput } from './record-organization-deletion-transition.input.js';
import type { RecordOrganizationDeletionTransitionOutput } from './record-organization-deletion-transition.output.js';

/**
 * Applies a scheduling, a cancellation or a final deletion to the organization's deletion state.
 *
 * Search has no activity to stop during the grace period: the membership proof already refuses
 * the organization, so a scheduling or a cancellation only records its `deletionSequence`. A final
 * deletion writes the tombstone and, in the same transaction, drops the queued refreshes and
 * export checkpoints of the organization that no worker holds; the erasure worker removes its
 * index documents afterwards. Idempotent: a redelivered transition changes nothing.
 */
export class RecordOrganizationDeletionTransition {
  // #region Constructor
  /** Receives the deletion state store serialized with the rebuild control lock. */
  public constructor(private readonly unitOfWork: SearchOrganizationDeletionUnitOfWork) {}
  // #endregion

  // #region Methods
  /** Commits the next state before the broker may acknowledge the event. */
  public async execute(
    input: RecordOrganizationDeletionTransitionInput,
  ): Promise<RecordOrganizationDeletionTransitionOutput> {
    return this.unitOfWork.run(async (transaction) => {
      const next = applyOrganizationDeletionTransition(
        await transaction.readState(input.organizationId),
        input.transition,
      );
      if (next === null) return 'ignored';
      await transaction.saveState(input.organizationId, next);
      if (next.deleted) await transaction.purgeOrganization(input.organizationId);
      return 'applied';
    });
  }
  // #endregion
}
