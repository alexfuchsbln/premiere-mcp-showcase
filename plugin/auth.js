// Mutual authentication panel <-> bridge (HMAC-SHA-256, challenge-response).
// The token never goes over the wire: each side only proves that it knows it.
// Runs in the UXP panel (via <script>, sets globalThis.BridgeAuth) and in Node (require).
//
//   bridge -> panel   {type:"challenge", nonce: B}
//   panel  -> bridge  {hello, commands, nonce: P, mac: HMAC(token, panelMsg(port, B, P))}
//   bridge -> panel   {type:"welcome", mac: HMAC(token, bridgeMsg(port, P, B))}
// Only then does the panel accept commands and the bridge send them. The port is part of the signature: the panel
// signs the port it connects to (8787), the bridge the one it listens on – whoever holds 8787 and relays the
// handshake to a bridge on another port fails.
// SHA-256 is computed here by hand so that panel (UXP) and Node use the same code; tests check it against node:crypto.
(function () {
  // SHA-256 constants computed from the primes (tests check against node:crypto)
  const primes = [];
  for (let n = 2; primes.length < 64; n++) if (primes.every((p) => n % p)) primes.push(n);
  const frac = (x) => ((x - Math.floor(x)) * 0x100000000) >>> 0;
  const K = primes.map((p) => frac(Math.cbrt(p)));
  const H0 = primes.slice(0, 8).map((p) => frac(Math.sqrt(p)));
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));

  function sha256(msg) {
    const l = msg.length;
    const size = ((l + 9 + 63) >> 6) << 6;
    const m = new Uint8Array(size);
    m.set(msg);
    m[l] = 0x80;
    const hi = Math.floor(l / 0x20000000), lo = (l * 8) >>> 0;
    for (let i = 0; i < 4; i++) {
      m[size - 8 + i] = (hi >>> (24 - 8 * i)) & 255;
      m[size - 4 + i] = (lo >>> (24 - 8 * i)) & 255;
    }
    const h = H0.slice();
    const w = new Array(64);
    for (let off = 0; off < size; off += 64) {
      for (let i = 0; i < 16; i++) {
        const j = off + 4 * i;
        w[i] = ((m[j] << 24) | (m[j + 1] << 16) | (m[j + 2] << 8) | m[j + 3]) >>> 0;
      }
      for (let i = 16; i < 64; i++) {
        const x = w[i - 15], y = w[i - 2];
        const s0 = rotr(x, 7) ^ rotr(x, 18) ^ (x >>> 3);
        const s1 = rotr(y, 17) ^ rotr(y, 19) ^ (y >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let [a, b, c, d, e, f, g, k] = h;
      for (let i = 0; i < 64; i++) {
        const t1 = (k + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) >>> 0;
        const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
        k = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      [a, b, c, d, e, f, g, k].forEach((v, i) => { h[i] = (h[i] + v) >>> 0; });
    }
    const out = new Uint8Array(32);
    h.forEach((v, i) => { for (let j = 0; j < 4; j++) out[4 * i + j] = (v >>> (24 - 8 * j)) & 255; });
    return out;
  }

  function bytes(s) {
    const u = unescape(encodeURIComponent(String(s)));
    const b = new Uint8Array(u.length);
    for (let i = 0; i < u.length; i++) b[i] = u.charCodeAt(i);
    return b;
  }

  function concat(a, b) {
    const r = new Uint8Array(a.length + b.length);
    r.set(a);
    r.set(b, a.length);
    return r;
  }

  const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

  function hmacHex(key, msg) {
    let k = bytes(key);
    if (k.length > 64) k = sha256(k);
    const ipad = new Uint8Array(64), opad = new Uint8Array(64);
    for (let i = 0; i < 64; i++) { ipad[i] = (k[i] || 0) ^ 0x36; opad[i] = (k[i] || 0) ^ 0x5c; }
    return hex(sha256(concat(opad, sha256(concat(ipad, bytes(msg))))));
  }

  // Constant-time comparison of two strings
  function equal(a, b) {
    if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
    let d = 0;
    for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return d === 0;
  }

  const panelMsg = (port, challenge, nonce) => `claude-bridge/panel/${port}/${challenge}/${nonce}`;
  const bridgeMsg = (port, nonce, challenge) => `claude-bridge/bridge/${port}/${nonce}/${challenge}`;

  // Secure randomness only – without it no handshake (no fallback to Math.random)
  function randomHex(n = 16) {
    if (typeof crypto === "undefined" || !crypto.getRandomValues) throw new Error("no secure randomness (crypto.getRandomValues) available");
    return hex(crypto.getRandomValues(new Uint8Array(n)));
  }

  // Handshake from the panel's side (port: the port it connects to). handle(msg) returns {reply},
  // {authed:true} or {error}.
  function clientHandshake(token, info, port, rand = randomHex) {
    let challenge = null, nonce = null, authed = false;
    return {
      get authed() { return authed; },
      handle(m) {
        if (authed) return { error: "already authenticated" };
        if (m && m.type === "challenge" && typeof m.nonce === "string" && !challenge) {
          challenge = m.nonce;
          nonce = rand();
          return { reply: Object.assign({}, info, { nonce, mac: hmacHex(token, panelMsg(port, challenge, nonce)) }) };
        }
        if (m && m.type === "welcome" && challenge && equal(m.mac, hmacHex(token, bridgeMsg(port, nonce, challenge)))) {
          authed = true;
          return { authed: true };
        }
        return { error: "server did not prove to be the Claude Bridge" };
      },
    };
  }

  const api = { hmacHex, panelMsg, bridgeMsg, clientHandshake };
  if (typeof globalThis !== "undefined") globalThis.BridgeAuth = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
