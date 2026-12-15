// Stand-in for the "cloudflare:workers" module, which only exists inside the Workers runtime.
export class WorkerEntrypoint<Env = unknown> {
  constructor(
    protected ctx: ExecutionContext,
    protected env: Env,
  ) {}
}
