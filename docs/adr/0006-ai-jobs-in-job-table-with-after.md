# AI jobs keep their state in the Job table and run after the response

Upstream runs AI jobs in an in-memory queue inside one long-lived server, with in-process listeners feeding a server-sent events stream. On serverless hosting, each request may land on a different instance and instances stop at any time, so the Job table becomes the only state: a job is started with its row and run after the response inside the same request, writes its progress to the row, and the UI polls a status endpoint. A job that stops progressing past a time limit is marked failed and offered for retry, replacing start-up recovery. Jobs longer than the function duration limit are split into steps.

## Considered Options

- Vercel Queues or Workflow: durable across crashes, but a new dependency and programming model for a single-user app where a lost job can just be retried. Revisit if jobs are lost in practice.
- Keep SSE, polling the database inside the stream: holds a function open for the whole job for no gain over client polling.
