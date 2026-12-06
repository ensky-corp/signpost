import { WorkerEntrypoint } from "cloudflare:workers";
import type { ClickCounts, CreateLinkResult, Day, Link, LinkInput, SignpostRpcApi } from "./contract";
import type { Env } from "./env";
import { handleFetch } from "./router";

/**
 * RPC entrypoint for other Workers; the contract and a usage example are on `SignpostRpcApi`
 * (src/contract/rpc.ts). Owner: U3a (everything but `fetch`, which is wired already).
 *
 * Implementation notes for U3a: build services with `createServices(this.env)`; use `rpcIdentity(createdBy)` for writes;
 * let `SignpostError`s propagate (they keep `code`, `issues` and `details` across RPC); the service layer validates,
 * so pass arguments through unchanged.
 */
export class SignpostRpc extends WorkerEntrypoint<Env> implements SignpostRpcApi {
  async createLink(_input: LinkInput, _createdBy: string): Promise<CreateLinkResult> {
    throw new Error("not implemented");
  }

  async getLink(_id: number): Promise<Link> {
    throw new Error("not implemented");
  }

  async getClickCounts(_ids: number[], _range?: { from?: Day; to?: Day }): Promise<ClickCounts> {
    throw new Error("not implemented");
  }

  override async fetch(request: Request): Promise<Response> {
    return handleFetch(request, this.env, this.ctx);
  }
}
