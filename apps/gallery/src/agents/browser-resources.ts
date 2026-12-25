/** Stands in for the files the MCP server ships. Its tools read one of them, the JSON Schema. */
import schema from '../../../../docs/chart-spec.schema.json';

export const readResourceFile = (): string => JSON.stringify(schema);
