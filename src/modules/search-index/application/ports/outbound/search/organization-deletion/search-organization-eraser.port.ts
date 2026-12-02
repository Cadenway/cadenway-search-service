import type { SearchErasureGeneration } from '../../../../models/organization-deletion/search-erasure-generation.model.js';

/** Deletes every document of one organization from one physical index generation. */
export interface SearchOrganizationEraserPort {
  // #region Methods
  /**
   * Resolves once the engine confirms the deletion or the index is gone. A replaced index of a
   * live generation is an error; one of a retired or abandoned generation is left to its purge.
   */
  erase(
    generation: SearchErasureGeneration,
    organizationId: string,
    signal?: AbortSignal,
  ): Promise<void>;
  // #endregion
}
