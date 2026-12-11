// Talks to a Stockfish engine over UCI (the engine's text protocol).
// In the browser the engine runs in a Web Worker; in Node tests it runs through the npm package.
// Either way this class only needs `send(line)` and a way to receive lines.

export class Engine {
  constructor(transport) {
    this.t = transport;            // { send(cmd), onLine(cb), terminate() }
    this.queue = Promise.resolve(); // one search at a time, in order
    this.listeners = new Set();
    this.name = "Stockfish";
    this.t.onLine(line => { for (const l of [...this.listeners]) l(line); });
  }

  static browser(url = new URL("../vendor/stockfish-19-lite-single.js", import.meta.url)) {
    const w = new Worker(url);
    return new Engine({
      send: cmd => w.postMessage(cmd),
      onLine: cb => w.addEventListener("message", e => typeof e.data === "string" && cb(e.data)),
      terminate: () => w.terminate(),
    });
  }

  _until(predicate, onEach) {
    return new Promise(resolve => {
      const fn = line => { onEach?.(line); if (predicate(line)) { this.listeners.delete(fn); resolve(line); } };
      this.listeners.add(fn);
    });
  }

  async init() {
    const named = this._until(l => l === "uciok", l => { if (l.startsWith("id name ")) this.name = l.slice(8); });
    this.t.send("uci");
    await named;
    this.t.send("setoption name Hash value 32");
    const ready = this._until(l => l === "readyok");
    this.t.send("isready");
    await ready;
    return this;
  }

  // Search one position. Returns { cp, mate, depth, pv } with the score from the SIDE TO MOVE's view
  // (UCI's convention); callers convert to White's view. limits: { depth, movetime? }
  analyse(fen, limits) {
    const run = async () => {
      let last = null;
      const done = this._until(l => l.startsWith("bestmove"), l => {
        if (!l.startsWith("info ") || !l.includes(" score ") || l.includes(" upperbound") || l.includes(" lowerbound")) return;
        if (/ multipv (\d+)/.test(l) && !/ multipv 1 /.test(l + " ")) return;
        const depth = +(l.match(/ depth (\d+)/) || [])[1];
        const cp = l.match(/ score cp (-?\d+)/), mate = l.match(/ score mate (-?\d+)/);
        const pv = (l.match(/ pv (.+)$/) || [, ""])[1].trim().split(/\s+/).filter(Boolean);
        if (pv.length) last = { depth, cp: cp ? +cp[1] : null, mate: mate ? +mate[1] : null, pv };
      });
      this.t.send(`position fen ${fen}`);
      this.t.send(`go depth ${limits.depth}` + (limits.movetime ? ` movetime ${Math.round(limits.movetime)}` : ""));
      const best = await done;
      if (!last) {  // e.g. a position with one legal move can return bestmove without a scored line
        const mv = best.split(/\s+/)[1];
        last = { depth: 0, cp: 0, mate: null, pv: mv && mv !== "(none)" ? [mv] : [] };
      }
      return last;
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  terminate() { this.t.terminate(); }
}
