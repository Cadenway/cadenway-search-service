/** Lease and timing of one erasure attempt. */
export interface EraseDeletedOrganizationInput {
  // #region Properties
  /** Unique token of this attempt; only its holder may record the erasure as complete. */
  readonly token: string;

  /** Next attempt while a worker still holds a physical write of the organization. */
  readonly retryAt: Date;

  /** Cancels the engine calls on shutdown or timeout. */
  readonly signal?: AbortSignal;
  // #endregion
}
