import type { IncomingMessage, ServerResponse } from "node:http";

const MAX_BODY = 64 * 1024;

/** Adapt a fetch-style handler to node:http. */
export function serve(handle: (req: Request) => Promise<Response>) {
  return async (inc: IncomingMessage, out: ServerResponse) => {
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const c of inc) {
        size += (c as Buffer).length;
        if (size > MAX_BODY) {
          out.writeHead(413).end();
          return;
        }
        chunks.push(c as Buffer);
      }
      const headers = new Headers();
      for (const [k, v] of Object.entries(inc.headers)) if (typeof v === "string") headers.set(k, v);
      const hasBody = inc.method !== "GET" && inc.method !== "HEAD";
      const res = await handle(
        new Request(`http://${inc.headers.host ?? "localhost"}${inc.url}`, {
          method: inc.method,
          headers,
          ...(hasBody ? { body: Buffer.concat(chunks) } : {}),
        }),
      );
      out.writeHead(res.status, Object.fromEntries(res.headers));
      out.end(Buffer.from(await res.arrayBuffer()));
    } catch (e) {
      console.error(e);
      if (!out.headersSent) out.writeHead(500, { "content-type": "application/json" });
      out.end(JSON.stringify({ error: "internal error" }));
    }
  };
}
