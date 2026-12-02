import { OrganizationDeletionTransitionError } from '../../errors/organization-deletion/organization-deletion-transition.error.js';
import type { OrganizationDeletionState } from '../../value-objects/organization-deletion/organization-deletion-state.value-object.js';
import type { OrganizationDeletionTransition } from '../../value-objects/organization-deletion/organization-deletion-transition.value-object.js';

const initialState: OrganizationDeletionState = { sequence: 0, deleted: false };

/**
 * Orders the deletion transitions of one organization, per "Ordering of the deletion events" of
 * `asyncapi/organization-service.yaml` in `@cadenway/contracts` 0.56.0.
 *
 * A scheduling or a cancellation applies only when its sequence is greater than the highest
 * applied. A final deletion applies whatever the applied sequence. Once the organization is
 * deleted, every later transition is dropped, a repeated final deletion included.
 *
 * @returns The next state, or null when the transition changes nothing.
 * @throws {OrganizationDeletionTransitionError} When the sequence is missing or not positive.
 */
export function applyOrganizationDeletionTransition(
  current: OrganizationDeletionState | null,
  transition: OrganizationDeletionTransition,
): OrganizationDeletionState | null {
  if (
    transition.sequence !== null &&
    (!Number.isSafeInteger(transition.sequence) || transition.sequence < 1)
  ) {
    throw new OrganizationDeletionTransitionError(
      'A deletion sequence must be a positive integer.',
    );
  }
  if (transition.kind !== 'deleted' && transition.sequence === null) {
    throw new OrganizationDeletionTransitionError(
      'A scheduling or a cancellation carries its deletion sequence.',
    );
  }
  const state = current ?? initialState;
  if (state.deleted) return null;
  const sequence = Math.max(state.sequence, transition.sequence ?? 0);
  if (transition.kind === 'deleted') return { sequence, deleted: true };
  return sequence > state.sequence ? { sequence, deleted: false } : null;
}
