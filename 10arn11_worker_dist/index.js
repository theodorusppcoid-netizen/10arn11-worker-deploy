export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/miners_paired_10ARN11.json") {
      const asset = await env.ASSETS.fetch(
        new Request(new URL("/miners_paired_10ARN11.json", url.origin), request)
      );
      return new Response(asset.body, {
        status: asset.status,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "access-control-allow-origin": "*",
          "cache-control": "public, max-age=60"
        }
      });
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response("10ARN11 Worker OK", { status: 200 });
  }
};
