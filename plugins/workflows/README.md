# @notrecode/workflows

A workflow is a DAG of steps: each step is a prompt handed to its own subagent, a step starts once every step it
dependsOn finished, and a prompt may embed a finished step's answer as `{{steps.<id>.answer}}`. `workflows.run` plans
the layers, runs one layer at a time with at most `concurrency` steps in flight (default 4, the `concurrency` setting; max 8), and answers what
every step did: its state, its thread and its answer.

A failed step skips its dependents — they report `skipped` with the step that stopped them — and the steps that do not
depend on it keep running. Nothing is retried, merged or landed: the result says where to look, and you decide.

## In a thread

The workflow tool row lists the members of that call. Open a member to read its thread. A skipped step has no thread.
Until the result arrives, each row says “Awaiting result”: a dependency or concurrency limit may still be holding it back.
For more than six members the list opens around the first failure. **Show all** reveals the rest in plan order.

This adapts DSH’s workflow transcript card (December 2026) and dshfiles’ `plugin-ui` `WorkflowRun` status glyphs.
The tool row replaces the nested run header. The plan and workflow cards share their flat trail in `@notrecode/web-plugin`.

## How a step runs

Each step is one `agent.delegate` task: delegation creates the child thread, posts the prompt, starts the agent turn,
and links the thread under its coordinator. The workflow creates one coordinator thread per chunk of steps
(`workflow · apples, pears`), waits for every child's run with `runs.watch`, and reads the answers back with
`agent.children`. Because it reads them itself, it disables the wake report delegation would otherwise post — a
workflow never starts a coordinator turn nobody asked for.

Steps share the caller's project (and its working copy): no workspace is created per step.

## Use cases

1. **A pipeline**: `apples` answers a question, `pears` reads that answer in its prompt.
2. **A fan-out with a join**: several independent steps run together, then one step embeds all of their answers.
3. **A partial failure**: one step fails, its dependents report `skipped`, the rest still run — no retry storm.

## Recorded CLI output

A two-step pipeline (each step is a scripted subagent turn):

```console
$ notre workflows run --steps '[{"id":"apples","prompt":"Count the apples in inventory.txt"},{"id":"pears","prompt":"Count the pears, given this apple count: {{steps.apples.answer}}","dependsOn":["apples"]}]'
apples  done  d1ce2c2b-07ac-4808-95e2-e05b77642275  apples: 3
pears  done  56d53b02-118e-4a4c-a690-2557b925e414  pears: 5
```

The first step failing, with its dependent skipped and the independent step still done:

```console
$ notre workflows run --concurrency 1 --steps '[{"id":"boom","prompt":"This step’s model call fails"},{"id":"after","prompt":"Runs only if boom finished: {{steps.boom.answer}}","dependsOn":["boom"]},{"id":"other","prompt":"Count the apples in inventory.txt"}]'
boom  failed  fde7f4dc-8a15-42a8-91a8-0a4665a14c95  its run ended failed: read its thread fde7f4dc-8a15-42a8-91a8-0a4665a14c95 for why, then run the step again.
after  skipped  -  a step it depends on did not finish: boom. Inspect that step’s thread, then run the workflow again.
other  done  b8ed08f6-7577-4b45-98eb-9af1b4459488  apples: 3
```

A cycle never starts anything:

```console
$ notre workflows run --steps '[{"id":"a","prompt":"a","dependsOn":["b"]},{"id":"b","prompt":"b","dependsOn":["a"]}]'
error: workflow steps form a cycle: a → b → a
hint: Remove one dependsOn, so every step can start once the steps before it finished.
```

## Key settings

1. `workflows.stepWindowMillis`: how long one step's subagent may run before the workflow reads its state as it stands.
   Default 1800000 (30 minutes); a step that runs longer is one to inspect.

## Limits

1. A prompt may only embed `{{steps.<id>.answer}}` for a step it lists in `dependsOn`: the plan refuses anything else
   before a subagent starts.
2. At most 16 steps, and one step's answer is clipped to 2000 characters when the next step reads it.
3. A step that fails is not retried: run the workflow again, or run that step on its own.
