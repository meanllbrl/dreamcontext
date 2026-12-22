---
name: Sync overview
description: Short overview of how notes sync between devices (op log, push batches, conflict rules).
tags:
  - sync
---

# Sync overview

Every edit is written to the local op log first. Pending ops are pushed in batches every 2 seconds
or at 50 ops to `POST /sync/push`, retried with backoff when offline. The server stamps each op with
a Lamport clock. Conflicts: body text merges character by character, single fields are last writer
wins, and a delete beats an edit (tombstone for 30 days). Accepted ops fan out over a WebSocket.
