import { WorkerEntrypoint } from "cloudflare:workers";
import {
  type ClickCounts,
  ClickCountsInputSchema,
  type CreateLinkResult,
  type Day,
  type Link,
  type LinkInput,
  parseInput,
  rpcIdentity,
  type SignpostRpcApi,
} from "./contract";
import type { Env } from "./env";
import { handleFetch } from "./router";
import { createServices } from "./services";

/**
 * RPC entrypoint for other Workers; the contract and a usage example are on `SignpostRpcApi`
 * (src/contract/rpc.ts). Owner: U3a (everything but `fetch`, which is wired already).
 *
 * Arguments are passed through to the service layer unchanged: the services re-validate everything,
 * and `SignpostError`s propagate with their `code`, `issues` and `details` (enhanced error serialization).
 */
export class SignpostRpc extends WorkerEntrypoint<Env> implements SignpostRpcApi {
  async createLink(input: LinkInput, createdBy: string): Promise<CreateLinkResult> {
    return createServices(this.env).links.create(input, rpcIdentity(createdBy));
  }

  async getLink(id: number): Promise<Link> {
    return createServices(this.env).links.get(id);
  }

  async getClickCounts(ids: number[], range?: { from?: Day; to?: Day }): Promise<ClickCounts> {
    return createServices(this.env).stats.clickCounts({ ids, from: range?.from, to: range?.to });
  }

  override async fetch(request: Request): Promise<Response> {
    return handleFetch(request, this.env, this.ctx);
  }
}
