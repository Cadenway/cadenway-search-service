# Search index

## Purpose

Owns the derived Meilisearch index and the runtime connection that updates it.

## Public entry points

None.

## Owned tables

- `search_rebuild_control` contains the singleton lock for generation selection and promotion.
- `search_index_generations` holds the physical index identity, stream observation and lifecycle.
  PostgreSQL permits one building and one active generation at a time.
- `search_export_checkpoints` contains the global organization roster checkpoint and per-tenant
  Task, list, space, Document and Storage checkpoints.
- `search_pending_refreshes` holds coalesced resource locators and claimed refreshes per generation.
- `search_refresh_receipts` holds the durable event IDs recorded with those refreshes.
- `search_terminal_advisories` records terminal broker deliveries by stream identity, consumer and
  sequence until the operator or a successful recovery resolves them.
- `search_organization_deletions` keeps, per organization, the highest applied `deletionSequence`,
  the permanent tombstone of a final deletion and the lease and completion of its erasure.
- `search_organization_deletion_recovery` is the singleton cursor and next scan time of the
  deleted-organization export.

These tables belong to Search and use forced system-only row-level security. They contain no
source resource contents.

## API

The service readiness check includes Meilisearch when the engine configuration is present.
It verifies both the engine status and the configured key's ability to read index metadata.

`GET /internal/v1/search` accepts a signed Gateway user with a selected organization. Meilisearch
provides ordered task and list candidates. Organization and Task are consulted before any
candidate name or continuation is returned. The selected results and visible lookahead receive
a final proof, and the route returns `private, no-store`. The cursor binds the user, organization,
normalized query and last visible sort key. A new request can continue after an index promotion.

Behind `SEARCH_ORGANIZATION_DELETION_ENABLED`, Search reads
`GET /internal/v1/deleted-organizations` of organization-service as the system actor
`search-service`, without an organization, one page of 100 at a time.

## Events emitted

None.

## Events consumed

Search registers exact Task, list, space, comment, Document and Storage events when the engine
and authorities are configured. The handlers record current-state invalidations, keeping only
the event ID, organization, resource locators and stream sequence. An event replay uses the
persisted receipt even after the corresponding refresh has been applied.

Behind `SEARCH_ORGANIZATION_DELETION_ENABLED` (default false), Search consumes
`organization.deletion-scheduled.v1`, `organization.deletion-cancelled.v1` and
`organization.deleted.v1` through the durables
`search-service__record-organization-deletion-scheduled-v1`,
`search-service__record-organization-deletion-cancelled-v1` and
`search-service__record-organization-deleted-v1`, from the start of the stream. A scheduling or a
cancellation only records its `deletionSequence` when it is greater than the applied one: the
membership proof already refuses the organization, and Search has no activity of its own to stop.
`organization.deleted.v1` applies whatever the sequence, writes the tombstone and drops every
later event of the organization. These durables are not part of the promotion sample.

## Invariants

- The index is rebuildable from the owning services.
- A deleted organization never returns to the index: event refreshes, roster pages, refresh and
  parent claims and export claims of a tombstoned organization are dropped.
- Projection keys include the organization and resource kind.
- Index mutations complete only after Meilisearch confirms the corresponding task succeeded.
- The worker confirms the durable stream and consumer identities of the active generation
  periodically. A confirmed replacement starts a rebuild. A candidate with a lost broker epoch
  or an expired uncertain write is abandoned with its UID. A rejected authority continuation
  abandons the candidate only while that cursor still matches unclaimed work.
- The promotion gate requires all authoritative exports to complete, a stable physical index and
  stream identity, the same caught-up durables, and no pending refreshes or unresolved terminal
  delivery advisories. Clear latch observations at the start and end must have the same creation
  time and last assigned sequence; the active generation retains that baseline and is rebuilt
  after a confirmed change, including a purged advisory or a recreated latch. A legacy baseline
  is rebuilt once a clear observation is available. Unknown observations do not certify or discard.
  An exact-filter durable can be caught up before the global stream's last
  sequence when no event matching its filter occupies the remaining positions.

## Transactions

Meilisearch tasks complete independently of PostgreSQL. Success is confirmed before a caller
can persist its position in a reconstruction.

Failed authoritative reads defer the affected refresh locator or export position for 30 seconds.
Ready work can progress independently, including across organizations and source services. A
deferred position remains incomplete for promotion, and a concurrent position change or
physical-write claim is preserved. Uncertain writes retain their original claims for recovery.

The promotion transaction locks `search_rebuild_control`, verifies the persisted coverage, then
retires the current generation and activates its successor in one commit. Broker and engine
observations are collected outside that transaction. Refresh recording and roster checkpoint
creation must use the same lock. Recording an organization from the roster creates its five
checkpoints in the same transaction as advancement of the roster cursor.

The Search-owned system transaction records the receipt and pending refreshes before the
subscription returns and the kit acknowledges delivery. The platform tables from the earlier
scaffold remain compatible with the preceding service image.

Receipt cleanup runs in batches of at most 1,000 after 45 days, which covers event retention and
the dead-letter replay window. A separate purge claims retired or abandoned generations with
an exact recorded identity after one hour, longer than the in-flight read and write deadlines.
Meilisearch deletion executes outside the claim transaction. The worker only marks a generation
purged after successful deletion or confirmed absence and retries uncertain attempts after five
minutes. The UID and creation identity stay recorded. An unbound candidate has not received
projection writes. Unbound and replaced identities are left for operator investigation.
An operator creating a replacement must use a new UID. The engine's deletion endpoint takes a
UID without a version precondition, so a UID is never reused.

Organization erasure runs in its own worker. The tombstone transaction, under the rebuild control
lock, deletes the organization's unclaimed pending refreshes and export checkpoints, and every row
of a generation that no longer progresses. Every writer that could re-create such rows (refresh
recording, roster recording, refresh, parent and export claims) checks the tombstone inside its
own transaction under the same lock, which the tombstone write holds exclusively, so this
singleton row lock plays the role of a per-organization advisory lock.

Each erasure attempt leases one due tombstone to a fresh token and counts the attempt; the lease,
also the backoff of a failed attempt, doubles from two minutes up to one hour, and the oldest due
tombstone goes first, so erasures never overlap and a failing one never blocks the others. A
physical write claimed before the tombstone stays tracked and fenced in every generation,
retired and abandoned included, until its holder settles it, its generation's index is purged, or
its claim deadline has passed by a minute: the writer's operation is cancelled before that
deadline, and an engine task it already submitted runs before the erasure's deletion, which the
engine queues after it on the same index. The erasure waits and checks again every 30 seconds
until no such claim remains, and never completes while one does. It then deletes the
organization's documents by filter in every generation whose index is not purged, retired and
abandoned ones included, and waits for each Meilisearch task. A missing index counts
as erased; a replaced index of a retired or abandoned generation is left to the operator, as its
purge does. Only the holder of the lease records the erasure as complete, in a second locked
transaction, after a final purge pass that found nothing; a pass that still removed rows starts
another attempt at once. Each step is idempotent and resumes after a restart from the unerased
tombstone, before and independently of the export read.

The recovery scan pages the deleted-organization export from its persisted cursor, records each
tombstone as a final deletion and, on the last page, keeps the cursor that produced it and scans
again ten minutes later. Once a day it restarts from the first page, since a tombstone can sort
behind the saved cursor, and a saved cursor the export rejects (`400 request.invalid`) restarts it
at once. The subscriptions start before the first page.

Rollout: run every replica on this release before enabling `SEARCH_ORGANIZATION_DELETION_ENABLED`;
an older replica neither checks the tombstone nor consumes the deletion events. Never roll back
below this release while a deletion is pending (scheduled and not cancelled) or an erasure is
unfinished (`search_organization_deletions` rows with `deleted_at` set and `erased_at` null).

## Decisions

- The index stores the organization as a filterable field. A search result still requires
  current authorization from the owning services.
- Configuring the engine allows the readiness probe to report it as a dependency.
- Hosted Search uses a dedicated key limited to `search_*` indexes with `search`, `indexes.get`,
  `indexes.create`, `indexes.delete`, `tasks.get`, `settings.update`, `documents.add` and
  `documents.delete` actions. The operator provisions that key before starting Search.
