import { describe, expect, it, vi } from 'vitest';

import type { SearchErasureGeneration } from '../../../../models/organization-deletion/search-erasure-generation.model.js';
import type { SearchOrganizationDeletionTransaction } from '../../../../ports/outbound/persistence/organization-deletion/search-organization-deletion-transaction.port.js';
import type { SearchOrganizationEraserPort } from '../../../../ports/outbound/search/organization-deletion/search-organization-eraser.port.js';

import { EraseDeletedOrganization } from './erase-deleted-organization.use-case.js';

const atelierNordId = '01938f6e-6d1a-7c3e-9a51-2f0c4b8d7e10';
const active: SearchErasureGeneration = {
  id: '01938f6e-0000-7000-8000-000000000071',
  indexUid: 'search_active',
  engineCreatedAt: '2026-11-20T13:05:00.100Z',
  live: true,
};
const retired: SearchErasureGeneration = {
  id: '01938f6e-0000-7000-8000-000000000072',
  indexUid: 'search_retired',
  engineCreatedAt: '2026-11-19T13:05:00.100Z',
  live: false,
};
const input = {
  leaseUntil: new Date('2026-12-20T09:02:00Z'),
  retryAt: new Date('2026-12-20T09:00:30Z'),
};

function fixture(settled: readonly boolean[], claimed: string | null = atelierNordId) {
  const settlements = [...settled];
  const transaction = {
    claimNextErasure: vi.fn(() => Promise.resolve(claimed)),
    purgeOrganization: vi.fn(() => Promise.resolve(settlements.shift() ?? true)),
    listErasureGenerations: vi.fn(() => Promise.resolve([active, retired])),
    deferErasure: vi.fn(() => Promise.resolve()),
    completeErasure: vi.fn(() => Promise.resolve()),
  };
  const erase = vi.fn<SearchOrganizationEraserPort['erase']>().mockResolvedValue(undefined);
  const useCase = new EraseDeletedOrganization(
    { run: (work) => work(transaction as unknown as SearchOrganizationDeletionTransaction) },
    { erase },
  );
  return { useCase, transaction, erase };
}

describe('EraseDeletedOrganization', () => {
  it('stays idle without a due tombstone', async () => {
    const { useCase, erase } = fixture([], null);
    await expect(useCase.execute(input)).resolves.toBe('idle');
    expect(erase).not.toHaveBeenCalled();
  });

  it('waits while a worker still holds a physical write of the organization', async () => {
    const { useCase, transaction, erase } = fixture([false]);
    await expect(useCase.execute(input)).resolves.toBe('waiting');
    expect(transaction.claimNextErasure).toHaveBeenCalledWith(input.leaseUntil);
    expect(transaction.deferErasure).toHaveBeenCalledExactlyOnceWith(atelierNordId, input.retryAt);
    expect(erase).not.toHaveBeenCalled();
    expect(transaction.completeErasure).not.toHaveBeenCalled();
  });

  it('erases every unpurged generation before recording the erasure', async () => {
    const { useCase, transaction, erase } = fixture([true, true]);
    await expect(useCase.execute(input)).resolves.toBe('erased');
    expect(
      erase.mock.calls.map(([generation, organizationId]) => [generation, organizationId]),
    ).toEqual([
      [active, atelierNordId],
      [retired, atelierNordId],
    ]);
    expect(transaction.completeErasure).toHaveBeenCalledExactlyOnceWith(atelierNordId);
  });

  it('keeps the lease after an engine failure so the erasure resumes later', async () => {
    const { useCase, transaction, erase } = fixture([true]);
    const failure = new Error('engine unavailable');
    erase.mockRejectedValueOnce(failure);
    await expect(useCase.execute(input)).rejects.toBe(failure);
    expect(transaction.completeErasure).not.toHaveBeenCalled();
    expect(transaction.deferErasure).not.toHaveBeenCalled();
  });
});
