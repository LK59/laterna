// Relais localhost:8097 → jellyfin:8096. Il refuse /Lumen/ : le plugin Lumen du serveur remplacerait le
// lecteur de jellyfin-web, et le banc comparerait Lumen à lui-même.
import http from "node:http";
import net from "node:net";
const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });
const s = http.createServer((q, r) => {
  if (/\/Lumen\//i.test(q.url)) { r.writeHead(404); return r.end(); }
  const p = http.request({ host: "jellyfin", port: 8096, method: q.method, path: q.url, headers: q.headers, agent }, (u) => { r.writeHead(u.statusCode, u.rawHeaders); u.pipe(r); });
  p.on("error", () => r.destroy()); r.on("close", () => p.destroy()); q.pipe(p);
});
s.on("upgrade", (q, a, head) => {
  const b = net.connect(8096, "jellyfin", () => { b.write(`${q.method} ${q.url} HTTP/1.1\r\n` + q.rawHeaders.reduce((t, v, i) => t + v + (i % 2 ? "\r\n" : ": "), "") + "\r\n"); if (head.length) b.write(head); a.pipe(b).pipe(a); });
  b.on("error", () => a.destroy()); a.on("error", () => b.destroy());
});
s.listen(8096);
