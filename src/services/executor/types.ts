export type ExecutionStatus =
  | 'success'
  | 'compile_error'
  | 'runtime_error'
  | 'timeout'
  | 'internal_error';

export interface ExecutionRequest {
  source: string;
  stdin: string;
}

export interface ExecutionResult {
  status: ExecutionStatus;
  stdout: string;
  stderr: string;
  compileOutput: string;
  exitCode: number | null;
  timeMs: number;
  truncated: boolean;
}

export interface Executor {
  readonly name: string;
  run(request: ExecutionRequest): Promise<ExecutionResult>;
}
