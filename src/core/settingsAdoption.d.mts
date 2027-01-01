/** True when a settings record holds a license key, saved workflow, legacy
 * search / profile / collection, snippet, star or search alias. Non-objects and
 * wrong-typed fields count as nothing. */
export function hasUserContent(record: unknown): boolean;
