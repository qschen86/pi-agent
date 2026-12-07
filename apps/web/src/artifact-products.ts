// 公开版空桩：独立版不带维护者私有产物清单（见 scripts/lib/public-transform.mjs）。
export interface ArtifactProduct { id: string; category: string; name: string; summary: string; tags: string[]; }
export const ARTIFACT_PRODUCTS: ArtifactProduct[] = [];
