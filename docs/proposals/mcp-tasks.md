# Proposal PU-2b: MCP Tasks (`@tool({task})`)

**Status:** **Design only. Nothing built.** Filed 2026-12-19. Parent:
[PU-2](mcp-spec-2026-12.md) §6. Spec facts come from
[the December 2026 survey](mcp-spec-survey-2026-12.md) §4.3 (SEP-2663,
`ext-tasks` at `09781e8`). SDK facts were read from
`@modelcontextprotocol/server@2.6.0`'s `dist/ext/tasks/index.d.mts` on the
same day.

**Recommendation:** do not build yet. Build when one of two things happens:
the SDK's `ext/tasks` is no longer marked experimental, or the March 2027
release candidate takes Tasks into core. When we build, **use the SDK's
`TasksExtension` for the protocol** and put the execution on
`@agentback/messaging`.

---

## 1. What Tasks is

A `tools/call` may answer with a task handle in place of a result. The client
then follows the task.

```
client → tools/call {name, arguments}          (declares the tasks extension)
server ← {resultType: "task", taskId, status: "working", ttlMs, pollIntervalMs}
client → tasks/get {taskId}        ← {status, statusMessage?, result?, inputRequests?}
client → tasks/update {taskId, inputResponses}   (answers a task in input_required)
client → tasks/cancel {taskId}                   (cooperative)
```

Rules that shape the design:

- **The server decides.** A client cannot ask for a task. The server MUST NOT
  return one to a client that did not declare
  `io.modelcontextprotocol/tasks` on that request. If the tool cannot run
  without one, the answer is `-32021`.
- **Only `tools/call`** can create a task.
- **Creation is durable.** `create` must not resolve before `tasks/get` would
  succeed.
- **A task is bound to its creating principal.** Another principal gets "not
  found", with no hint that the task exists.
- **`input_required` carries MRTR questions**, answered through
  `tasks/update`.
- It is defined for 2026-07-28 only. SEP-2663 removes the tasks feature that
  `2025-11-25` had in core.

## 2. Why we want it

Today a long tool call holds a request open. That fails in three ways: a
proxy cuts the connection, the client gives up, or a human answer arrives
after the request died. Elicitation already survives this by re-running the
tool, but only because each round is short. A ten-minute export has no
answer.

We already own most of the parts:

| Need                                 | What we have                                                    |
| ------------------------------------ | --------------------------------------------------------------- |
| Durable execution with retries       | `@agentback/messaging` jobs, BullMQ adapter                     |
| A wall-clock limit                   | `WorkerOptions.timeoutMs`                                       |
| Cancellation                         | `cancel()` and `JobContext.signal`; `CoreBindings.ABORT_SIGNAL` |
| App-level state under stateless HTTP | the pattern of `CONFIRMATION_STORE` and `SUBSCRIPTION_STORE`    |
| A per-user principal rule            | `isVerifiedPrincipal`, the Events principal rule                |
| Asking the user                      | the elicitation envelope                                        |

## 3. Design

### 3.1 Authoring

```ts
@tool('export_report', {
  input: ExportIn,
  output: ExportOut,
  task: {ttlMs: 3_600_000, pollIntervalMs: 5_000, timeoutMs: 600_000},
})
async export(
  input: z.infer<typeof ExportIn>,
  @inject(MCPBindings.TASK, {optional: true}) task?: TaskProgress,
) {
  await task?.status('Rendering page 3 of 40');
  return {url};
}
```

- `task:` marks a tool that **may** run as a task. The body is the same body.
  It returns the same `output`.
- `task: {required: true}` marks a tool that cannot run inline. A client
  without the extension gets `-32021`.
- `MCPBindings.TASK` is `{status(message), signal}`. It is `undefined` when
  the call runs inline, so one body serves both.

### 3.2 When a call becomes a task

A call becomes a task when the tool has `task:`, the request is 2026-era, and
the request declared the extension. Otherwise it runs inline, as today. There
is no time-based switch ("become a task after 5 s"): the spec has the server
decide before it answers, and a late switch would need the body to run twice
or to be moved mid-flight.

### 3.3 Where the work runs

```
tools/call ──► dispatchTool
                ├─ validate input, @authorize, price gate   (as today)
                ├─ TasksExtension.create(ctx)  → task row, bound to principal
                ├─ enqueue job {taskId, tool, input, profile}
                └─ return the task handle
worker  ──► job
                ├─ rebuild a DI context: SecurityBindings.USER from `profile`,
                │    ABORT_SIGNAL from job.signal, MCPBindings.TASK
                ├─ run the tool body through callTool's pipeline
                ├─ validate output
                └─ handle.complete(result) | handle.fail(error)
```

- **The job is the execution; the task store is the record.** With the
  in-memory queue the work runs in the same process, which fits dev and one
  instance. With BullMQ it survives a restart.
- **`@authorize` runs at creation.** It does not run again in the worker,
  because the caller is gone. The stored profile is plain JSON, as an Events
  subscription's is.
- **Cancel**: `tasks/cancel` → the store → `queue.cancel(jobId)`, which
  aborts `job.signal` for a worker in this process. For a worker in another
  process the worker polls the store's cancelled flag between `status` calls.
  `cancel()` on the queue does not cross processes, and this design must not
  imply that it does.
- **Timeout**: `task.timeoutMs` becomes the job's `timeoutMs`. A timed-out
  attempt is abandoned, not killed, and is never retried. The task settles
  `failed`.

### 3.4 The task store

Use the SDK's `TaskStore` port (`create`, `get`, `update`, `cancel`) as the
port. Bind it at `MCPBindings.TASK_STORE`, app-level, by `MCPComponent`, with
the SDK's `InMemoryTaskStore` as the default. A stateless server answers
`tools/call` and is gone before the first `tasks/get`; this is invariant 2 in
`CLAUDE.md` again.

A Redis store is a separate package, needed for more than one instance. It
must make `create` durable before it resolves and must refuse a foreign
principal with "not found".

### 3.5 Principal

The SDK's default principal is the OAuth client id plus `authInfo.extra.sub`.
With a client shared between users and no `sub`, every user of that client
can reach every other user's tasks, and the SDK's own documentation says so.
We pass our own `principal` function with the Events rule:
`AuthInfo.extra.user`, else `extra.sub`, never `clientId` alone. A caller
with no per-user principal:

- over stdio or in process: `localPrincipal` is accepted;
- over HTTP: the tool runs inline. With `required: true` it is refused. A
  task id must never be the only credential on a shared endpoint.

### 3.6 Elicitation inside a task

Inline, an unanswered `elicit.ask` throws a signal and the body re-runs on
the next round. In a task the SDK's `TaskHandle.requireInput(requests)`
suspends in place and resolves when `tasks/update` has answered. Both models
can sit behind the same `Elicitor`:

- **First cut:** a `task:` tool that injects `MCPBindings.ELICIT` is refused
  at `start()`. It is simple and honest.
- **Second cut:** in a task, `elicit.ask` calls `requireInput` and does not
  re-run the body. This is the better experience, and it needs a worker that
  can wait for hours. That only fits a store-backed wait, not a held job
  slot.

`confirm:` with `task:` follows the same rule: refused in the first cut.

### 3.7 Projections

| Projection                                                       | A `task:` tool                                                                           |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| In-process `callTool`, `@agentback/command`, `@agentback/agents` | runs inline and awaits the result; `MCPBindings.TASK` is `undefined`                     |
| `selectTools`                                                    | includes it, unless `required: true`                                                     |
| MCP Inspector                                                    | declares the extension; shows status and a Cancel button                                 |
| `@agentback/mcp-host`                                            | does not declare the extension upstream in the first cut, so upstream tools run inline   |
| Metering                                                         | one usage event when the task settles, not at creation; `turnId` carried through the job |
| Rate limiter                                                     | debits `tools/call` and each `tasks/*` request; `tasks/get` polling is real traffic      |

### 3.8 Streaming tools

A streaming tool (an async generator) already reports progress. As a task its
yields map to `status()` and its return value to the result. First cut:
`task:` on a generator tool is refused at decoration. Revisit with a real
case.

## 4. What we do not build ourselves

The protocol half: the three methods, the `resultType: "task"` encoding, the
status machine, the validation of `tasks/update` answers against the request
they answer, and the capability check on what a task may ask for. The SDK's
`TasksExtension` does this, and the spec is still moving. Our code is the
decorator option, the job, the context rebuild and the store binding.

This is the opposite of the Events decision
([PU-2a §5](mcp-events-push.md)), and for a reason. With Events we have a
shipped shape (`sketch`) and a per-emit access check the SDK cannot express.
With Tasks we have nothing shipped, and the SDK's store port already carries
the principal binding we need.

## 5. Risks

- **The extension is experimental in the SDK.** A minor release may change
  the store port. This is the reason to wait.
- **A task outlives its authorization.** `@authorize` ran at creation. A
  user whose access ends keeps a running task. Bound it with `ttlMs` and
  `timeoutMs`, and re-check on `tasks/get` before returning a result.
- **Results at rest.** A completed task's result sits in the store until the
  TTL. For the Redis store that means the same encryption question as Events
  secrets.
- **Polling cost.** `pollIntervalMs` is a hint. The rate limiter is the
  control.

## 6. Tests the build must have

- A client that declares the extension gets a handle; one that does not gets
  the inline result from the same tool.
- `required: true` and no extension → `-32021`.
- A second principal gets "not found" for `tasks/get`, `tasks/update` and
  `tasks/cancel`.
- Under the stateless HTTP mount, `tasks/get` on a later request finds the
  task.
- Cancel aborts the body's signal; the task settles `cancelled`.
- A body that exceeds `timeoutMs` settles `failed` and is not retried.
- Output that fails `output:` settles `failed`, not `completed`.
- An anonymous HTTP caller never receives a task handle.

## 7. Open questions

1. Should a `task:` tool with no declared `ttlMs` use the SDK default (24 h)
   or a shorter one? A shorter default limits results at rest.
2. Is a per-principal cap on live tasks needed in the first cut? Events has
   one. Probably yes.
3. Cost when built: large. A decorator option, a job processor, a context
   rebuild, the store binding, the inspector, and docs. One optional new
   package for the Redis store. No new runtime dependency in `@agentback/mcp`
   if `@agentback/messaging` is resolved as an optional port, as
   `mcp-events` does it.
