/** The base error for a refused organization deletion domain operation. */
abstract class DomainError extends Error {}

/** A deletion transition without a valid `deletionSequence`. */
export class OrganizationDeletionTransitionError extends DomainError {
  // #region Properties
  /** Identifies the refused transition in error reporting. */
  public override readonly name = 'OrganizationDeletionTransitionError';
  // #endregion
}
