/** Reads the tombstones of the organizations deleted for good from organization-service. */
export interface SearchDeletedOrganizationReader {
  // #region Methods
  /** Lists one page of deleted organization identifiers in deletion order. */
  listDeletedOrganizations(
    query: { readonly cursor?: string; readonly limit: number },
    signal?: AbortSignal,
  ): Promise<{ readonly items: readonly string[]; readonly nextCursor: string | null }>;
  // #endregion
}
