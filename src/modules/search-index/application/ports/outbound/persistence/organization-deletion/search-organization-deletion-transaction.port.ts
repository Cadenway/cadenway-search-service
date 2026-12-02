import type { OrganizationDeletionState } from '../../../../../domain/value-objects/organization-deletion/organization-deletion-state.value-object.js';
import type { SearchDeletionRecoveryPosition } from '../../../../models/organization-deletion/search-deletion-recovery-position.model.js';
import type { SearchErasureGeneration } from '../../../../models/organization-deletion/search-erasure-generation.model.js';

/** Deletion state and erasure work, run while the rebuild control row is locked. */
export interface SearchOrganizationDeletionTransaction {
  // #region Methods
  /** Reads the applied deletion state of an organization, or null before any deletion event. */
  readState(organizationId: string): Promise<OrganizationDeletionState | null>;

  /** Stores the next deletion state. A tombstone, once written, is never removed. */
  saveState(organizationId: string, state: OrganizationDeletionState): Promise<void>;

  /**
   * Deletes the organization's queued refreshes and export checkpoints that no worker holds.
   * Resolves to true when no in-flight physical write of the organization remains.
   */
  purgeOrganization(organizationId: string): Promise<boolean>;

  /** Leases the next due unerased tombstone until `leaseUntil`, or returns null. */
  claimNextErasure(leaseUntil: Date): Promise<string | null>;

  /** Lists the physical generations that are not yet purged. */
  listErasureGenerations(): Promise<readonly SearchErasureGeneration[]>;

  /** Postpones the erasure of an organization. */
  deferErasure(organizationId: string, retryAt: Date): Promise<void>;

  /** Records that the organization's documents and queue rows are erased. */
  completeErasure(organizationId: string): Promise<void>;

  /** Leases the recovery scan until `leaseUntil` when it is due, or returns null. */
  claimRecoveryScan(leaseUntil: Date): Promise<SearchDeletionRecoveryPosition | null>;

  /**
   * Moves the recovery scan from `expectedCursor` to `cursor`. A null `nextScanAt` continues at
   * once. A position another replica moved meanwhile is kept.
   */
  saveRecoveryScan(
    expectedCursor: string | null,
    cursor: string | null,
    nextScanAt: Date | null,
  ): Promise<void>;
  // #endregion
}
