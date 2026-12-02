import type { OrganizationDeletionTransition } from '../../../../../domain/value-objects/organization-deletion/organization-deletion-transition.value-object.js';

/** One deletion transition of an organization, from an event or the deleted-organization export. */
export interface RecordOrganizationDeletionTransitionInput {
  // #region Properties
  /** Organization the transition belongs to. */
  readonly organizationId: string;

  /** Kind and `deletionSequence` of the transition. */
  readonly transition: OrganizationDeletionTransition;
  // #endregion
}
