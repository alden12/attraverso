/** Declared in the `.mcpb` manifest for the install dialog, which lists them so a user can see what they are granting
 *  before they agree. The manifest is metadata, and the server still registers its own tools, so nothing stopped this
 *  list drifting: it had missed eight tools and still described sections. `bundleTools.test.ts` now fails when a name
 *  here is missing from `registerTools` or the other way round; the descriptions are still kept by hand. Its own
 *  module, because `buildBundle.ts` runs its build when imported. */
export const BUNDLE_TOOLS = [
  { name: "get_project", description: "Read a project at a glance: direction, protocol, open items and what else it holds." },
  { name: "create_project", description: "Create a project." },
  { name: "list_projects", description: "List all projects." },
  { name: "set_direction", description: "Set or revise a project's running direction." },
  { name: "list_areas", description: "List a project's areas, what each is called, and how many open items it holds." },
  { name: "set_area", description: "Name or describe an area." },
  { name: "set_next", description: "Set the ordered list of what to do next." },
  { name: "get_next", description: "Read what is in progress and the ordered list of what to do next." },
  { name: "search_plan", description: "Search item bodies and comments for ranked snippets." },
  { name: "create_item", description: "Create an item." },
  { name: "list_items", description: "List items, optionally filtered." },
  { name: "get_item", description: "Read one item in full, with its comments." },
  { name: "edit_item", description: "Revise an item's title, body, dependencies or dates." },
  { name: "set_status", description: "Change an item's status." },
  { name: "delete_item", description: "Delete an item; its history stays in the event log." },
  { name: "rename_items", description: "Move items to another area, renumber or re-nest them, keeping their history." },
  { name: "add_comment", description: "Add a short remark to an item as work happens." },
  { name: "list_comments", description: "Read comments back, newest first." },
  { name: "edit_comment", description: "Revise a comment." },
  { name: "delete_comment", description: "Remove a comment." },
  { name: "record_measurements", description: "Record dated readings, such as a weight or a meal's macros." },
  { name: "query_measurements", description: "Read a metric's series over a window, aggregated into buckets." },
  { name: "list_metrics", description: "List what a project measures: each metric, its count and its units." },
  { name: "open_viewer", description: "Start the roadmap graph viewer and return a URL that opens on a project's graph." },
];
