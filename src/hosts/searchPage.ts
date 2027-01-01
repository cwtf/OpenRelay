import { extract, searchResults } from "../shared/webSearch.ts";

// Bundled separately for the native apps. Only this local script runs as
// OpenRelay in the search view. It has no reader or native bridge access.
export default function searchPage(query: string) {
  const rows = extract(query);
  return Array.isArray(rows) ? searchResults(rows) : rows;
}
