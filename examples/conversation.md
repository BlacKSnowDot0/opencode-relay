# Cache handoff

## User
Implement cache invalidation after item updates.

## Assistant
Constructed handoff summary: implementation is pending.

Proposed approach:

```ts
await database.update(item)
cache.delete(keyFor(item.id))
```

Next step: locate the update handler and add a regression test.
