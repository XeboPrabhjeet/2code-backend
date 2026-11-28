import { spawn } from 'node:child_process';

import { env } from '../../config/env';
import type { ExecutionRequest, ExecutionResult, Executor } from './types';

/* g++ exits non-zero for plenty of reasons, so the wrapper script uses a
   dedicated code to tell "your program failed" from "it never compiled". */
const COMPILE_ERROR_EXIT_CODE = 101;

/* `timeout -sKILL` leaves this behind when it kills the program. */
const SIGKILL_EXIT_CODE = 137;

/* Compiling is far slower than running, so it gets its own slice of the budget. */
const COMPILE_BUDGET_MS = 20_000;

/* The source arrives as a base64 env var rather than a bind mount: Docker
   Desktop, rootless Docker and remote daemons all refuse to mount an arbitrary
   host path, and this leaves the container's stdin free for the program's input. */
const SCRIPT = [
  'set -u',
  'printf %s "$SRC_B64" | base64 -d > /tmp/main.cpp',
  'g++ -O2 -std=gnu++17 -o /tmp/prog /tmp/main.cpp 2>/tmp/compile.log || {',
  '  cat /tmp/compile.log >&2',
  `  exit ${COMPILE_ERROR_EXIT_CODE}`,
  '}',
  'exec timeout -sKILL "$RUN_SECONDS" /tmp/prog',
].join('\n');

function dockerArgs(source: string, runSeconds: number): string[] {
  return [
    'run',
    '--rm',
    '--interactive',

    /* No network: a submission cannot phone home or attack your LAN. */
    '--network', 'none',

    /* Caps so one submission cannot starve the host. */
    '--memory', `${env.executor.memoryMb}m`,
    '--memory-swap', `${env.executor.memoryMb}m`,
    '--cpus', '0.5',
    '--pids-limit', '64',
    '--ulimit', 'fsize=8000000',

    /* Immutable root; /tmp is the only writable surface and it dies with the run. */
    '--read-only',
    '--tmpfs', '/tmp:rw,exec,size=64m,mode=1777',

    /* Never compile or run as root. */
    '--user', '1000:1000',
    '--security-opt', 'no-new-privileges',
    '--cap-drop', 'ALL',

    '--workdir', '/tmp',
    '--env', `SRC_B64=${Buffer.from(source, 'utf8').toString('base64')}`,
    '--env', `RUN_SECONDS=${runSeconds}`,

    env.executor.dockerImage,
    'sh',
    '-c',
    SCRIPT,
  ];
}

export const dockerExecutor: Executor = {
  name: 'docker',

  async run({ source, stdin }: ExecutionRequest): Promise<ExecutionResult> {
    const startedAt = Date.now();
    const runSeconds = Math.ceil(env.executor.timeoutMs / 1000);

    return new Promise<ExecutionResult>((resolve) => {
      const child = spawn('docker', dockerArgs(source, runSeconds), {
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      let stdout = '';
      let stderr = '';
      let truncated = false;
      let settled = false;

      const capture = (chunk: Buffer, target: 'out' | 'err') => {
        const text = chunk.toString('utf8');
        const current = target === 'out' ? stdout : stderr;

        if (current.length >= env.executor.maxOutputBytes) {
          truncated = true;
          return;
        }

        const room = env.executor.maxOutputBytes - current.length;
        const slice = text.slice(0, room);

        if (slice.length < text.length) truncated = true;
        if (target === 'out') stdout += slice;
        else stderr += slice;
      };

      child.stdout.on('data', (chunk: Buffer) => capture(chunk, 'out'));
      child.stderr.on('data', (chunk: Buffer) => capture(chunk, 'err'));

      /* Backstop: if docker itself wedges, the inner `timeout` never helps. */
      const wallTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill('SIGKILL');
        resolve({
          status: 'timeout',
          stdout,
          stderr,
          compileOutput: '',
          exitCode: null,
          timeMs: Date.now() - startedAt,
          truncated,
        });
      }, env.executor.timeoutMs + COMPILE_BUDGET_MS);

      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(wallTimer);
        resolve({
          status: 'internal_error',
          stdout: '',
          stderr:
            `Could not start Docker: ${err.message}\n` +
            `Is the daemon running, and has ${env.executor.dockerImage} been pulled?`,
          compileOutput: '',
          exitCode: null,
          timeMs: Date.now() - startedAt,
          truncated: false,
        });
      });

      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(wallTimer);

        const timeMs = Date.now() - startedAt;

        if (code === COMPILE_ERROR_EXIT_CODE) {
          resolve({
            status: 'compile_error',
            stdout: '',
            stderr: '',
            compileOutput: stderr,
            exitCode: code,
            timeMs,
            truncated,
          });
          return;
        }

        if (code === SIGKILL_EXIT_CODE) {
          resolve({
            status: 'timeout',
            stdout,
            stderr,
            compileOutput: '',
            exitCode: code,
            timeMs,
            truncated,
          });
          return;
        }

        /* 125 is the daemon refusing to start the container at all — a server
           misconfiguration, not the user's program failing. */
        if (code === 125) {
          resolve({
            status: 'internal_error',
            stdout: '',
            stderr: `Docker could not start the sandbox:\n${stderr}`,
            compileOutput: '',
            exitCode: code,
            timeMs,
            truncated,
          });
          return;
        }

        resolve({
          status: code === 0 ? 'success' : 'runtime_error',
          stdout,
          stderr,
          compileOutput: '',
          exitCode: code,
          timeMs,
          truncated,
        });
      });

      child.stdin.on('error', () => {
        /* Program exited without reading stdin — not an error worth surfacing. */
      });
      child.stdin.end(stdin);
    });
  },
};
