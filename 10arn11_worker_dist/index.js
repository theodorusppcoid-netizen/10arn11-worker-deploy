const enc = new TextEncoder();

function canonical(v) {
  if (Array.isArray(v)) return "[" + v.map(canonical).join(",") + "]";
  if (v && typeof v === "object") {
    return "{" + Object.keys(v).sort().map(
      k => JSON.stringify(k) + ":" + canonical(v[k])
    ).join(",") + "}";
  }
  return JSON.stringify(v);
}

async function sha256(data) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data));
}

function hex(bytes) {
  return [...bytes].map(x => x.toString(16).padStart(2, "0")).join("");
}

function unb64(s) {
  const raw = atob(s);
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "access-control-allow-origin": "*"
    }
  });
}

async function payloadHash(payload) {
  const first = await sha256(enc.encode(canonical(payload)));
  return hex(await sha256(first));
}

async function authenticate(request, env, bodyBytes) {
  const peer = request.headers.get("x-10arn11-peer");
  const nonce = request.headers.get("x-10arn11-nonce");
  const timestamp = request.headers.get("x-10arn11-time");
  const signature = request.headers.get("x-10arn11-signature");

  if (!peer || !nonce || !timestamp || !signature) return false;
  if (!/^[a-zA-Z0-9._-]{3,80}$/.test(peer)) return false;

  const time = Number(timestamp);
  if (!Number.isFinite(time) || Math.abs(Date.now() - time) > 60000) {
    return false;
  }

  let registry;
  try {
    registry = JSON.parse(env.PEER_KEYS || "{}");
  } catch {
    return false;
  }

  const publicKey = registry[peer];
  if (typeof publicKey !== "string") return false;

  const bodyHash = hex(await sha256(bodyBytes));
  const path = new URL(request.url).pathname;
  const message = [
    peer, nonce, timestamp, request.method, path, bodyHash
  ].join("\n");

  try {
    const key = await crypto.subtle.importKey(
      "raw", unb64(publicKey), { name: "Ed25519" }, false, ["verify"]
    );
    const valid = await crypto.subtle.verify(
      { name: "Ed25519" }, key, unb64(signature), enc.encode(message)
    );
    if (!valid) return false;
  } catch {
    return false;
  }

  const id = env.P2P_RELAY.idFromName("10ARN11-GLOBAL-RELAY");
  const stub = env.P2P_RELAY.get(id);
  const consumed = await stub.fetch("https://relay.internal/consume", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ peer, nonce })
  });

  return consumed.status === 200;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/p2p/challenge" && request.method === "GET") {
      const peer = url.searchParams.get("peer_id") || "";
      if (!/^[a-zA-Z0-9._-]{3,80}$/.test(peer)) {
        return json({ error: "INVALID_PEER_ID" }, 400);
      }
      if (!env.PEER_KEYS || env.PEER_KEYS === "{}") {
        return json({ error: "PEER_REGISTRY_NOT_CONFIGURED" }, 503);
      }
      const stub = env.P2P_RELAY.get(
        env.P2P_RELAY.idFromName("10ARN11-GLOBAL-RELAY")
      );
      return stub.fetch("https://relay.internal/challenge?peer=" +
        encodeURIComponent(peer));
    }

    if (url.pathname === "/p2p/connect" && request.method === "GET") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return json({ error: "WEBSOCKET_REQUIRED" }, 426);
      }
      if (!env.PEER_KEYS || env.PEER_KEYS === "{}") {
        return json({ error: "PEER_REGISTRY_NOT_CONFIGURED" }, 503);
      }
      const ok = await authenticate(request, env, new Uint8Array());
      if (!ok) return json({ error: "PEER_AUTH_FAILED" }, 401);

      const stub = env.P2P_RELAY.get(
        env.P2P_RELAY.idFromName("10ARN11-GLOBAL-RELAY")
      );
      const headers = new Headers(request.headers);
      headers.set("x-verified-peer", request.headers.get("x-10arn11-peer"));
      const connectUrl = new URL(request.url);
      connectUrl.pathname = "/connect";
      return stub.fetch(new Request(connectUrl.toString(), {
        method: request.method,
        headers
      }));
    }

    if (url.pathname === "/p2p/broadcast" && request.method === "POST") {
      if (!env.PEER_KEYS || env.PEER_KEYS === "{}") {
        return json({ error: "PEER_REGISTRY_NOT_CONFIGURED" }, 503);
      }

      const bytes = new Uint8Array(await request.arrayBuffer());
      if (bytes.length > 65536) return json({ error: "BODY_TOO_LARGE" }, 413);
      if (!await authenticate(request, env, bytes)) {
        return json({ error: "PEER_AUTH_FAILED" }, 401);
      }

      let data;
      try {
        data = JSON.parse(new TextDecoder().decode(bytes));
      } catch {
        return json({ error: "INVALID_JSON" }, 400);
      }

      if (!data || typeof data !== "object" ||
          !data.payload || typeof data.txid !== "string") {
        return json({ error: "INVALID_ENVELOPE" }, 400);
      }

      const expected = await payloadHash(data.payload);
      if (data.txid !== expected) {
        return json({ error: "TXID_HASH_MISMATCH" }, 400);
      }

      const stub = env.P2P_RELAY.get(
        env.P2P_RELAY.idFromName("10ARN11-GLOBAL-RELAY")
      );
      const result = await stub.fetch("https://relay.internal/broadcast", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          peer: request.headers.get("x-10arn11-peer"),
          txid: data.txid,
          payload: data.payload
        })
      });
      return new Response(result.body, result);
    }

    if (url.pathname.startsWith("/p2p/")) {
      return json({ error: "P2P_ROUTE_NOT_FOUND" }, 404);
    }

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

    return env.ASSETS.fetch(request);
  }
};

export class P2PRelay {
  constructor(state) {
    this.state = state;
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === "/challenge" && request.method === "GET") {
      const peer = url.searchParams.get("peer");
      const nonceBytes = crypto.getRandomValues(new Uint8Array(24));
      const nonce = btoa(String.fromCharCode(...nonceBytes))
        .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      await this.state.storage.put("nonce:" + peer, {
        nonce, expires: Date.now() + 60000
      });
      return json({ peer_id: peer, nonce, expires_in_seconds: 60 });
    }

    if (url.pathname === "/consume" && request.method === "POST") {
      const data = await request.json();
      const key = "nonce:" + data.peer;
      const saved = await this.state.storage.get(key);
      if (!saved || saved.nonce !== data.nonce ||
          saved.expires < Date.now()) {
        return new Response("REPLAY_OR_EXPIRED", { status: 401 });
      }
      await this.state.storage.delete(key);
      return new Response("OK", { status: 200 });
    }

    if (url.pathname === "/connect") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return new Response("WebSocket required", { status: 426 });
      }
      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      server.serializeAttachment({
        peer_id: request.headers.get("x-verified-peer")
      });
      this.state.acceptWebSocket(server);
      server.send(JSON.stringify({
        protocol: "10ARN11-ATTA-P2P/1",
        type: "connected"
      }));
      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname === "/broadcast" && request.method === "POST") {
      const message = await request.json();
      let delivered = 0;
      for (const socket of this.state.getWebSockets()) {
        try {
          socket.send(JSON.stringify({
            protocol: "10ARN11-ATTA-P2P/1",
            type: "transaction_relay",
            txid: message.txid,
            payload: message.payload
          }));
          delivered++;
        } catch {}
      }
      return json({
        relay_accepted: true,
        txid: message.txid,
        connected_peer_recipients: delivered,
        semantic_transaction_validation: "NOT IMPLEMENTED"
      });
    }

    return new Response("Not found", { status: 404 });
  }

  async webSocketMessage(socket, message) {
    // No transaction or consensus claims are made from peer messages.
    if (String(message).length > 65536) socket.close(1009, "Message too large");
  }

  async webSocketClose(socket, code, reason) {
    socket.close(code, reason);
  }

  async webSocketError(socket) {
    socket.close(1011, "Socket error");
  }
}
