// Lucide icon per action-palette row, keyed by the action's stable id. Pure so the
// mapping can be unit-tested against the ids actionBuilders.ts actually emits.
const ACTION_ICONS = {
	"open": "arrow-up-right",
	"copy-link": "link",
	"copy-path": "copy",
	"rename": "pencil",
	"toggle-star": "star",
	"save-workflow": "bookmark-plus",
	"copy-results": "clipboard-copy",
	"export-results": "file-output",
	"batch-add-tag": "tag",
	"batch-remove-tag": "tags",
	"batch-set-property": "list-plus",
	"batch-move": "folder-input",
	"batch-star": "star",
	"batch-unstar": "star-off",
	"create-moc": "list-tree",
	"append-links": "list-plus",
	"open-omnisearch": "search",
	"open-text-extractor": "scan-text",
	"activate-profile": "sliders-horizontal",
	"clear-profile": "circle-slash",
	"run-collection": "play",
	"pin-collection": "pin",
	"copy-collection-query": "copy",
	"copy-calc": "copy",
	"insert-calc": "text-cursor-input",
	"open-daily": "calendar-days",
	"run-capture": "plus-circle",
	"insert-snippet": "text-cursor-input",
	"copy-snippet": "copy",
	"new-note-here": "file-plus",
	"browse-folder": "folder-open",
	"copy-folder-path": "copy",
};

const FALLBACK_ICON = "bolt";

/**
 * Icon name for an action id. Unknown or non-string ids fall back to "bolt"; the
 * lookup is own-property only so ids like "constructor" cannot hit Object.prototype.
 */
export function iconForAction(id) {
	if (typeof id !== "string") return FALLBACK_ICON;
	if (id.startsWith("open-base-")) return "layout-dashboard";
	if (Object.prototype.hasOwnProperty.call(ACTION_ICONS, id)) return ACTION_ICONS[id];
	return FALLBACK_ICON;
}
