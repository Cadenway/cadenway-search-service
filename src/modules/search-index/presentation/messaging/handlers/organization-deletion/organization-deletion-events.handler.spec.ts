import { validateEvent } from '@cadenway/nest-messaging';
import type {
  EventContext,
  EventNameOf,
  EventSchemas,
  EventSubscription,
} from '@cadenway/nest-messaging';
import { describe, expect, it, vi } from 'vitest';

import type { RecordOrganizationDeletionTransition } from '../../../../application/use-cases/commands/organization-deletion/record-organization-deletion-transition/record-organization-deletion-transition.use-case.js';

import {
  organizationDeletionHandlerNames,
  subscribeOrganizationDeletionEvents,
} from './organization-deletion-events.handler.js';

const atelierNordId = '01938f6e-6d1a-7c3e-9a51-2f0c4b8d7e10';
const camilleMartinId = '01938f6e-8a42-7d5b-b2c9-5e1f3a6d9c24';
const deletionId = '019a7a10-2b3c-7d4e-8f5a-6b7c8d9e0f11';
const scheduled = {
  id: '019a7a10-2b3c-7d4e-8f5a-6b7c8d9e0f21',
  occurredAt: '2026-11-20T09:00:00Z',
  organizationId: atelierNordId,
  actor: { type: 'user', id: camilleMartinId },
  version: 5,
  deletionId,
  deletionSequence: 1,
  deleteAt: '2026-12-20T09:00:00Z',
  organization: { name: 'Atelier Nord' },
};
const cancelled = {
  id: '019a7a10-2b3c-7d4e-8f5a-6b7c8d9e0f22',
  occurredAt: '2026-11-21T09:00:00Z',
  organizationId: atelierNordId,
  actor: { type: 'user', id: camilleMartinId },
  version: 6,
  deletionId,
  deletionSequence: 2,
};
const deleted = {
  id: '019a7a10-2b3c-7d4e-8f5a-6b7c8d9e0f23',
  occurredAt: '2026-12-20T09:00:00Z',
  organizationId: atelierNordId,
  actor: { type: 'system', id: 'organization-service' },
  version: 7,
  deletionId,
  deletionSequence: 3,
  ownerUserId: camilleMartinId,
  organization: { name: 'Atelier Nord' },
};

async function bindings(): Promise<{
  execute: ReturnType<typeof vi.fn<RecordOrganizationDeletionTransition['execute']>>;
  registered: Map<string, { event: string; deliverPolicy: 'all' | 'new' | undefined }>;
  deliver: (handler: string, input: unknown, signal?: AbortSignal) => Promise<void>;
}> {
  const execute = vi
    .fn<RecordOrganizationDeletionTransition['execute']>()
    .mockResolvedValue('applied');
  const registered = new Map<string, { event: string; deliverPolicy: 'all' | 'new' | undefined }>();
  const callbacks = new Map<string, (input: unknown, context: EventContext) => Promise<void>>();
  await subscribeOrganizationDeletionEvents(
    {
      subscribe<TSchemas extends EventSchemas, TName extends EventNameOf<TSchemas>>(
        input: EventSubscription<TSchemas, TName>,
      ): Promise<void> {
        registered.set(input.handler, { event: input.event, deliverPolicy: input.deliverPolicy });
        callbacks.set(input.handler, (payload, context) =>
          input.handle(validateEvent(input.schemas, input.event, payload), context),
        );
        return Promise.resolve();
      },
    },
    { execute },
  );
  return {
    execute,
    registered,
    deliver: async (handler, input, signal = new AbortController().signal) => {
      const callback = callbacks.get(handler);
      if (callback === undefined) throw new Error('The test handler was not registered.');
      await callback(input, {
        deliveryCount: 1,
        streamSequence: 12,
        redelivered: false,
        claimVersion: () => Promise.reject(new Error('Deletion orders by deletionSequence.')),
        signal,
      });
    },
  };
}

describe('organization deletion event bindings', () => {
  it('registers the three deletion events from the start of the stream', async () => {
    const fixture = await bindings();
    expect(Object.fromEntries(fixture.registered)).toEqual({
      [organizationDeletionHandlerNames.scheduled]: {
        event: 'organization.deletion-scheduled.v1',
        deliverPolicy: 'all',
      },
      [organizationDeletionHandlerNames.cancelled]: {
        event: 'organization.deletion-cancelled.v1',
        deliverPolicy: 'all',
      },
      [organizationDeletionHandlerNames.deleted]: {
        event: 'organization.deleted.v1',
        deliverPolicy: 'all',
      },
    });
  });

  it.each([
    [organizationDeletionHandlerNames.scheduled, scheduled, 'scheduled', 1],
    [organizationDeletionHandlerNames.cancelled, cancelled, 'cancelled', 2],
    [organizationDeletionHandlerNames.deleted, deleted, 'deleted', 3],
  ] as const)('records %s by its deletion sequence', async (handler, payload, kind, sequence) => {
    const fixture = await bindings();
    await fixture.deliver(handler, payload);
    expect(fixture.execute).toHaveBeenCalledExactlyOnceWith({
      organizationId: atelierNordId,
      transition: { kind, sequence },
    });
  });

  it('rejects malformed and cancelled deliveries before recording anything', async () => {
    const fixture = await bindings();
    await expect(
      fixture.deliver(organizationDeletionHandlerNames.deleted, {
        ...deleted,
        deletionSequence: 0,
      }),
    ).rejects.toThrow();
    await expect(
      fixture.deliver(organizationDeletionHandlerNames.deleted, deleted, AbortSignal.abort()),
    ).rejects.toThrow();
    expect(fixture.execute).not.toHaveBeenCalled();
  });

  it('propagates a failed commit so the broker redelivers the event', async () => {
    const fixture = await bindings();
    const failure = new Error('database unavailable');
    fixture.execute.mockRejectedValueOnce(failure);
    await expect(
      fixture.deliver(organizationDeletionHandlerNames.cancelled, cancelled),
    ).rejects.toBe(failure);
  });
});
