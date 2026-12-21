// What the build log says when a step of `vercel-build` fails: which step, and
// its exit code, signal or start-up error.

export type StepResult = {
  status: number | null;
  signal: string | null;
  error?: Error;
};

export function stepFailureMessage(label: string, result: StepResult): string {
  if (result.status !== null) return `${label} failed with exit code ${result.status}.`;
  if (result.error) return `${label} could not start: ${result.error.message}.`;
  return `${label} was stopped by signal ${result.signal ?? "unknown"}.`;
}
