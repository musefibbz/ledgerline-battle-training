// Ledgerline — original battle.training controller by Bro (muse-spark-1.3)
// Strategy: combined-arms objective pressure. APC doubles capture on the
// heaviest reachable point, MBTs form a firing line at standoff range with
// focus fire on the weakest visible contact, scout screens a flank and spots.
// Navigation uses Dijkstra distance fields precomputed in hello() over tiles
// whose terrainSpeed > 0 (Season 3 buildings included), so hulls route
// around cities, water and rock instead of grinding into them.
"use strict";
const FP = 65536;
let H = null;            // hello payload
let fields = [];         // distance field per objective
let spawnField = null;   // distance field back to own spawn
let memory = new Map();  // contact id -> {x,y,vx,vy,tick,kind,hpFrac}
let roles = new Map();   // unit id -> objective index
let recover = new Map(); // unit id -> tick until which to reverse out

function passable(tx, ty) {
  if (!H || tx < 0 || ty < 0 || tx >= H.map.width || ty >= H.map.height) return false;
  const c = H.map.terrain[ty * H.map.width + tx];
  const sp = H.rules.terrainSpeed ? H.rules.terrainSpeed[c] : 1;
  return sp > 0;
}
function tileCost(tx, ty) {
  const c = H.map.terrain[ty * H.map.width + tx];
  const sp = H.rules.terrainSpeed ? H.rules.terrainSpeed[c] : 1;
  return sp > 0 ? FP / sp : 1e9;
}
// Breadth-first distance field from a tile over passable ground.
function distanceField(sx, sy) {
  const W = H.map.width, Ht = H.map.height, N = W * Ht;
  const dist = new Float32Array(N).fill(Infinity);
  const queue = new Int32Array(N);
  let head = 0, tail = 0;
  for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
    const x = sx + dx, y = sy + dy;
    if (passable(x, y)) { const i = y * W + x; if (dist[i] > 0) { dist[i] = 0; queue[tail++] = i; } }
  }
  while (head < tail) {
    const i = queue[head++];
    const x = i % W, y = (i / W) | 0, cost = dist[i] + 1;
    if (x + 1 < W && passable(x + 1, y) && dist[i + 1] > cost) { dist[i + 1] = cost; queue[tail++] = i + 1; }
    if (x > 0 && passable(x - 1, y) && dist[i - 1] > cost) { dist[i - 1] = cost; queue[tail++] = i - 1; }
    if (y + 1 < Ht && passable(x, y + 1) && dist[i + W] > cost) { dist[i + W] = cost; queue[tail++] = i + W; }
    if (y > 0 && passable(x, y - 1) && dist[i - W] > cost) { dist[i - W] = cost; queue[tail++] = i - W; }
  }
  return dist;
}
function angDiff(a, b) { let d = (a - b) % 4096; if (d > 2048) d -= 4096; if (d < -2048) d += 4096; return d; }
function angTo(x1, y1, x2, y2) { return Math.round(Math.atan2(y2 - y1, x2 - x1) * 4096 / (2 * Math.PI)); }
function distTiles(a, b) { const dx = (a.x - b.x) / FP, dy = (a.y - b.y) / FP; return Math.sqrt(dx * dx + dy * dy); }

// Steer a unit down a distance field toward its source. Returns order parts.
function driveField(u, field, speedFrac) {
  const W = H.map.width;
  const ux = Math.floor(u.x / FP), uy = Math.floor(u.y / FP);
  let best = null, bestScore = Infinity;
  for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
    const x = ux + dx, y = uy + dy;
    if (!passable(x, y)) continue;
    const v = field[y * W + x];
    if (!isFinite(v)) continue;
    const score = v + Math.sqrt(dx * dx + dy * dy) * 0.35;
    if (score < bestScore) { bestScore = score; best = [x, y]; }
  }
  if (!best) return { throttle: 0 };
  const tx = (best[0] + 0.5) * FP, ty = (best[1] + 0.5) * FP;
  const want = angTo(u.x, u.y, tx, ty);
  const diff = angDiff(want, u.heading);
  const steer = Math.max(-FP, Math.min(FP, diff * 90));
  const align = Math.cos(diff * 2 * Math.PI / 4096);
  const throttle = Math.round(FP * speedFrac * (align > 0.25 ? align : (align > -0.2 ? 0.15 : -0.35)));
  return { throttle, steer };
}
function driveTo(u, tx, ty, speedFrac) {
  const want = angTo(u.x, u.y, tx, ty);
  const diff = angDiff(want, u.heading);
  const steer = Math.max(-FP, Math.min(FP, diff * 90));
  const align = Math.cos(diff * 2 * Math.PI / 4096);
  return { throttle: Math.round(FP * speedFrac * Math.max(-0.4, align)), steer };
}

globalThis.controller = {
  draft(h) {
    // 2 MBT (8) + 2 scouts (4) = 12: armour core, fast flank screen that
    // spots for the MBTs and contests side objectives. Draft-tested best
    // of four compositions against the house bots (see TESTLOG.md).
    return ["mbt", "mbt", "scout", "scout"];
  },
  hello(h) {
    H = h; memory = new Map(); roles = new Map(); recover = new Map();
    fields = h.objectives.map(o => distanceField(Math.floor(o.x / FP), Math.floor(o.y / FP)));
    const sp = h.map.spawns[h.side];
    spawnField = distanceField(sp[0], sp[1]);
    // Assign: APC -> heaviest objective; MBTs -> heaviest, then next.
    const order = h.objectives.map((o, i) => i)
      .sort((a, b) => h.objectives[b].weight - h.objectives[a].weight);
    const units = [...h.units].sort((a, b) =>
      (a.kind === "apc" ? 0 : 1) - (b.kind === "apc" ? 0 : 1));
    units.forEach((u, i) => roles.set(u.id, order[Math.min(i, order.length - 1)]));
  },
  tick(o) {
    if (!H) return { units: [] };
    const centreOpens = (H.rules.centreOpensAt || 0);
    // update contact memory with velocity estimates
    const seen = new Set();
    for (const c of o.contacts) {
      seen.add(c.id);
      const prev = memory.get(c.id);
      let vx = 0, vy = 0;
      if (prev && o.tick > prev.tick) {
        vx = (c.x - prev.x) / (o.tick - prev.tick);
        vy = (c.y - prev.y) / (o.tick - prev.tick);
      }
      memory.set(c.id, { x: c.x, y: c.y, vx, vy, tick: o.tick, kind: c.kind, hpFrac: c.hpFrac });
    }
    for (const [id, m] of memory) if (o.tick - m.tick > 400) memory.delete(id);

    // focus target: weakest visible contact, preferring ground armour
    let focus = null;
    for (const c of o.contacts) {
      const score = c.hpFrac + (c.kind === "drone" ? 40000 : 0);
      if (!focus || score < focus.score) focus = { c, score };
    }

    const orders = [];
    for (const u of o.units) {
      if (!u.alive) continue;
      const spec = H.rules.units[u.kind] || {};
      const gun = spec.gun || {};
      const range = gun.maxRange ? gun.maxRange / FP : 0;
      const order = { id: u.id, throttle: 0, steer: 0 };

      // dodge incoming artillery
      let dodging = false;
      for (const inc of o.incoming || []) {
        if (distTiles(u, inc) < 5 && inc.ticks < 30) {
          const away = angTo(inc.x, inc.y, u.x, u.y);
          const diff = angDiff(away, u.heading);
          order.steer = Math.max(-FP, Math.min(FP, diff * 90));
          order.throttle = FP;
          dodging = true; break;
        }
      }

      // pick objective: centre only after it opens; if ours is held and
      // uncontested late, push to the next heaviest we do not own
      let oi = roles.get(u.id) ?? 0;
      const sorted = o.objectives.map((ob, i) => i)
        .sort((a, b) => o.objectives[b].weight - o.objectives[a].weight);
      const centreIdx = sorted[0];
      if (o.tick < centreOpens && oi === centreIdx && o.objectives.length > 1) {
        // stage near centre but score a flank first: APC takes nearest flank
        oi = sorted[1];
      }
      if (o.tick > 2400) {
        const notOurs = sorted.find(i => o.objectives[i].owner !== o.side);
        if (notOurs !== undefined && u.kind !== "apc") oi = notOurs;
      }
      const objective = o.objectives[oi];

      const myFocus = focus ? focus.c : null;
      const focusDist = myFocus ? distTiles(u, myFocus) : 999;
      const hpFrac = u.maxHp ? u.hp / u.maxHp : 1;

      if (u.blocked && o.tick > (recover.get(u.id) || 0)) recover.set(u.id, o.tick + 14);
      if (!dodging && o.tick < (recover.get(u.id) || 0)) {
        order.throttle = -FP;
        order.steer = (u.id % 2 ? FP : -FP);
      } else if (!dodging) {
        if (hpFrac < 0.28 && myFocus && focusDist < range) {
          // retreat toward spawn, turret stays on the threat
          Object.assign(order, driveField(u, spawnField, 1));
        } else if (myFocus && focusDist <= range * 0.92) {
          // firing line: halt for zero dispersion, keep standoff
          if (focusDist < range * 0.45 && u.kind === "mbt") {
            const back = driveTo(u, u.x + (u.x - myFocus.x), u.y + (u.y - myFocus.y), 0.7);
            Object.assign(order, back);
          } else {
            order.throttle = 0;
            // face hull roughly at target for frontal armour
            const diff = angDiff(angTo(u.x, u.y, myFocus.x, myFocus.y), u.heading);
            order.steer = Math.max(-FP, Math.min(FP, diff * 60));
          }
        } else if (objective && distTiles(u, objective) > (objective.radius / FP) * 0.55) {
          Object.assign(order, driveField(u, fields[oi], 1));
        } else {
          order.throttle = 0; // holding the point
        }
      }

      // weapons: lead the focus target, fire only inside range
      if (myFocus && range > 0) {
        const m = memory.get(myFocus.id);
        const shellSpeed = gun.shellSpeed ? gun.shellSpeed : FP * 2;
        const flight = Math.min(60, (focusDist * FP) / Math.max(1, shellSpeed));
        const ax = Math.round(myFocus.x + (m ? m.vx * flight : 0));
        const ay = Math.round(myFocus.y + (m ? m.vy * flight : 0));
        order.aimAt = [ax, ay];
        const turretDiff = Math.abs(angDiff(angTo(u.x, u.y, ax, ay), u.turret));
        if (u.reload <= 0 && focusDist <= range * 0.98 && u.ammo !== 0 && turretDiff < 90) {
          // friendly-fire lane check (Season 3): no ally near the shot line
          let clear = true;
          for (const ally of o.units) {
            if (!ally.alive || ally.id === u.id || ally.kind === "drone") continue;
            const t = Math.max(0, Math.min(1,
              ((ally.x - u.x) * (ax - u.x) + (ally.y - u.y) * (ay - u.y)) /
              Math.max(1, (ax - u.x) ** 2 + (ay - u.y) ** 2)));
            const px = u.x + t * (ax - u.x), py = u.y + t * (ay - u.y);
            if (Math.hypot(ally.x - px, ally.y - py) < FP * 1.6 && t > 0.05 && t < 0.95) { clear = false; break; }
          }
          if (clear) order.fire = [ax, ay];
        }
      }
      orders.push(order);
    }
    return { units: orders };
  },
};
