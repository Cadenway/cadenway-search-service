/** Result of one purge pass of a deleted organization's queue rows. */
export interface SearchOrganizationPurge {
  // #region Properties
  /** Rows the pass deleted. */
  readonly removed: number;

  /** Whether an in-flight physical write still holds a row of the organization. */
  readonly held: boolean;
  // #endregion
}
