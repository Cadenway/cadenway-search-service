import { describe, expect, it, vi } from 'vitest';

import type { MeilisearchIndexAdapter } from './meilisearch-index.adapter.js';
import { MeilisearchIndexError } from './meilisearch-index.error.js';
import { MeilisearchSearchOrganizationEraserAdapter } from './meilisearch-search-organization-eraser.adapter.js';

const atelierNordId = '01938f6e-6d1a-7c3e-9a51-2f0c4b8d7e10';
const generation = {
  id: '01938f6e-0000-7000-8000-000000000071',
  indexUid: 'search_active',
  engineCreatedAt: '2026-11-20T13:05:00.100Z',
  live: true,
};

function eraser(failure?: MeilisearchIndexError) {
  const deleteOrganizationDocuments = vi.fn<MeilisearchIndexAdapter['deleteOrganizationDocuments']>(
    () => (failure ? Promise.reject(failure) : Promise.resolve()),
  );
  return {
    adapter: new MeilisearchSearchOrganizationEraserAdapter({ deleteOrganizationDocuments }),
    deleteOrganizationDocuments,
  };
}

describe('MeilisearchSearchOrganizationEraserAdapter', () => {
  it('deletes the tenant documents against the recorded generation identity', async () => {
    const { adapter, deleteOrganizationDocuments } = eraser();
    await adapter.erase(generation, atelierNordId);
    expect(deleteOrganizationDocuments).toHaveBeenCalledExactlyOnceWith(
      'search_active',
      '2026-11-20T13:05:00.100Z',
      atelierNordId,
      undefined,
    );
  });

  it('treats a missing index as erased', async () => {
    await expect(
      eraser(new MeilisearchIndexError('index-not-found')).adapter.erase(generation, atelierNordId),
    ).resolves.toBeUndefined();
  });

  it('refuses a replaced live index but leaves a replaced retired one to the operator', async () => {
    const replaced = new MeilisearchIndexError('index-replaced');
    await expect(eraser(replaced).adapter.erase(generation, atelierNordId)).rejects.toBe(replaced);
    await expect(
      eraser(replaced).adapter.erase({ ...generation, live: false }, atelierNordId),
    ).resolves.toBeUndefined();
  });

  it('propagates an engine failure for a retry', async () => {
    const unavailable = new MeilisearchIndexError('unavailable');
    await expect(eraser(unavailable).adapter.erase(generation, atelierNordId)).rejects.toBe(
      unavailable,
    );
  });
});
