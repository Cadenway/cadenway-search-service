/** Timing and cancellation of one erasure attempt. */
export interface EraseDeletedOrganizationInput {
  // #region Properties
  /** End of the lease of the claimed organization; a failed attempt retries after it. */
  readonly leaseUntil: Date;

  /** Next attempt while a worker still holds a physical write of the organization. */
  readonly retryAt: Date;

  /** Cancels the engine calls on shutdown or timeout. */
  readonly signal?: AbortSignal;
  // #endregion
}
