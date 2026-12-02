/** Deletion state Search keeps per organization. */
export interface OrganizationDeletionState {
  // #region Properties
  /** Highest `deletionSequence` applied, 0 before any deletion event. */
  readonly sequence: number;

  /** Whether the organization is deleted for good; the tombstone is never removed. */
  readonly deleted: boolean;
  // #endregion
}
