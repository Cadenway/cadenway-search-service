import type { SearchOrganizationEraserPort } from '../../../application/ports/outbound/search/organization-deletion/search-organization-eraser.port.js';

import type { MeilisearchIndexAdapter } from './meilisearch-index.adapter.js';
import { MeilisearchIndexError } from './meilisearch-index.error.js';

type EraseArgs = Parameters<SearchOrganizationEraserPort['erase']>;

/** Deletes a tenant's documents from a verified physical generation. */
export class MeilisearchSearchOrganizationEraserAdapter implements SearchOrganizationEraserPort {
  // #region Constructor
  /** Reuses the adapter that tracks physical Meilisearch tasks. */
  public constructor(
    private readonly engine: Pick<MeilisearchIndexAdapter, 'deleteOrganizationDocuments'>,
  ) {}
  // #endregion

  // #region Methods
  /**
   * Waits for the deletion task. A missing index holds nothing. A replaced index of a retired or
   * abandoned generation is never written again and is left to the operator, as its purge does.
   */
  public async erase(...[generation, organizationId, signal]: EraseArgs): Promise<void> {
    try {
      await this.engine.deleteOrganizationDocuments(
        generation.indexUid,
        generation.engineCreatedAt,
        organizationId,
        signal,
      );
    } catch (error: unknown) {
      if (!(error instanceof MeilisearchIndexError)) throw error;
      if (error.code === 'index-not-found') return;
      if (error.code === 'index-replaced' && !generation.live) return;
      throw error;
    }
  }
  // #endregion
}
