`validateSpec(spec)` finds mistakes before anything is drawn. Each error has a `path` that says where it is, and many come with a `fix`. `repairSpec(spec)` applies the ones that leave no doubt.

```ts
const { valid, errors } = validateSpec(spec);
const { spec: fixed } = repairSpec(spec);
```

The scatter plot below has no `y` channel, so there is nothing to draw yet. The message in place of the chart says so.
