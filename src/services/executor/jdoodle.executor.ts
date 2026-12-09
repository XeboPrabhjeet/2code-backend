import { env } from '../../config/env';
import type { ExecutionResult, ExecutionStatus, Executor } from './types';

/* JDoodle's hosted compiler API: https://www.jdoodle.com/docs/compiler-apis/
   The client secret must stay on the server — never send it to the browser. */
const EXECUTE_URL = 'https://api.jdoodle.com/v1/execute';

interface JDoodleResponse {
  /* stdout, stderr and compiler messages, merged into one string. */
  output?: string;
  statusCode?: number;
  memory?: string | null;
  /* Seconds, as a string. */
  cpuTime?: string | null;
  /* Present on newer responses; older ones only have `output`. */
  isCompiled?: boolean;
  isExecutionSuccess?: boolean;
  compilationStatus?: number | null;
  /* Set when the API call itself fails (bad credentials, daily limit, …). */
  error?: string;
}

/* JDoodle appends this to the output when it kills a program for running too long. */
const TIMEOUT_MARKER = /JDoodle - Timeout/i;

function truncate(value: string): { text: string; truncated: boolean } {
  if (value.length <= env.executor.maxOutputBytes) return { text: value, truncated: false };

  return { text: value.slice(0, env.executor.maxOutputBytes), truncated: true };
}

function failure(startedAt: number, message: string): ExecutionResult {
  return {
    status: 'internal_error',
    stdout: '',
    stderr: message,
    compileOutput: '',
    exitCode: null,
    timeMs: Date.now() - startedAt,
    truncated: false,
  };
}

function classify(result: JDoodleResponse, output: string): ExecutionStatus {
  if (result.isCompiled === false || (result.compilationStatus ?? 0) !== 0) return 'compile_error';
  if (TIMEOUT_MARKER.test(output)) return 'timeout';
  if (result.isExecutionSuccess === false) return 'runtime_error';

  return 'success';
}

export const jdoodleExecutor: Executor = {
  name: 'jdoodle',

  async run({ source, stdin }): Promise<ExecutionResult> {
    const startedAt = Date.now();
    const { jdoodleClientId, jdoodleClientSecret, jdoodleLanguage, jdoodleVersionIndex } = env.executor;

    if (!jdoodleClientId || !jdoodleClientSecret) {
      return failure(startedAt, 'JDoodle is not configured: set JDOODLE_CLIENT_ID and JDOODLE_CLIENT_SECRET.');
    }

    let response: Response;

    try {
      response = await fetch(EXECUTE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: jdoodleClientId,
          clientSecret: jdoodleClientSecret,
          script: source,
          stdin,
          language: jdoodleLanguage,
          versionIndex: jdoodleVersionIndex,
        }),
        signal: AbortSignal.timeout(env.executor.timeoutMs + 30_000),
      });
    } catch (err) {
      return failure(startedAt, `Could not reach JDoodle: ${(err as Error).message}`);
    }

    let result: JDoodleResponse;

    try {
      result = (await response.json()) as JDoodleResponse;
    } catch {
      return failure(startedAt, `JDoodle returned ${response.status} with an unreadable body`);
    }

    /* 401 = wrong credentials, 429 = daily credit limit used up, etc. */
    if (!response.ok || result.error) {
      const reason = result.error ?? `HTTP ${response.status}`;
      const hint =
        response.status === 429 || /limit/i.test(reason)
          ? ' (the free plan has a daily limit — it resets tomorrow)'
          : '';

      return failure(startedAt, `JDoodle could not run the code: ${reason}${hint}`);
    }

    const output = result.output ?? '';
    const status = classify(result, output);
    const shown = truncate(output);

    return {
      status,
      /* JDoodle doesn't separate the streams, so everything goes in one place. */
      stdout: status === 'compile_error' ? '' : shown.text,
      stderr: '',
      compileOutput: status === 'compile_error' ? shown.text : '',
      /* JDoodle doesn't report the exit code; this is the best we can say. */
      exitCode: status === 'success' ? 0 : null,
      timeMs: result.cpuTime ? Math.round(Number(result.cpuTime) * 1000) : Date.now() - startedAt,
      truncated: shown.truncated,
    };
  },
};
