import type { SearchOrganizationDeletionTransaction } from './search-organization-deletion-transaction.port.js';

/** Runs deletion work serialized with refresh recording, export claims and promotion. */
export interface SearchOrganizationDeletionUnitOfWork {
  // #region Methods
  /** Executes database-only deletion work. Resolves after commit. */
  run<T>(work: (transaction: SearchOrganizationDeletionTransaction) => Promise<T>): Promise<T>;
  // #endregion
}
