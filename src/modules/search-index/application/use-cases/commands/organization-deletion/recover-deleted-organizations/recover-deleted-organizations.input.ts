/** Timing and cancellation of one page of the deletion recovery scan. */
export interface RecoverDeletedOrganizationsInput {
  // #region Properties
  /** End of the lease of the scan; a failed read retries after it. */
  readonly leaseUntil: Date;

  /** Next scan once the last page is read. */
  readonly rescanAt: Date;

  /** Next full rescan from the first page, set when this scan starts one. */
  readonly nextFullScanAt: Date;

  /** Cancels the organization-service call on shutdown or timeout. */
  readonly signal?: AbortSignal;
  // #endregion
}
