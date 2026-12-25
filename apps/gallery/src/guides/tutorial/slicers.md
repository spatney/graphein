A filter is a view too. `dropdown`, `list`, `search`, `range` and `dateRange` each read one column and publish what the reader picks.

On a dashboard with `"interactions": "auto"`, every chart that uses the same column follows. Nothing has to be wired up.

```json
{ "id": "region", "spec": { "type": "dropdown", "field": "region", "multiple": true } }
```
