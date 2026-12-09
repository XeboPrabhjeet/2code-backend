import { env } from '../../config/env';
import type { ExecutionResult, ExecutionStatus, Executor } from './types';

/* https://ce.judge0.com/#statuses-and-languages-status-get */
const JUDGE0_STATUS: Record<number, ExecutionStatus> = {
  3: 'success',
  5: 'timeout',
  6: 'compile_error',
  7: 'runtime_error',
  8: 'runtime_error',
  9: 'runtime_error',
  10: 'runtime_error',
  11: 'runtime_error',
  12: 'runtime_error',
  13: 'internal_error',
  14: 'internal_error',
};

interface Judge0Response {
  stdout: string | null;
  stderr: string | null;
  compile_output: string | null;
  message: string | null;
  time: string | null;
  exit_code: number | null;
  status: { id: number; description: string };
}

function truncate(value: string | null): { text: string; truncated: boolean } {
  const text = value ?? '';

  if (text.length <= env.executor.maxOutputBytes) return { text, truncated: false };

  return { text: text.slice(0, env.executor.maxOutputBytes), truncated: true };
}

export const judge0Executor: Executor = {
  name: 'judge0',

  async run({ source, stdin }): Promise<ExecutionResult> {
    const startedAt = Date.now();
    const url = new URL('/submissions', env.executor.judge0Url);
    url.searchParams.set('base64_encoded', 'false');
    url.searchParams.set('wait', 'true');

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };

    /* Self-hosted Judge0 uses X-Auth-Token; the RapidAPI gateway uses its own header. */
    if (env.executor.judge0Key) {
      headers['X-Auth-Token'] = env.executor.judge0Key;
      headers['X-RapidAPI-Key'] = env.executor.judge0Key;
    }

    /* RapidAPI also wants to know which API on its gateway you're calling. */
    if (url.hostname.endsWith('.rapidapi.com')) {
      headers['X-RapidAPI-Host'] = url.hostname;
    }

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          source_code: source,
          language_id: env.executor.judge0LanguageId,
          stdin,
          cpu_time_limit: Math.ceil(env.executor.timeoutMs / 1000),
          memory_limit: env.executor.memoryMb * 1024,
        }),
        signal: AbortSignal.timeout(env.executor.timeoutMs + 30_000),
      });

      if (!response.ok) {
        const body = await response.text();

        return {
          status: 'internal_error',
          stdout: '',
          stderr: `Judge0 returned ${response.status}: ${body.slice(0, 500)}`,
          compileOutput: '',
          exitCode: null,
          timeMs: Date.now() - startedAt,
          truncated: false,
        };
      }

      const result = (await response.json()) as Judge0Response;

      const stdout = truncate(result.stdout);
      const stderr = truncate(result.stderr ?? result.message);
      const compileOutput = truncate(result.compile_output);

      return {
        status: JUDGE0_STATUS[result.status.id] ?? 'internal_error',
        stdout: stdout.text,
        stderr: stderr.text,
        compileOutput: compileOutput.text,
        exitCode: result.exit_code,
        /* Judge0 reports CPU seconds; the UI shows milliseconds. */
        timeMs: result.time ? Math.round(Number(result.time) * 1000) : Date.now() - startedAt,
        truncated: stdout.truncated || stderr.truncated || compileOutput.truncated,
      };
    } catch (err) {
      return {
        status: 'internal_error',
        stdout: '',
        stderr: `Could not reach Judge0 at ${env.executor.judge0Url}: ${(err as Error).message}`,
        compileOutput: '',
        exitCode: null,
        timeMs: Date.now() - startedAt,
        truncated: false,
      };
    }
  },
};
