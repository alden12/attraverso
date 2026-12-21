/**
 * What the loopback viewer host serves beside the plan under a path of its own: today the reviewer's data, for the
 * viewer's built-in Reviews page (`reviews.ts`, VIEW-74.2.3). Each gives a path prefix, a label for the viewer's tab,
 * and a web-standard handler (`Request` in, a `Response` or undefined out), which the host runs for every request
 * under that prefix before its own routes, guarded by its rebinding and write checks.
 *
 * They were optional packages, found by name at startup (VIEW-74.1); built in, they are what the host is made with.
 *
 * Nothing here writes to stdout: this runs inside the stdio MCP process, where stdout is the protocol.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";

/** One thing served under a prefix. */
export interface ViewerExtension {
  /** The path it answers under, `/name`, with no trailing slash. */
  prefix: string;
  /** Its tab's label in the viewer. */
  label: string;
  handle(request: Request): Promise<Response | undefined>;
}

/** The extension a path belongs to, if any. */
export const extensionFor = (extensions: ViewerExtension[], path: string): ViewerExtension | undefined =>
  extensions.find((extension) => path === extension.prefix || path.startsWith(`${extension.prefix}/`));

/**
 * A node request as a fetch `Request`. Its body is the node stream, read whole by whoever reads it, so a request an
 * extension leaves unanswered can't be passed on to core's routes: the host answers it 404 instead.
 */
const toRequest = (request: IncomingMessage, origin: string): Request => {
  const method = request.method ?? "GET";
  const headers = new Headers(
    Object.entries(request.headers).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, Array.isArray(value) ? value.join(", ") : value] as [string, string]],
    ),
  );
  const body = method === "GET" || method === "HEAD" ? {} : { body: Readable.toWeb(request), duplex: "half" };
  return new Request(new URL(request.url ?? "/", origin), { method, headers, ...body } as RequestInit);
};

/** Runs `extension` for a node request and writes its answer, never cached; false when it answered nothing. */
export async function serveExtension(
  extension: ViewerExtension,
  request: IncomingMessage,
  response: ServerResponse,
  origin: string,
): Promise<boolean> {
  const answer = await extension.handle(toRequest(request, origin));
  if (answer === undefined) return false;
  const headers: Record<string, string> = { "Cache-Control": "no-store" };
  answer.headers.forEach((value, name) => {
    headers[name] = value;
  });
  response.writeHead(answer.status, headers);
  response.end(answer.body ? Buffer.from(await answer.arrayBuffer()) : undefined);
  return true;
}
