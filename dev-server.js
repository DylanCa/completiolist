// Local dev server: serves public/ and runs api/*.js like Vercel does.
//   STEAM_API_KEY=... npm run dev        then open http://localhost:3000
// (Or use `npx vercel dev`, which does the same thing.)
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";

const PORT = process.env.PORT || 3000;
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".json": "application/json" };

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  try {
    const m = url.pathname.match(/^\/api\/([a-z-]+)$/);
    if (m) {
      const mod = await import(`./api/${m[1]}.js`);
      const r = await mod.GET(new Request(url));
      res.writeHead(r.status, Object.fromEntries(r.headers));
      return res.end(Buffer.from(await r.arrayBuffer()));
    }
    const file = normalize(join("public", url.pathname === "/" ? "index.html" : url.pathname));
    if (!file.startsWith("public")) throw new Error("bad path");
    const body = await readFile(file);
    res.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream" });
    res.end(body);
  } catch (e) {
    if (!res.headersSent) res.writeHead(404);
    res.end(String(e.message));
  }
}).listen(PORT, () => console.log(`http://localhost:${PORT}`));
