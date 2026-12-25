/**
 * Stands in for the MCP server's access to files when its tools run in the page (see the
 * aliases in vite.config.ts).
 */
function refuse(): never {
  throw new Error('A page has no files. Pass the rows as `data`.');
}

export { refuse as readInputFile, refuse as resolveFileAccess, refuse as resolveOutputFile, refuse as saveFile };
