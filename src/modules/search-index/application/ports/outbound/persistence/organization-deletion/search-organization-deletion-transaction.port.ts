import type { OrganizationDeletionState } from '../../../../../domain/value-objects/organization-deletion/organization-deletion-state.value-object.js';
import type { SearchDeletionRecoveryPosition } from '../../../../models/organization-deletion/search-deletion-recovery-position.model.js';
import type { SearchErasureGeneration } from '../../../../models/organization-deletion/search-erasure-generation.model.js';
import type { SearchOrganizationPurge } from '../../../../models/organization-deletion/search-organization-purge.model.js';

/**
 * Deletion state and erasure work, run while the rebuild control row is locked. Every writer that
 * could re-create rows of an organization (refresh recording, roster recording, refresh, parent
 * and export claims) checks the tombstone under the same lock, which the tombstone write holds
 * exclusively.
 */
export interface SearchOrganizationDeletionTransaction {
  // #region Methods
  /** Reads the applied deletion state of an organization, or null before any deletion event. */
  readState(organizationId: string): Promise<OrganizationDeletionState | null>;

  /** Stores the next deletion state. A tombstone, once written, is never removed. */
  saveState(organizationId: string, state: OrganizationDeletionState): Promise<void>;

  /**
   * Deletes the organization's queued refreshes and export checkpoints that no worker holds, and
   * reports how many rows went and whether an in-flight physical write still holds one.
   */
  purgeOrganization(organizationId: string): Promise<SearchOrganizationPurge>;

  /**
   * Leases the next due unerased tombstone to `token` and counts the attempt; the lease grows
   * with the attempts, so a failing organization never blocks the others. Returns null when none
   * is due.
   */
  claimNextErasure(token: string): Promise<string | null>;

  /** Lists the physical generations that are not yet purged. */
  listErasureGenerations(): Promise<readonly SearchErasureGeneration[]>;

  /** Moves the next attempt of an erasure that `token` still holds. */
  deferErasure(organizationId: string, token: string, retryAt: Date): Promise<void>;

  /** Records the erasure as complete only for the holder of the lease; false otherwise. */
  completeErasure(organizationId: string, token: string): Promise<boolean>;

  /**
   * Leases the recovery scan until `leaseUntil` when it is due, or returns null. When the daily
   * full rescan is due, the position restarts from the first page and the next full rescan is set
   * to `nextFullScanAt`.
   */
  claimRecoveryScan(
    leaseUntil: Date,
    nextFullScanAt: Date,
  ): Promise<SearchDeletionRecoveryPosition | null>;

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
