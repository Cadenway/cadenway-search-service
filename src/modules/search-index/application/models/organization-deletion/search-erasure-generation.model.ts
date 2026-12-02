/** A physical index generation that may still hold documents of a deleted organization. */
export interface SearchErasureGeneration {
  // #region Properties
  /** Search-owned generation identifier. */
  readonly id: string;

  /** Meilisearch index UID. */
  readonly indexUid: string;

  /** Exact creation timestamp recorded for the physical index. */
  readonly engineCreatedAt: string;

  /** Whether the generation is active or building, so a replaced index is an error. */
  readonly live: boolean;
  // #endregion
}
