import { describe, expect, it } from 'vitest';

import { OrganizationDeletionTransitionError } from '../../errors/organization-deletion/organization-deletion-transition.error.js';

import { applyOrganizationDeletionTransition } from './organization-deletion-order.policy.js';

describe('applyOrganizationDeletionTransition', () => {
  it('applies the first scheduling of Atelier Nord', () => {
    expect(applyOrganizationDeletionTransition(null, { kind: 'scheduled', sequence: 1 })).toEqual({
      sequence: 1,
      deleted: false,
    });
  });

  it('ignores a scheduling that arrives after its own cancellation', () => {
    const cancelled = applyOrganizationDeletionTransition(null, {
      kind: 'cancelled',
      sequence: 2,
    });
    expect(cancelled).toEqual({ sequence: 2, deleted: false });
    expect(
      applyOrganizationDeletionTransition(cancelled, { kind: 'scheduled', sequence: 1 }),
    ).toBeNull();
  });

  it('ignores the cancellation of an older deletion after a newer scheduling', () => {
    const state = { sequence: 3, deleted: false };
    expect(
      applyOrganizationDeletionTransition(state, { kind: 'cancelled', sequence: 2 }),
    ).toBeNull();
    expect(
      applyOrganizationDeletionTransition(state, { kind: 'scheduled', sequence: 3 }),
    ).toBeNull();
  });

  it('applies the final deletion whatever sequence was applied', () => {
    expect(
      applyOrganizationDeletionTransition(
        { sequence: 7, deleted: false },
        { kind: 'deleted', sequence: 3 },
      ),
    ).toEqual({ sequence: 7, deleted: true });
    expect(applyOrganizationDeletionTransition(null, { kind: 'deleted', sequence: null })).toEqual({
      sequence: 0,
      deleted: true,
    });
  });

  it('drops every transition after the final deletion, a repeated one included', () => {
    const deleted = { sequence: 3, deleted: true };
    expect(
      applyOrganizationDeletionTransition(deleted, { kind: 'scheduled', sequence: 9 }),
    ).toBeNull();
    expect(
      applyOrganizationDeletionTransition(deleted, { kind: 'cancelled', sequence: 9 }),
    ).toBeNull();
    expect(
      applyOrganizationDeletionTransition(deleted, { kind: 'deleted', sequence: 9 }),
    ).toBeNull();
  });

  it('refuses a missing or invalid sequence', () => {
    expect(() =>
      applyOrganizationDeletionTransition(null, { kind: 'scheduled', sequence: null }),
    ).toThrow(OrganizationDeletionTransitionError);
    expect(() =>
      applyOrganizationDeletionTransition(null, { kind: 'cancelled', sequence: 0 }),
    ).toThrow(OrganizationDeletionTransitionError);
    expect(() =>
      applyOrganizationDeletionTransition(null, { kind: 'deleted', sequence: 1.5 }),
    ).toThrow(OrganizationDeletionTransitionError);
  });
});
