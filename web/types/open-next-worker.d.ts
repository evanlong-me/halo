declare module "*.open-next/worker.js" {
  const handler: {
    fetch: (
      request: Request,
      env: CloudflareEnv,
      ctx: ExecutionContext,
    ) => Response | Promise<Response>;
  };
  export default handler;
  export const DOQueueHandler: unknown;
  export const DOShardedTagCache: unknown;
  export const BucketCachePurge: unknown;
}
