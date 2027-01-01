/**
 * Pure helpers for deciding whether a data.json delivered from outside (a sync
 * client) may replace the settings held in memory.
 */

/** The array-valued settings a user authors themselves. */
const USER_COLLECTIONS = ["savedWorkflows", "customSearches", "searchProfiles", "workflowPresets", "snippets", "starredPaths"];

/**
 * True when a settings record holds anything the user made or paid for: a
 * license key, a saved workflow, a legacy custom search / profile / collection,
 * a snippet, a star, a search alias. Used to tell a fresh install's file from a
 * real one before it replaces this device's settings. Ranking data (recents,
 * frecency, open count) and plain toggles are not user content. Anything that is
 * not an object, and any field of the wrong type, counts as nothing.
 */
export function hasUserContent(record) {
	if (record === null || typeof record !== "object" || Array.isArray(record)) return false;
	if (typeof record.licenseKey === "string" && record.licenseKey.trim().length > 0) return true;
	if (typeof record.searchAliases === "string" && record.searchAliases.trim().length > 0) return true;
	for (const key of USER_COLLECTIONS) {
		const value = record[key];
		if (Array.isArray(value) && value.length > 0) return true;
	}
	return false;
}
