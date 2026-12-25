A dashboard puts views on a grid with twelve columns. `w` and `h` set how many columns and rows a view takes, and `layout.sections` puts views under headings.

```json
"views": [{ "id": "total", "spec": { … }, "w": 4, "h": 2 }, …],
"layout": { "sections": [{ "title": "Overview", "views": ["total", "byRegion"] }] }
```

The three views below have no sizes yet, so each has the one its type starts with.
