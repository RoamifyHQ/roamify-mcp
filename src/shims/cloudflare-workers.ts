// Stand-in for the "cloudflare:workers" module, which only exists inside the
// Workers runtime. The OAuth provider imports WorkerEntrypoint to recognise
// class-based handlers; this server only passes plain { fetch } handlers.
export class WorkerEntrypoint<Env = unknown> {
  constructor(
    protected ctx: ExecutionContext,
    protected env: Env,
  ) {}
}
