// Q4 City — WebRTC Co-op (PeerJS + Cloudflare TURN Worker, 4-digit PIN Host/Join)
// - Join Co-op directly from Main Menu (uploads Host's gzipped binary city)
// - Custom player names when Hosting or Joining
// - Live remote build holograms & editing cursors with player name tags
// - Deterministic UTC-seeded traffic sync (zero per-car network packets!)
// - Low-bandwidth: 0 idle packets, sparse build diffs, Street Mode avatars only when walking/driving
(function () {
  'use strict';

  const PIN_PREFIX = 'q4city-pin-';
  const NAME_KEY = 'q4city.coopName';
  const PEER_COLORS = [0x38bdf8, 0x4ade80, 0xfb923c, 0xf472b6];
  const HOST_COLOR = 0xfacc15;
  const TURN_WORKER_URL = 'https://junkmech.mute-recipe-079d.workers.dev/';
  const TURN_FALLBACK = [
    { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.cloudflare.com:443'] },
    {
      urls: [
        'turn:turn.cloudflare.com:3478?transport=udp',
        'turn:turn.cloudflare.com:3478?transport=tcp',
        'turns:turn.cloudflare.com:5349?transport=tcp',
        'turn:turn.cloudflare.com:443?transport=udp',
        'turn:turn.cloudflare.com:80?transport=tcp',
        'turns:turn.cloudflare.com:443?transport=tcp'
      ],
      username: 'g26b37c40a.AeEb9PrB-UoiPcW3TzUm8P4ec59x0NZTXbyukHM5DGIMQ178Dmw-Ise9FPjbjM1UJrlf6gI',
      credential: '123e3b32379bd80ce45b5d4f1b93680b343bec32943107b368eeb95d0bc23aa8'
    },
    { urls: 'stun:stun.l.google.com:19302' }
  ];

  const JOIN_ATTEMPT_MS = 18000;
  const JOIN_ATTEMPTS = 3;
  const CHUNK_SIZE = 28000;

  let cachedIce = null;
  let cachedIceAt = 0;

  async function loadIceServers() {
    if (typeof fetch !== 'function') return TURN_FALLBACK;
    if (cachedIce && Date.now() - cachedIceAt < 3600_000) return cachedIce;
    try {
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 4000) : null;
      const res = await fetch(TURN_WORKER_URL, { signal: ctrl?.signal });
      if (timer) clearTimeout(timer);
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data?.iceServers) && data.iceServers.length) {
          cachedIce = [...data.iceServers, { urls: 'stun:stun.l.google.com:19302' }];
          cachedIceAt = Date.now();
          return cachedIce;
        }
      }
    } catch (_) {}
    return TURN_FALLBACK;
  }

  function peerOptions(iceServers) {
    return {
      config: {
        iceServers: iceServers || TURN_FALLBACK,
        iceCandidatePoolSize: 2,
        sdpSemantics: 'unified-plan'
      }
    };
  }

  function randomPin() {
    return String(1000 + Math.floor(Math.random() * 9000));
  }

  function loadSavedName() {
    try { return (localStorage.getItem(NAME_KEY) || '').trim().slice(0, 18); } catch (_) { return ''; }
  }

  function saveName(name) {
    try { localStorage.setItem(NAME_KEY, name.trim().slice(0, 18)); } catch (_) {}
  }

  function bridge() {
    return window.__Q4_BRIDGE && window.__Q4_BRIDGE.game ? window.__Q4_BRIDGE : null;
  }

  function isInGame() {
    const b = bridge();
    return !!(b && b.game && b.game.city && b.game.world);
  }

  function bufToBase64(buf) {
    const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    let bin = '';
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
    }
    return btoa(bin);
  }

  function base64ToBuf(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out.buffer;
  }

  function q2(v) { return Math.round(v * 100) / 100; }
  function q3(v) { return Math.round(v * 1000) / 1000; }

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------
  const C = {
    role: 'none',       // 'none' | 'host' | 'guest'
    status: 'idle',     // 'idle' | 'connecting' | 'hosting' | 'connected' | 'error'
    pin: '',
    joinInput: '',
    nameInput: loadSavedName(),
    error: '',
    myId: 'host',
    myCallsign: loadSavedName() || 'Player 1',
    myColor: HOST_COLOR,
    peerCount: 0,
    joinAttempt: 0,
    panelOpen: false,
    applyingRemote: false,
    peer: null,
    hostConn: null,
    guests: new Map(),  // peerId -> { conn, callsign, color }
    nextGuestNum: 1,
    sessionGen: 0,
    joinTimer: null,
    joinRetryTimer: null,
    sendAccum: 0,
    prevAccum: 0,
    carAccum: 0,
    econAccum: 0,
    hstateAccum: 0,
    wasInStreet: false,
    guestReadySent: false,
    pendingDiffs: [],
    guestCars: [],      // [{ kind, colIdx, x, z, yaw, tx, tz, tyaw }]
    lastSentKey: '',
    lastPrevKey: '',
    lastSelKey: '',
    lastSpeed: -1,
    econHashes: {},
    lastHStateKey: '',
    lastChatSig: '',
    lastEvSig: '',
    localPrev: null,    // captured from world.preview hooks
    wrappedPreview: null,
    chunkBufs: new Map(),
    remotes: new Map(), // peerId -> { callsign, color, group, parts, carMesh, carKind, carColor, labelEl, preview, prevLabelEl, prevAnchor, visible, cur, target }
    sceneRef: null,
    uiReady: false,
    els: {}
  };

  function syncCoopFlag() {
    const active = C.role !== 'none' && C.status === 'connected';
    window.__Q4_COOP_ACTIVE = active;
    window.__Q4_COOP_ROLE = C.role;
    window.__Q4_COOP_GUEST_TRAFFIC = active && C.role === 'guest';
    const b = bridge();
    if (active && b && b.game && b.game.world) {
      if (C.role === 'host' && b.game.world.cars) {
        b.game.world.cars.max = Math.max(b.game.world.cars.max || 0, 180);
      }
      if (b.game.world.peds) {
        b.game.world.peds.max = 220;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Ultra-compact 7-bytes/car Binary Traffic Sync (Host -> Guest, ~3 KB/s)
  // ---------------------------------------------------------------------------
  const MAX_SYNC_CARS = 120;
  function packHostCars(game) {
    const carsMgr = game && game.world && game.world.cars;
    if (!carsMgr || !carsMgr.meshes) return null;
    const b = bridge();
    const palette = (b && b.THREE && b.THREE.Rm) || [];
    const tmpCol = b ? new b.THREE.Color() : null;
    const list = [];
    const maxKind = Math.min(16, carsMgr.meshes.length);
    for (let k = 0; k < maxKind && list.length < MAX_SYNC_CARS; k++) {
      const mesh = carsMgr.meshes[k];
      if (!mesh || !mesh.count) continue;
      const arr = mesh.instanceMatrix.array;
      for (let i = 0; i < mesh.count && list.length < MAX_SYNC_CARS; i++) {
        const o = i * 16;
        const x = arr[o + 12], z = arr[o + 14];
        const yaw = Math.atan2(arr[o + 0], arr[o + 2]);
        let colIdx = 0;
        if (mesh.instanceColor && tmpCol && palette.length) {
          mesh.getColorAt(i, tmpCol);
          const hex = tmpCol.getHex();
          for (let c = 0; c < palette.length; c++) {
            if (palette[c].getHex() === hex) { colIdx = c; break; }
          }
        }
        list.push([k, x, z, yaw, colIdx]);
      }
    }
    const buf = new Uint8Array(list.length * 7);
    const dv = new DataView(buf.buffer);
    for (let i = 0; i < list.length; i++) {
      const [k, x, z, yaw, colIdx] = list[i];
      const off = i * 7;
      buf[off] = k & 255;
      dv.setInt16(off + 1, Math.max(-32767, Math.min(32767, Math.round(x * 100))), true);
      dv.setInt16(off + 3, Math.max(-32767, Math.min(32767, Math.round(z * 100))), true);
      let yn = yaw % (Math.PI * 2);
      if (yn < 0) yn += Math.PI * 2;
      buf[off + 5] = Math.round((yn / (Math.PI * 2)) * 255) & 255;
      buf[off + 6] = colIdx & 255;
    }
    return bufToBase64(buf);
  }

  function applyGuestCarSnapshot(b64) {
    if (!b64) { C.guestCars = []; return; }
    const raw = new Uint8Array(base64ToBuf(b64));
    const dv = new DataView(raw.buffer);
    const n = Math.floor(raw.length / 7);
    const prev = C.guestCars;
    const used = new Uint8Array(prev.length);
    const next = new Array(n);

    for (let i = 0; i < n; i++) {
      const off = i * 7;
      const kind = raw[off];
      const tx = dv.getInt16(off + 1, true) / 100;
      const tz = dv.getInt16(off + 3, true) / 100;
      const tyaw = (raw[off + 5] / 255) * Math.PI * 2;
      const colIdx = raw[off + 6];

      // Match to closest previous car of same kind & color within 2.5 units for smooth 60fps glide
      let bestIdx = -1, bestD2 = 2.5 * 2.5;
      for (let j = 0; j < prev.length; j++) {
        if (used[j] || prev[j].kind !== kind || prev[j].colIdx !== colIdx) continue;
        const dx = prev[j].x - tx, dz = prev[j].z - tz;
        const d2 = dx * dx + dz * dz;
        if (d2 < bestD2) { bestD2 = d2; bestIdx = j; }
      }
      if (bestIdx >= 0) {
        used[bestIdx] = 1;
        const p = prev[bestIdx];
        p.tx = tx; p.tz = tz; p.tyaw = tyaw;
        next[i] = p;
      } else {
        next[i] = { kind, colIdx, x: tx, z: tz, yaw: tyaw, tx, tz, tyaw };
      }
    }
    C.guestCars = next;
  }

  function renderGuestCars(b, dt) {
    const carsMgr = b.game && b.game.world && b.game.world.cars;
    if (!carsMgr || !carsMgr.meshes) return;
    const city = b.game.city;
    const N = city.N;
    const half = N / 2;
    const palette = (b.THREE && b.THREE.Rm) || [];
    const counts = new Array(carsMgr.meshes.length).fill(0);
    const lerp = Math.min(1, dt * 8.5);
    const m = carsMgr.tmp ? carsMgr.tmp.m : new b.THREE.Matrix4();
    const arr = m.elements;

    const night = b.game.world.atmo ? b.game.world.atmo.night : 0;
    const showPools = !!(carsMgr.pools && carsMgr.poolMat && carsMgr.poolLocal && carsMgr.pm && night > 0.12);
    let poolCount = 0;

    for (let i = 0; i < C.guestCars.length; i++) {
      const c = C.guestCars[i];
      c.x += (c.tx - c.x) * lerp;
      c.z += (c.tz - c.z) * lerp;
      let dy = c.tyaw - c.yaw;
      while (dy > Math.PI) dy -= Math.PI * 2;
      while (dy < -Math.PI) dy += Math.PI * 2;
      c.yaw += dy * lerp;

      const mesh = carsMgr.meshes[c.kind];
      if (!mesh) continue;
      const idx = counts[c.kind];
      if (idx >= mesh.instanceMatrix.count) continue;
      counts[c.kind] = idx + 1;

      const gx = Math.max(0.5, Math.min(N - 0.5, c.x + half));
      const gz = Math.max(0.5, Math.min(N - 0.5, c.z + half));
      let y = city.heightAt(gx, gz);
      const tIdx = Math.floor(gz) * N + Math.floor(gx);
      if (city.S.road[tIdx] > 0) {
        if (city.S.terr[tIdx] === 1) y = Math.max(y, 0.5);
        y += 0.006;
      }

      const sy = Math.sin(c.yaw), cy = Math.cos(c.yaw);
      arr[0] = sy;  arr[4] = 0; arr[8]  = -cy; arr[12] = c.x;
      arr[1] = 0;   arr[5] = 1; arr[9]  = 0;   arr[13] = y;
      arr[2] = cy;  arr[6] = 0; arr[10] = sy;  arr[14] = c.z;
      arr[3] = 0;   arr[7] = 0; arr[11] = 0;   arr[15] = 1;
      mesh.setMatrixAt(idx, m);
      if (mesh.instanceColor && palette.length) {
        mesh.setColorAt(idx, palette[c.colIdx % palette.length]);
      }
      if (showPools && poolCount < carsMgr.pools.instanceMatrix.count) {
        carsMgr.pm.multiplyMatrices(m, carsMgr.poolLocal);
        carsMgr.pools.setMatrixAt(poolCount++, carsMgr.pm);
      }
    }

    for (let k = 0; k < carsMgr.meshes.length; k++) {
      const mesh = carsMgr.meshes[k];
      if (!mesh) continue;
      mesh.count = counts[k];
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    if (carsMgr.pools) {
      carsMgr.pools.count = showPools ? poolCount : 0;
      if (showPools) {
        carsMgr.pools.instanceMatrix.needsUpdate = true;
        carsMgr.poolMat.opacity = Math.min(0.62, (night - 0.12) * 0.75);
      } else if (carsMgr.poolMat) {
        carsMgr.poolMat.opacity = 0;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Native Gzipped City Export / Import
  // ---------------------------------------------------------------------------
  async function exportPackedCity(game) {
    const api = window.__Q4_COOP_API;
    if (!api || !api.packCity || !game || !game.city) return null;
    const packed = await api.packCity(game.city.S);
    if (typeof packed === 'string') return { fmt: 'str', data: packed };
    return { fmt: 'bin', data: bufToBase64(packed) };
  }

  async function unpackAndLoadCity(fmt, dataStr) {
    const api = window.__Q4_COOP_API;
    if (!api || !api.unpackCity) return;
    const raw = fmt === 'str' ? dataStr : base64ToBuf(dataStr);
    const cityState = await api.unpackCity(raw);
    if (!cityState) {
      notify('Failed to unpack host city');
      return;
    }

    if (typeof window.__Q4_MENU_RESOLVE === 'function') {
      C.panelOpen = false;
      renderModal();
      window.__Q4_MENU_RESOLVE({ kind: 'coop', cityState });
      return;
    }

    const b = bridge();
    if (b && b.game && b.game.city) {
      if (b.game.city.N === cityState.N) {
        applyFullCityStateInPlace(b.game, cityState);
        notify('City reconciled with Host!');
        C.panelOpen = false;
        renderModal();
      } else {
        C.error = `Host map is ${cityState.N}×${cityState.N}, your current map is ${b.game.city.N}×${b.game.city.N}. Return to Main Menu and click Join Co-op.`;
        C.panelOpen = true;
        renderModal();
      }
    }
  }

  function applyFullCityStateInPlace(game, snap) {
    const b = bridge();
    if (!b || !game || !game.city) return;
    const city = game.city;
    const S = city.S;
    C.applyingRemote = true;
    try {
      for (const bld of [...S.blds]) city.removeBuilding(bld);

      const O4 = b.O4;
      const roadTiles = [];
      const treeTiles = [];
      const waterTiles = [];
      const heightMap = new Map();

      for (const k of O4) {
        const src = snap[k];
        if (!src || !S[k]) continue;
        if (k === 'height') {
          for (let i = 0; i < src.length; i++) {
            if (Math.abs(S.height[i] - src[i]) > 0.0005) heightMap.set(i, src[i]);
          }
          continue;
        }
        const dst = S[k];
        for (let i = 0; i < src.length; i++) {
          const prev = dst[i], next = src[i];
          if (prev !== next) {
            dst[i] = next;
            if (k === 'road' || k === 'rdir' || k === 'tram' || k === 'rb' || k === 'ix') roadTiles.push(i);
            else if (k === 'terr') {
              if (prev === 2 || next === 2) treeTiles.push(i);
              if (prev === 1 || next === 1) waterTiles.push(i);
            }
          }
        }
      }

      if (heightMap.size) {
        for (const t of city.setHeights(heightMap)) {
          if (S.road[t]) roadTiles.push(t);
        }
      }

      S.blds = [];
      city.bmap.clear();
      S.tb.fill(-1);
      for (const r of snap.blds || []) {
        const copy = { ...r };
        S.blds.push(copy);
        city.bmap.set(copy.id, copy);
        for (const idx of city.fp(copy)) S.tb[idx] = copy.id;
        city.emit({ t: 'bld', b: copy, kind: 'add' });
      }

      S.ways = snap.ways || [];
      S.lines = snap.lines || [];
      S.dists = snap.dists || [];
      S.money = snap.money;
      S.day = snap.day;
      S.tod = snap.tod;
      if (snap.name) S.name = snap.name;

      city.wayVer++;
      city.distVer++;
      city.waterVer++;
      if (city.syncSpec) city.syncSpec();
      if (treeTiles.length) city.emit({ t: 'trees', tiles: treeTiles });
      if (waterTiles.length) city.emit({ t: 'water', tiles: waterTiles });
      const allRoads = [];
      for (let i = 0; i < S.road.length; i++) if (S.road[i]) allRoads.push(i);
      city.emit({ t: 'roads', tiles: roadTiles.length ? roadTiles : allRoads });
      city.emit({ t: 'rails' });
      city.emit({ t: 'lines' });
      city.emit({ t: 'districts' });
      city.emit({ t: 'transit' });
      city.emit({ t: 'zones' });
      if (game.hud && game.hud.onDay) game.hud.onDay();
    } finally {
      C.applyingRemote = false;
    }
  }

  // Sparse forward diff capture around game.act()
  window.__Q4_COOP_BEFORE_ACT = function (game) {
    if (C.applyingRemote || C.role === 'none' || C.status !== 'connected') return null;
    const b = bridge();
    if (!b || !game.city) return null;
    const S = game.city.S;
    const arr = {};
    for (const k of b.O4) arr[k] = S[k].slice();
    const blds = new Map();
    for (const bl of S.blds) blds.set(bl.id, { ...bl });
    return {
      arr,
      blds,
      ways: JSON.stringify(S.ways),
      lines: JSON.stringify(S.lines),
      dists: JSON.stringify(S.dists)
    };
  };

  window.__Q4_COOP_AFTER_ACT = function (game, label, snap) {
    if (!snap || C.applyingRemote || C.role === 'none' || C.status !== 'connected') return;
    const b = bridge();
    if (!b || !game.city) return;
    const S = game.city.S;
    const diffs = [];
    for (const k of b.O4) {
      const before = snap.arr[k];
      const after = S[k];
      const idxs = [];
      const vals = [];
      for (let i = 0; i < after.length; i++) {
        if (before[i] !== after[i]) {
          idxs.push(i);
          vals.push(k === 'height' ? q3(after[i]) : after[i]);
        }
      }
      if (idxs.length) diffs.push({ k, i: idxs, v: vals });
    }
    const added = [];
    const changed = [];
    const removed = [];
    const nowIds = new Set();
    for (const bl of S.blds) {
      nowIds.add(bl.id);
      const prev = snap.blds.get(bl.id);
      if (!prev) added.push({ ...bl });
      else if (prev.lvl !== bl.lvl || prev.rot !== bl.rot || prev.z !== bl.z) changed.push({ ...bl });
    }
    for (const [id] of snap.blds) {
      if (!nowIds.has(id)) removed.push(id);
    }
    const waysNow = JSON.stringify(S.ways);
    const linesNow = JSON.stringify(S.lines);
    const distsNow = JSON.stringify(S.dists);

    if (!diffs.length && !added.length && !removed.length && !changed.length &&
        waysNow === snap.ways && linesNow === snap.lines && distsNow === snap.dists) {
      return;
    }

    sendNet({
      t: 'cityDiff',
      from: C.myId,
      money: S.money,
      diffs,
      added,
      removed,
      changed,
      ways: waysNow !== snap.ways ? waysNow : null,
      lines: linesNow !== snap.lines ? linesNow : null,
      dists: distsNow !== snap.dists ? distsNow : null
    });
  };

  function applyCityDiff(game, msg) {
    if (!game || !game.city) return;
    const city = game.city;
    const S = city.S;
    C.applyingRemote = true;
    try {
      for (const id of msg.removed || []) {
        const bl = city.bmap.get(id);
        if (bl) city.removeBuilding(bl);
      }

      const touched = new Set();
      const roadTiles = new Set();
      const treeTiles = [];
      const waterTiles = [];
      const heightMap = new Map();
      let rails = false, plines = false, dists = false;

      for (const d of msg.diffs || []) {
        if (d.k === 'height') {
          for (let i = 0; i < d.i.length; i++) heightMap.set(d.i[i], d.v[i]);
          continue;
        }
        const arr = S[d.k];
        if (!arr) continue;
        for (let i = 0; i < d.i.length; i++) {
          const idx = d.i[i];
          const prev = arr[idx];
          const next = d.v[i];
          arr[idx] = next;
          touched.add(idx);
          if (d.k === 'road' || d.k === 'rdir' || d.k === 'tram' || d.k === 'rb' || d.k === 'ix') roadTiles.add(idx);
          else if (d.k === 'terr') {
            if (prev === 2 || next === 2) treeTiles.push(idx);
            if (prev === 1 || next === 1) waterTiles.push(idx);
          } else if (d.k === 'rail' || d.k === 'rlink') rails = true;
          else if (d.k === 'pline') plines = true;
          else if (d.k === 'dist') dists = true;
        }
      }

      if (heightMap.size) {
        for (const t of city.setHeights(heightMap)) {
          if (S.road[t]) roadTiles.add(t);
          if (S.rail[t]) rails = true;
        }
      }

      for (const idx of touched) {
        const bid = S.tb[idx];
        if (bid < 0) continue;
        const bl = city.bmap.get(bid);
        if (bl && (S.road[idx] || S.rail[idx] || S.terr[idx] === 1 || (bl.type === 'zone' && !S.zone[idx]))) {
          city.removeBuilding(bl);
        }
      }

      for (const r of msg.added || []) {
        const fp = city.fp(r);
        for (const idx of fp) {
          const bid = S.tb[idx];
          if (bid >= 0) {
            const old = city.bmap.get(bid);
            if (old) city.removeBuilding(old);
          }
        }
        const copy = { ...r };
        S.blds.push(copy);
        city.bmap.set(copy.id, copy);
        for (const idx of fp) S.tb[idx] = copy.id;
        city.emit({ t: 'bld', b: copy, kind: 'add' });
      }

      for (const ch of msg.changed || []) {
        const bl = city.bmap.get(ch.id);
        if (bl) {
          bl.lvl = ch.lvl; bl.rot = ch.rot; bl.z = ch.z;
          city.emit({ t: 'bld', b: bl, kind: 'change' });
        }
      }

      if (msg.lines != null) { S.lines = JSON.parse(msg.lines); city.emit({ t: 'transit' }); }
      if (msg.dists != null) { S.dists = JSON.parse(msg.dists); dists = true; }
      if (msg.ways != null) { S.ways = JSON.parse(msg.ways); city.wayVer++; }
      if (typeof msg.money === 'number' && !S.sandbox) S.money = msg.money;

      if (treeTiles.length) city.emit({ t: 'trees', tiles: treeTiles });
      if (waterTiles.length) { city.waterVer++; city.emit({ t: 'water', tiles: waterTiles }); }
      if (roadTiles.size || msg.ways != null) city.emit({ t: 'roads', tiles: [...roadTiles] });
      if (rails) city.emit({ t: 'rails' });
      if (plines) city.emit({ t: 'lines' });
      if (dists) { city.distVer++; city.syncSpec && city.syncSpec(); city.emit({ t: 'districts' }); }
      city.emit({ t: 'zones' });
      if (game.hud && game.hud.onDay) game.hud.onDay();
    } finally {
      C.applyingRemote = false;
    }
  }

  // ---------------------------------------------------------------------------
  // Hook Local Preview Holograms so we can stream exact build holograms & cursor
  // ---------------------------------------------------------------------------
  function ensurePreviewHooks(game) {
    if (!game || !game.world || !game.world.preview) return;
    const prev = game.world.preview;
    if (C.wrappedPreview === prev) return;
    C.wrappedPreview = prev;

    const origClear = prev.clear.bind(prev);
    const origShowTiles = prev.showTiles.bind(prev);
    const origShowGhost = prev.showGhost.bind(prev);

    prev.clear = function () {
      C.localPrev = null;
      return origClear();
    };

    prev.showTiles = function (tiles, col, badCol, badSet, opacity, curves, width, curveCol) {
      const compactTiles = [];
      if (Array.isArray(tiles)) {
        const cap = Math.min(tiles.length, 220);
        for (let i = 0; i < cap; i++) compactTiles.push([tiles[i][0], tiles[i][1]]);
      }
      let compactCurves = null;
      if (Array.isArray(curves) && curves.length) {
        compactCurves = curves.map((arr) => {
          const out = [];
          for (let i = 0; i < arr.length; i++) out.push(q2(arr[i]));
          return out;
        });
      }
      const prevGhost = C.localPrev && C.localPrev.g ? C.localPrev.g : null;
      C.localPrev = {
        tl: compactTiles,
        cv: compactCurves,
        w: width != null ? q2(width) : 0.3,
        op: opacity != null ? q2(opacity) : 0.45,
        g: prevGhost
      };
      return origShowTiles(tiles, col, badCol, badSet, opacity, curves, width, curveCol);
    };

    prev.showGhost = function (type, x, y, w, h, rot, ok, rad, extra) {
      if (!C.localPrev) C.localPrev = { tl: [], cv: null, w: 0.3, op: 0.45, g: null };
      C.localPrev.g = [type, x, y, w, h, rot, !!ok];
      return origShowGhost(type, x, y, w, h, rot, ok, rad, extra);
    };
  }

  // ---------------------------------------------------------------------------
  // Networking helpers
  // ---------------------------------------------------------------------------
  function sendChunked(conn, transferId, fmt, payloadStr) {
    const total = Math.max(1, Math.ceil(payloadStr.length / CHUNK_SIZE));
    for (let i = 0; i < total; i++) {
      const slice = payloadStr.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
      try {
        conn.send({
          t: 'cityChunk',
          id: transferId,
          fmt: i === 0 ? fmt : undefined,
          i,
          n: total,
          d: slice
        });
      } catch (_) {}
    }
  }

  function sendToAllGuests(packet, exceptId) {
    for (const [id, g] of C.guests.entries()) {
      if (id === exceptId) continue;
      if (g.conn && g.conn.open) {
        try { g.conn.send(packet); } catch (_) {}
      }
    }
  }

  function sendNet(packet) {
    if (C.role === 'host') {
      sendToAllGuests(packet, null);
    } else if (C.role === 'guest' && C.hostConn && C.hostConn.open) {
      try { C.hostConn.send(packet); } catch (_) {}
    }
  }

  window.__Q4_COOP_HORN = function () {
    if (C.role !== 'none' && C.status === 'connected') {
      sendNet({ t: 'horn', from: C.myId });
    }
  };

  // ---------------------------------------------------------------------------
  // PeerJS Connection Management
  // ---------------------------------------------------------------------------
  function clearJoinTimers() {
    if (C.joinTimer) { clearTimeout(C.joinTimer); C.joinTimer = null; }
    if (C.joinRetryTimer) { clearTimeout(C.joinRetryTimer); C.joinRetryTimer = null; }
  }

  function disposeRemotePreview(r, scene) {
    if (!r || !r.preview) return;
    try {
      r.preview.clear();
      if (scene) {
        if (r.preview.tiles) scene.remove(r.preview.tiles);
        if (r.preview.sel) scene.remove(r.preview.sel);
        if (r.preview.ghost) scene.remove(r.preview.ghost);
        if (r.preview.ring) scene.remove(r.preview.ring);
      }
    } catch (_) {}
    r.preview = null;
  }

  function clearRemoteAvatars() {
    const b = bridge();
    const scene = b && b.game && b.game.world ? b.game.world.scene : C.sceneRef;
    for (const r of C.remotes.values()) {
      if (scene) {
        if (r.group) scene.remove(r.group);
        if (r.carMesh) scene.remove(r.carMesh);
      }
      disposeRemotePreview(r, scene);
      if (r.labelEl && r.labelEl.parentNode) r.labelEl.parentNode.removeChild(r.labelEl);
      if (r.prevLabelEl && r.prevLabelEl.parentNode) r.prevLabelEl.parentNode.removeChild(r.prevLabelEl);
    }
    C.remotes.clear();
  }

  function cleanupPeer() {
    C.sessionGen++;
    clearJoinTimers();
    for (const g of C.guests.values()) {
      try { g.conn.close(); } catch (_) {}
    }
    C.guests.clear();
    if (C.hostConn) {
      try { C.hostConn.close(); } catch (_) {}
      C.hostConn = null;
    }
    if (C.peer) {
      try { C.peer.destroy(); } catch (_) {}
      C.peer = null;
    }
    C.chunkBufs.clear();
    clearRemoteAvatars();
    C.peerCount = 0;
    C.wasInStreet = false;
    C.guestReadySent = false;
    C.pendingDiffs = [];
    C.guestCars = [];
    C.lastSentKey = '';
    C.lastPrevKey = '';
    C.lastSelKey = '';
    C.lastSpeed = -1;
    C.econHashes = {};
    C.lastHStateKey = '';
    C.lastChatSig = '';
    C.lastEvSig = '';
    window.__Q4_COOP_ACTIVE = false;
    window.__Q4_COOP_ROLE = 'none';
    window.__Q4_COOP_GUEST_TRAFFIC = false;
  }

  // ---------------------------------------------------------------------------
  // Economy, Policies, Speed, Inspect & Resident Feed Sync Helpers
  // ---------------------------------------------------------------------------
  const ECON_KEYS = ['tax', 'sb', 'pol', 'fare', 'loans', 'debt', 'dists', 'lines', 'name'];

  function snapshotEconHashes(game) {
    const out = {};
    if (!game || !game.city) return out;
    const S = game.city.S;
    for (const k of ECON_KEYS) {
      out[k] = JSON.stringify(S[k] === undefined ? null : S[k]);
    }
    return out;
  }

  function applyEconPatch(game, d) {
    if (!game || !game.city || !d) return;
    const city = game.city;
    const S = city.S;
    C.applyingRemote = true;
    try {
      let touchedFunds = false, touchedDist = false, touchedTransit = false;
      for (const k of ECON_KEYS) {
        if (!(k in d)) continue;
        S[k] = d[k] === null ? undefined : d[k];
        if (k === 'tax' || k === 'sb' || k === 'pol' || k === 'fare' || k === 'loans' || k === 'debt') touchedFunds = true;
        if (k === 'dists') touchedDist = true;
        if (k === 'lines') touchedTransit = true;
      }
      if (typeof d.money === 'number' && !S.sandbox) S.money = d.money;
      if (touchedFunds && city.touchFunds) city.touchFunds();
      if (touchedDist) { city.distVer++; city.syncSpec && city.syncSpec(); city.emit({ t: 'districts' }); }
      if (touchedTransit) city.emit({ t: 'transit' });
      C.econHashes = snapshotEconHashes(game);
      if (game.hud) {
        game.hud.onDay && game.hud.onDay();
        game.hud.stalePanels && game.hud.stalePanels();
      }
    } finally {
      C.applyingRemote = false;
    }
  }

  function applyHostState(game, msg) {
    if (!game || !game.city) return;
    const city = game.city;
    const S = city.S;
    if (typeof msg.money === 'number' && !S.sandbox) S.money = msg.money;
    if (typeof msg.day === 'number') S.day = msg.day;
    if (typeof msg.tod === 'number') S.tod = msg.tod;
    if (msg.ledger) S.ledger = msg.ledger;
    if (msg.ev !== undefined) S.ev = msg.ev;
    if (Array.isArray(msg.chat) && msg.chat.length && city.chat && Array.isArray(city.chat.feed)) {
      const feed = city.chat.feed;
      // Prepend/sync resident feed items cleanly (newest first in Q4 City)
      const existing = new Set(feed.map((p) => `${p.day}|${p.w}|${p.t}`));
      const toAdd = [];
      for (const item of msg.chat) {
        const sig = `${item.day}|${item.w}|${item.t}`;
        if (!existing.has(sig)) toAdd.push(item);
      }
      if (toAdd.length) {
        feed.unshift(...toAdd);
        if (feed.length > 60) feed.length = 60;
      }
    }
    if (game.hud) {
      game.hud.onDay && game.hud.onDay();
      if (game.hud.panel === 'feed' || game.hud.panel === 'budget' || game.hud.panel === 'events') {
        game.hud.stalePanels && game.hud.stalePanels();
      }
    }
  }

  function applyRemoteSpeed(game, v) {
    if (!game || typeof v !== 'number') return;
    C.lastSpeed = v;
    if (game.speed !== v && game.setSpeed) {
      game.setSpeed(v);
    }
  }

  function applyRemoteSelection(peerId, msg) {
    const b = bridge();
    if (!b || !b.game || !b.game.world || !b.Preview) return;
    const r = ensureRemoteRecord(b, peerId, msg.callsign || peerId, msg.color || PEER_COLORS[0]);
    const city = b.game.city;
    const scene = b.game.world.scene;
    if (!r.preview) r.preview = new b.Preview(city, scene);

    if (!msg.b) {
      r.preview.select(null);
      if (r.selAnchor) {
        r.selAnchor = null;
        if (!r.prevAnchor) r.prevLabelEl.style.display = 'none';
      }
      return;
    }

    const [bx, by, bw, bh, bname] = msg.b;
    if (r.preview.sel && r.preview.sel.material && r.preview.sel.material.color) {
      r.preview.sel.material.color.setHex(r.color);
    }
    r.preview.select({ x: bx, y: by, w: bw, h: bh });
    const N = city.N;
    const ax = bx + bw / 2 - N / 2;
    const az = by + bh / 2 - N / 2;
    const ay = city.heightAt(bx + bw / 2, by + bh / 2) + 0.9;
    r.selAnchor = { x: ax, y: ay, z: az };
    r.prevLabelEl.textContent = `${r.callsign} · Inspecting ${bname || 'Building'}`;
  }

  function disconnect(silent) {
    const was = C.role !== 'none';
    cleanupPeer();
    C.role = 'none';
    C.status = 'idle';
    C.pin = '';
    C.error = '';
    C.myId = 'host';
    if (was && !silent) notify('Co-op disconnected');
    renderModal();
  }

  function attachGuest(conn) {
    const idx = C.nextGuestNum++;
    const peerId = 'p' + idx;
    const color = PEER_COLORS[(idx - 1) % PEER_COLORS.length];
    const defaultName = 'Player ' + (idx + 1);
    let welcomed = false;

    const finishWelcome = async () => {
      if (welcomed) return;
      welcomed = true;
      C.guests.set(peerId, { conn, callsign: defaultName, color, snapVer: -1 });
      C.peerCount = C.guests.size;
      C.status = 'connected';
      syncCoopFlag();
      const b = bridge();
      try {
        conn.send({
          t: 'welcome',
          peerId,
          callsign: defaultName,
          color,
          hostName: C.myCallsign,
          hostColor: C.myColor,
          speed: b && b.game ? b.game.speed : 1
        });
        if (b && b.game && b.game.city) {
          const gRec = C.guests.get(peerId);
          if (gRec) gRec.snapVer = b.game.version;
          const packed = await exportPackedCity(b.game);
          if (packed && conn.open) {
            sendChunked(conn, 'init-' + Date.now(), packed.fmt, packed.data);
          }
        }
      } catch (_) {}
      notify(`${defaultName} joined Co-op! (PIN ${C.pin})`);
      renderModal();
    };

    conn.on('open', finishWelcome);
    if (conn.open) finishWelcome();

    conn.on('data', (msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (!welcomed) finishWelcome();
      const g = C.guests.get(peerId);
      const name = g ? g.callsign : defaultName;
      const b = bridge();

      if (msg.t === 'hello' && msg.name) {
        const clean = String(msg.name).trim().slice(0, 18) || defaultName;
        if (g) g.callsign = clean;
        const r = C.remotes.get(peerId);
        if (r) {
          r.callsign = clean;
          r.labelEl.textContent = clean;
          r.prevLabelEl.textContent = clean;
        }
        sendToAllGuests({ t: 'peerName', peerId, name: clean, color }, peerId);
        notify(`${clean} is connected!`);
        renderModal();
      } else if (msg.t === 'peer' && msg.p) {
        const p = { ...msg.p, id: peerId, callsign: name, color };
        upsertRemote(peerId, p);
        sendToAllGuests({ t: 'peer', peerId, p }, peerId);
      } else if (msg.t === 'peerHide') {
        hideRemote(peerId);
        sendToAllGuests({ t: 'peerHide', peerId }, peerId);
      } else if (msg.t === 'prev') {
        const pkt = { ...msg, peerId, callsign: name, color };
        applyRemotePreview(peerId, pkt);
        sendToAllGuests(pkt, peerId);
      } else if (msg.t === 'sel') {
        const pkt = { ...msg, peerId, callsign: name, color };
        applyRemoteSelection(peerId, pkt);
        sendToAllGuests(pkt, peerId);
      } else if (msg.t === 'spd') {
        if (b && b.game) applyRemoteSpeed(b.game, msg.v);
        sendToAllGuests(msg, peerId);
      } else if (msg.t === 'econ') {
        if (b && b.game) applyEconPatch(b.game, msg.d);
        sendToAllGuests(msg, peerId);
      } else if (msg.t === 'guestReady' || msg.t === 'reqSync') {
        if (b && b.game && b.game.city) {
          try { conn.send({ t: 'spd', v: b.game.speed }); } catch (_) {}
          if (msg.t === 'reqSync' || !g || g.snapVer !== b.game.version) {
            if (g) g.snapVer = b.game.version;
            exportPackedCity(b.game).then((packed) => {
              if (packed && conn.open) {
                sendChunked(conn, 'rec-' + Date.now(), packed.fmt, packed.data);
              }
            });
          }
        }
      } else if (msg.t === 'cityDiff') {
        if (b && b.game) applyCityDiff(b.game, msg);
        sendToAllGuests(msg, peerId);
      } else if (msg.t === 'horn') {
        window.__Q4_STREET_PLAY_HORN?.();
        sendToAllGuests(msg, peerId);
      }
    });

    const drop = () => {
      if (!C.guests.has(peerId) && !C.remotes.has(peerId)) return;
      const g = C.guests.get(peerId);
      const leftName = g ? g.callsign : defaultName;
      C.guests.delete(peerId);
      removeRemote(peerId);
      C.peerCount = C.guests.size;
      if (C.role === 'host') C.status = C.guests.size > 0 ? 'connected' : 'hosting';
      syncCoopFlag();
      sendToAllGuests({ t: 'peerLeft', peerId }, null);
      notify(`${leftName} left Co-op`);
      renderModal();
    };
    conn.on('close', drop);
    conn.on('error', drop);
  }

  function startHost(requestedPin, attempt) {
    attempt = attempt || 0;
    if (!isInGame()) {
      C.error = 'Open or create a city first before hosting';
      renderModal();
      return;
    }
    cleanupPeer();
    const PeerCls = window.Peer;
    if (!PeerCls) {
      C.status = 'error';
      C.error = 'PeerJS library not loaded';
      renderModal();
      return;
    }
    const chosenName = (C.nameInput || '').trim().slice(0, 18) || 'Host';
    saveName(chosenName);
    const pin = /^\d{4}$/.test(String(requestedPin || '')) ? String(requestedPin) : randomPin();
    C.role = 'host';
    C.status = 'connecting';
    C.pin = pin;
    C.error = '';
    C.myId = 'host';
    C.myCallsign = chosenName;
    C.myColor = HOST_COLOR;
    renderModal();

    const gen = C.sessionGen;
    loadIceServers().then((iceServers) => {
      if (gen !== C.sessionGen || C.role !== 'host') return;
      let inst;
      try {
        inst = new PeerCls(PIN_PREFIX + pin, peerOptions(iceServers));
      } catch (err) {
        C.status = 'error';
        C.error = 'WebRTC unavailable: ' + (err?.message || 'check connection');
        renderModal();
        return;
      }
      C.peer = inst;
      inst.on('disconnected', () => { if (C.peer === inst) { try { inst.reconnect(); } catch (_) {} } });
      inst.on('open', () => {
        if (C.peer !== inst) return;
        C.status = C.guests.size > 0 ? 'connected' : 'hosting';
        C.error = '';
        notify(`Hosting Co-op as ${chosenName} · PIN ${pin}`);
        renderModal();
      });
      inst.on('connection', (conn) => {
        if (C.peer !== inst) return;
        attachGuest(conn);
      });
      inst.on('error', (err) => {
        if (C.peer !== inst) return;
        if (err?.type === 'unavailable-id' && attempt < 6 && !requestedPin) {
          startHost('', attempt + 1);
          return;
        }
        C.status = 'error';
        C.error = err?.type === 'unavailable-id'
          ? `PIN ${pin} is already in use · Try hosting again`
          : 'PeerJS error: ' + (err?.type || err?.message || 'network unavailable');
        renderModal();
      });
    });
  }

  function startJoin(pinInput) {
    const pin = String(pinInput !== undefined ? pinInput : C.joinInput).replace(/\D/g, '').slice(0, 4);
    if (pin.length !== 4) {
      C.error = 'Enter a 4-digit PIN code';
      renderModal();
      return;
    }
    const chosenName = (C.nameInput || '').trim().slice(0, 18) || 'Guest';
    saveName(chosenName);
    cleanupPeer();
    C.joinInput = pin;
    C.pin = pin;
    C.myCallsign = chosenName;
    C.role = 'guest';
    C.status = 'connecting';
    C.error = '';
    C.joinAttempt = 0;
    renderModal();
    attemptJoin(pin);
  }

  function failJoin(pin, attempt, msg) {
    clearJoinTimers();
    try { C.peer && C.peer.destroy(); } catch (_) {}
    if (attempt < JOIN_ATTEMPTS) {
      C.joinRetryTimer = setTimeout(() => {
        if (C.role !== 'guest' || C.status !== 'connecting') return;
        attemptJoin(pin);
      }, 900);
      renderModal();
      return;
    }
    cleanupPeer();
    C.role = 'none';
    C.status = 'error';
    C.error = msg;
    renderModal();
  }

  function attemptJoin(pin) {
    clearJoinTimers();
    const PeerCls = window.Peer;
    if (!PeerCls) {
      C.status = 'error';
      C.error = 'PeerJS library not loaded';
      C.role = 'none';
      renderModal();
      return;
    }
    const attempt = ++C.joinAttempt;
    const gen = C.sessionGen;
    loadIceServers().then((iceServers) => {
      if (gen !== C.sessionGen || C.role !== 'guest' || C.status !== 'connecting') return;
      let inst;
      try {
        inst = new PeerCls(undefined, peerOptions(iceServers));
      } catch (err) {
        C.status = 'error';
        C.error = 'WebRTC unavailable: ' + (err?.message || 'check connection');
        C.role = 'none';
        renderModal();
        return;
      }
      C.peer = inst;
      C.joinTimer = setTimeout(() => {
        if (C.peer !== inst || C.status !== 'connecting') return;
        failJoin(pin, attempt, `Could not connect to PIN ${pin} · Check code with host and ensure both players are online`);
      }, JOIN_ATTEMPT_MS);

      inst.on('disconnected', () => { if (C.peer === inst) { try { inst.reconnect(); } catch (_) {} } });
      inst.on('open', () => {
        if (C.peer !== inst || C.status !== 'connecting') return;
        const conn = inst.connect(PIN_PREFIX + pin, { reliable: true });
        C.hostConn = conn;

        conn.on('data', (msg) => {
          if (!msg || typeof msg !== 'object') return;
          const b = bridge();
          if (msg.t === 'welcome') {
            clearJoinTimers();
            C.myId = msg.peerId || 'p1';
            C.myColor = msg.color || PEER_COLORS[0];
            C.status = 'connected';
            C.error = '';
            C.peerCount = 1;
            syncCoopFlag();
            try { conn.send({ t: 'hello', name: C.myCallsign }); } catch (_) {}
            if (b && b.game && typeof msg.speed === 'number' && b.game.setSpeed) {
              b.game.setSpeed(msg.speed);
            }
            renderModal();
          } else if (msg.t === 'cityChunk') {
            let entry = C.chunkBufs.get(msg.id);
            if (!entry) {
              entry = { fmt: msg.fmt || 'bin', parts: new Array(msg.n), got: 0, total: msg.n };
              C.chunkBufs.set(msg.id, entry);
            } else if (msg.fmt) {
              entry.fmt = msg.fmt;
            }
            if (entry.parts[msg.i] === undefined) {
              entry.parts[msg.i] = msg.d;
              entry.got++;
            }
            if (entry.got === entry.total) {
              C.chunkBufs.delete(msg.id);
              const fullStr = entry.parts.join('');
              unpackAndLoadCity(entry.fmt, fullStr);
            }
          } else if (msg.t === 'cityDiff') {
            if (b && b.game && b.game.city) applyCityDiff(b.game, msg);
            else C.pendingDiffs.push(msg);
          } else if (msg.t === 'cars') {
            applyGuestCarSnapshot(msg.b);
          } else if (msg.t === 'spd' || msg.t === 'speed') {
            if (b && b.game) applyRemoteSpeed(b.game, msg.v);
          } else if (msg.t === 'econ') {
            if (b && b.game) applyEconPatch(b.game, msg.d);
          } else if (msg.t === 'hstate') {
            if (b && b.game) applyHostState(b.game, msg);
          } else if (msg.t === 'sel' && msg.peerId !== C.myId) {
            applyRemoteSelection(msg.peerId || 'host', msg);
          } else if (msg.t === 'peerName') {
            const r = C.remotes.get(msg.peerId);
            if (r && msg.name) {
              r.callsign = msg.name;
              r.labelEl.textContent = msg.name;
              r.prevLabelEl.textContent = msg.name;
            }
          } else if (msg.t === 'peer' && msg.p && msg.peerId !== C.myId) {
            upsertRemote(msg.peerId || 'host', msg.p);
            C.peerCount = Math.max(1, C.remotes.size);
          } else if (msg.t === 'peerHide') {
            hideRemote(msg.peerId || 'host');
          } else if (msg.t === 'prev' && msg.peerId !== C.myId) {
            applyRemotePreview(msg.peerId || 'host', msg);
          } else if (msg.t === 'peerLeft') {
            removeRemote(msg.peerId);
            C.peerCount = Math.max(1, C.remotes.size);
            renderModal();
          } else if (msg.t === 'horn') {
            window.__Q4_STREET_PLAY_HORN?.();
          }
        });

        const lostHost = () => {
          if (C.hostConn !== conn) return;
          if (C.status === 'connected') {
            clearJoinTimers();
            cleanupPeer();
            C.role = 'none';
            C.status = 'idle';
            notify('Host disconnected from Co-op');
            renderModal();
            return;
          }
          if (C.peer !== inst) return;
          try { conn.close(); } catch (_) {}
          failJoin(pin, attempt, `Could not connect to PIN ${pin} · Direct link failed`);
        };
        conn.on('close', lostHost);
        conn.on('error', (err) => {
          if (err?.type === 'peer-unavailable') failJoin(pin, attempt, `No host found at PIN ${pin}`);
          else lostHost();
        });
      });

      inst.on('error', (err) => {
        if (C.peer !== inst || C.status !== 'connecting') return;
        const type = err?.type || '';
        failJoin(pin, attempt, type === 'peer-unavailable' ? `No host found at PIN ${pin}` : 'Connection failed: ' + (type || err?.message || 'network error'));
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Remote 3D Avatars + Live Build Holograms & Editing Cursors
  // ---------------------------------------------------------------------------
  function hexCss(num) {
    return '#' + (num & 0xffffff).toString(16).padStart(6, '0');
  }

  function makeBox(T, w, h, d, hex, yOff) {
    const sn = new T.SN();
    sn.box(0, yOff || 0, 0, w, h, d, { c: hex });
    const m = new T.Mesh(T.iP(sn.finish()), new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.72, metalness: 0.05 }));
    m.castShadow = true;
    m.receiveShadow = true;
    return m;
  }

  function ensureRemoteRecord(b, peerId, callsign, colorNum) {
    let r = C.remotes.get(peerId);
    if (r) {
      if (callsign && r.callsign !== callsign) {
        r.callsign = callsign;
        r.labelEl.textContent = callsign;
      }
      return r;
    }
    const T = b.THREE;
    const scene = b.game.world.scene;
    C.sceneRef = scene;
    const colHex = hexCss(colorNum);

    const g = new T.Group();
    const legL = new T.Group(); legL.position.set(-0.028, 0.095, 0);
    legL.add(makeBox(T, 0.036, 0.095, 0.04, '#1e293b', -0.048));
    const legR = new T.Group(); legR.position.set(0.028, 0.095, 0);
    legR.add(makeBox(T, 0.036, 0.095, 0.04, '#1e293b', -0.048));
    const body = new T.Group();
    body.add(makeBox(T, 0.092, 0.105, 0.054, colHex, 0.148));
    body.add(makeBox(T, 0.068, 0.068, 0.068, '#f3c6a5', 0.236));
    body.add(makeBox(T, 0.074, 0.026, 0.074, colHex, 0.268));
    const armL = new T.Group(); armL.position.set(-0.062, 0.19, 0);
    armL.add(makeBox(T, 0.03, 0.09, 0.032, colHex, -0.042));
    const armR = new T.Group(); armR.position.set(0.062, 0.19, 0);
    armR.add(makeBox(T, 0.03, 0.09, 0.032, colHex, -0.042));
    body.add(armL, armR);
    g.add(legL, legR, body);
    g.scale.setScalar(0.4);
    g.visible = false;
    scene.add(g);

    const lbl = document.createElement('div');
    lbl.className = 'q4-coop-tag';
    lbl.style.borderColor = colHex;
    lbl.style.color = colHex;
    lbl.textContent = callsign;
    document.body.appendChild(lbl);

    const prevLbl = document.createElement('div');
    prevLbl.className = 'q4-coop-tag';
    prevLbl.style.borderColor = colHex;
    prevLbl.style.color = colHex;
    prevLbl.textContent = callsign;
    document.body.appendChild(prevLbl);

    r = {
      peerId, callsign, color: colorNum,
      group: g,
      parts: { legL, legR, armL, armR, body },
      carMesh: null,
      carKind: -1,
      carColor: -1,
      labelEl: lbl,
      preview: null,
      prevLabelEl: prevLbl,
      prevAnchor: null,
      visible: false,
      cur: { x: 0, y: 0, z: 0, yaw: 0 },
      target: null
    };
    C.remotes.set(peerId, r);
    return r;
  }

  function applyRemotePreview(peerId, msg) {
    const b = bridge();
    if (!b || !b.game || !b.game.world || !b.Preview) return;
    const r = ensureRemoteRecord(b, peerId, msg.callsign || peerId, msg.color || PEER_COLORS[0]);
    const city = b.game.city;
    const scene = b.game.world.scene;

    if (!r.preview) {
      r.preview = new b.Preview(city, scene);
    }

    const p = msg.p;
    if (!p && !msg.h) {
      r.preview.clear();
      r.prevAnchor = null;
      r.prevLabelEl.style.display = 'none';
      return;
    }

    const colHex = hexCss(r.color);
    const N = city.N;
    let ax = null, az = null;

    r.preview.clear();
    if (p && ((p.tl && p.tl.length) || (p.cv && p.cv.length))) {
      r.preview.showTiles(p.tl || [], colHex, '#ff6b6b', undefined, Math.min(0.5, p.op || 0.42), p.cv || undefined, p.w || 0.3, colHex);
      if (p.tl && p.tl.length) {
        const mid = p.tl[Math.floor(p.tl.length / 2)];
        ax = mid[0] + 0.5 - N / 2;
        az = mid[1] + 0.5 - N / 2;
      } else if (p.cv && p.cv.length && p.cv[0].length >= 2) {
        const c0 = p.cv[0];
        const mi = Math.floor(c0.length / 4) * 2;
        ax = c0[mi] - N / 2;
        az = c0[mi + 1] - N / 2;
      }
    } else if (msg.h) {
      // Hovering without dragging: draw editing cursor tile hologram
      r.preview.showTiles([msg.h], colHex, '#ff6b6b', undefined, 0.38);
      ax = msg.h[0] + 0.5 - N / 2;
      az = msg.h[1] + 0.5 - N / 2;
    }

    if (p && p.g) {
      try {
        const [type, gx, gy, gw, gh, rot, ok] = p.g;
        r.preview.showGhost(type, gx, gy, gw, gh, rot, ok);
        ax = gx + (gw || 1) / 2 - N / 2;
        az = gy + (gh || 1) / 2 - N / 2;
      } catch (_) {}
    }

    if (ax !== null && az !== null) {
      const ay = city.heightAt(ax + N / 2, az + N / 2) + 0.65;
      r.prevAnchor = { x: ax, y: ay, z: az };
      const toolTag = msg.tl ? ` · ${msg.tl}` : '';
      r.prevLabelEl.textContent = r.callsign + toolTag;
    } else {
      r.prevAnchor = null;
      r.prevLabelEl.style.display = 'none';
    }
  }

  function ensureRemoteCar(b, r, kind, colorHex) {
    if (r.carMesh && r.carKind === kind && r.carColor === colorHex) return;
    const scene = b.game.world.scene;
    if (r.carMesh) { scene.remove(r.carMesh); r.carMesh = null; }
    const T = b.THREE;
    const grp = new T.Group();
    const src = b.game.world.cars && b.game.world.cars.meshes && b.game.world.cars.meshes[kind];
    if (src && src.geometry && src.material) {
      const mat = src.material.clone();
      mat.color = new T.Color(colorHex);
      const m = new T.Mesh(src.geometry, mat);
      m.castShadow = true; m.receiveShadow = true;
      m.rotation.y = -Math.PI / 2;
      grp.add(m);
    } else {
      grp.add(makeBox(T, 0.3, 0.16, 0.56, hexCss(colorHex), 0.11));
    }
    scene.add(grp);
    r.carMesh = grp;
    r.carKind = kind;
    r.carColor = colorHex;
  }

  function upsertRemote(peerId, p) {
    const b = bridge();
    if (!b || !b.game || !b.game.world) return;
    const r = ensureRemoteRecord(b, peerId, p.callsign || peerId, p.color || PEER_COLORS[0]);
    if (!r.visible) {
      r.cur.x = p.x; r.cur.y = p.y; r.cur.z = p.z; r.cur.yaw = p.yaw || 0;
    }
    r.visible = true;
    r.target = p;
  }

  function hideRemote(peerId) {
    const r = C.remotes.get(peerId);
    if (!r) return;
    r.visible = false;
    r.group.visible = false;
    if (r.carMesh) r.carMesh.visible = false;
    r.labelEl.style.display = 'none';
  }

  function removeRemote(peerId) {
    const r = C.remotes.get(peerId);
    if (!r) return;
    const b = bridge();
    const scene = b && b.game && b.game.world ? b.game.world.scene : C.sceneRef;
    if (scene) {
      if (r.group) scene.remove(r.group);
      if (r.carMesh) scene.remove(r.carMesh);
    }
    disposeRemotePreview(r, scene);
    if (r.labelEl && r.labelEl.parentNode) r.labelEl.parentNode.removeChild(r.labelEl);
    if (r.prevLabelEl && r.prevLabelEl.parentNode) r.prevLabelEl.parentNode.removeChild(r.prevLabelEl);
    C.remotes.delete(peerId);
  }

  // ---------------------------------------------------------------------------
  // Per-Frame Co-op Tick
  // ---------------------------------------------------------------------------
  window.__Q4_COOP_TICK = function (dt) {
    const b = bridge();
    if (!b) return;
    if (!C.uiReady) initUI();

    ensurePreviewHooks(b.game);
    updateButtonPlacement();
    syncCoopFlag();

    if (C.role === 'none' || C.status !== 'connected') return;

    // 0. Guest finished loading city -> flush queued diffs & trigger Host reconciliation!
    if (C.role === 'guest' && !C.guestReadySent && isInGame()) {
      C.guestReadySent = true;
      if (C.pendingDiffs.length) {
        for (const d of C.pendingDiffs) applyCityDiff(b.game, d);
        C.pendingDiffs = [];
      }
      if (C.hostConn && C.hostConn.open) {
        try { C.hostConn.send({ t: 'guestReady' }); } catch (_) {}
      }
    }

    // 1. Bi-directional Game Speed sync (immediate, ~18 bytes!)
    if (C.lastSpeed === -1) {
      C.lastSpeed = b.game.speed;
      C.econHashes = snapshotEconHashes(b.game);
    } else if (b.game.speed !== C.lastSpeed) {
      C.lastSpeed = b.game.speed;
      sendNet({ t: 'spd', v: b.game.speed });
    }

    // 1b. Bi-directional Economy, Policies, Taxes, Funding, Loans, Districts & Lines sync (0 bytes when idle!)
    C.econAccum += dt;
    if (C.econAccum >= 0.45 && !C.applyingRemote) {
      C.econAccum = 0;
      const nowH = snapshotEconHashes(b.game);
      const patch = {};
      let changed = false;
      const S = b.game.city.S;
      for (const k of ECON_KEYS) {
        if (nowH[k] !== C.econHashes[k]) {
          patch[k] = S[k] === undefined ? null : S[k];
          changed = true;
        }
      }
      if (changed) {
        C.econHashes = nowH;
        patch.money = S.money;
        sendNet({ t: 'econ', d: patch });
      }
    }

    // 1c. Host authoritative traffic (5 Hz, 7B/car) + ledger/Town Square feed/events heartbeat (2.5s, delta-only!)
    if (C.role === 'host') {
      if (C.guests.size > 0) {
        C.carAccum += dt;
        if (C.carAccum >= 0.2) {
          C.carAccum = 0;
          const packedCars = packHostCars(b.game);
          if (packedCars !== null) sendToAllGuests({ t: 'cars', b: packedCars }, null);
        }
        C.hstateAccum += dt;
        if (C.hstateAccum >= 2.5) {
          C.hstateAccum = 0;
          const S = b.game.city.S;
          const feed = b.game.city.chat && Array.isArray(b.game.city.chat.feed) ? b.game.city.chat.feed : [];
          const topChat = feed.length ? `${feed[0].day}|${feed[0].w}|${feed[0].t}` : '';
          let newChat;
          if (topChat && topChat !== C.lastChatSig) {
            newChat = feed.slice(0, 6);
            C.lastChatSig = topChat;
          }
          const evSig = JSON.stringify(S.ev || null);
          let evOut;
          if (evSig !== C.lastEvSig) {
            evOut = S.ev || null;
            C.lastEvSig = evSig;
          }
          const hsKey = `${Math.round(S.money)}|${S.day}|${q2(S.tod)}|${topChat}|${evSig}`;
          if (hsKey !== C.lastHStateKey) {
            C.lastHStateKey = hsKey;
            const pkt = { t: 'hstate', money: S.money, day: S.day, tod: q3(S.tod), ledger: S.ledger };
            if (newChat) pkt.chat = newChat;
            if (evOut !== undefined) pkt.ev = evOut;
            sendToAllGuests(pkt, null);
          }
        }
      }
    } else if (C.role === 'guest') {
      renderGuestCars(b, dt);
    }

    // 1d. Co-op Inspect selection sync (0 bytes/sec when idle!)
    const sel = b.game.selected;
    const selKey = sel ? `${sel.id}|${sel.x}|${sel.y}|${sel.w}|${sel.h}` : '';
    if (selKey !== C.lastSelKey) {
      C.lastSelKey = selKey;
      let selArr = null;
      if (sel) {
        const bname = (b.V && b.V[sel.type] && b.V[sel.type].name) || sel.type || 'Building';
        selArr = [sel.x, sel.y, sel.w || 1, sel.h || 1, bname];
      }
      sendNet({ t: 'sel', peerId: C.myId, callsign: C.myCallsign, color: C.myColor, b: selArr });
    }

    // 2. Street Mode avatar sync (0 packets when not in Street Mode or standing still!)
    C.sendAccum += dt;
    if (C.sendAccum >= 0.1) {
      C.sendAccum = 0;
      const st = window.__Q4_STREET_GET_STATE ? window.__Q4_STREET_GET_STATE() : null;
      if (st && st.active) {
        C.wasInStreet = true;
        const p = st.inCar
          ? {
              m: 'c', x: q2(st.x), y: q2(st.y), z: q2(st.z), yaw: q2(st.yaw),
              ck: st.carKind, cc: st.carColor, cp: q2(st.carPitch), cr: q2(st.carRoll),
              callsign: C.myCallsign, color: C.myColor
            }
          : {
              m: 'w', x: q2(st.x), y: q2(st.y), z: q2(st.z), yaw: q2(st.yaw),
              sp: q2(st.speed), wp: q2(st.walkPhase),
              callsign: C.myCallsign, color: C.myColor
            };
        const key = `${p.m}|${p.x}|${p.y}|${p.z}|${p.yaw}|${p.ck || 0}`;
        if (key !== C.lastSentKey) {
          C.lastSentKey = key;
          if (C.role === 'host') sendToAllGuests({ t: 'peer', peerId: 'host', p }, null);
          else if (C.hostConn && C.hostConn.open) { try { C.hostConn.send({ t: 'peer', p }); } catch (_) {} }
        }
      } else if (C.wasInStreet) {
        C.wasInStreet = false;
        C.lastSentKey = '';
        sendNet({ t: 'peerHide', peerId: C.myId });
      }
    }

    // 3. Build hologram & editing cursor sync (~8 Hz, ONLY when changed!)
    C.prevAccum += dt;
    if (C.prevAccum >= 0.12) {
      C.prevAccum = 0;
      const st = window.__Q4_STREET_GET_STATE ? window.__Q4_STREET_GET_STATE() : null;
      const inStreet = !!(st && st.active);
      const tool = b.game.tool || 'inspect';
      const hov = !inStreet && tool !== 'inspect' && b.game.hover ? [b.game.hover[0], b.game.hover[1]] : null;
      const lp = !inStreet && tool !== 'inspect' ? C.localPrev : null;
      const toolLabel = tool !== 'inspect' && b.game.toolName ? b.game.toolName(tool) : '';
      const pKey = JSON.stringify([hov, lp, toolLabel]);
      if (pKey !== C.lastPrevKey) {
        C.lastPrevKey = pKey;
        const pkt = {
          t: 'prev',
          peerId: C.myId,
          callsign: C.myCallsign,
          color: C.myColor,
          h: hov,
          tl: toolLabel,
          p: lp
        };
        sendNet(pkt);
      }
    }

    // 4. Interpolate visible Street Mode peers + project floating tags for both Street Mode & Build Holograms
    const lerp = Math.min(1, dt * 12);
    for (const r of C.remotes.values()) {
      if (r.visible && r.target) {
        const p = r.target;
        r.cur.x += (p.x - r.cur.x) * lerp;
        r.cur.y += (p.y - r.cur.y) * lerp;
        r.cur.z += (p.z - r.cur.z) * lerp;
        let dyaw = (p.yaw || 0) - r.cur.yaw;
        while (dyaw > Math.PI) dyaw -= Math.PI * 2;
        while (dyaw < -Math.PI) dyaw += Math.PI * 2;
        r.cur.yaw += dyaw * lerp;

        let labelY = r.cur.y + 0.17;
        if (p.m === 'c') {
          r.group.visible = false;
          ensureRemoteCar(b, r, p.ck || 0, p.cc || r.color);
          r.carMesh.visible = true;
          r.carMesh.position.set(r.cur.x, r.cur.y, r.cur.z);
          r.carMesh.rotation.order = 'YXZ';
          r.carMesh.rotation.set(p.cp || 0, r.cur.yaw, p.cr || 0);
          labelY = r.cur.y + 0.28;
        } else {
          if (r.carMesh) r.carMesh.visible = false;
          r.group.visible = true;
          r.group.position.set(r.cur.x, r.cur.y, r.cur.z);
          r.group.rotation.y = r.cur.yaw;
          const sw = Math.sin(p.wp || 0) * Math.min(1, (p.sp || 0) / 0.9) * 0.75;
          r.parts.legL.rotation.x = sw;
          r.parts.legR.rotation.x = -sw;
          r.parts.armL.rotation.x = -sw * 0.85;
          r.parts.armR.rotation.x = sw * 0.85;
        }

        if (b.game.world.project) {
          const pr = b.game.world.project(r.cur.x, labelY, r.cur.z);
          if (pr.on && pr.x > -40 && pr.x < innerWidth + 40 && pr.y > -20 && pr.y < innerHeight + 20) {
            r.labelEl.style.display = 'block';
            r.labelEl.style.transform = `translate(-50%,-100%) translate(${Math.round(pr.x)}px,${Math.round(pr.y)}px)`;
          } else {
            r.labelEl.style.display = 'none';
          }
        }
      }

      // Project remote build hologram / editing cursor / inspect selection player tag
      const anchor = r.prevAnchor || r.selAnchor;
      if (anchor && b.game.world.project) {
        const pr = b.game.world.project(anchor.x, anchor.y, anchor.z);
        if (pr.on && pr.x > -40 && pr.x < innerWidth + 40 && pr.y > -20 && pr.y < innerHeight + 20) {
          r.prevLabelEl.style.display = 'block';
          r.prevLabelEl.style.transform = `translate(-50%,-100%) translate(${Math.round(pr.x)}px,${Math.round(pr.y)}px)`;
        } else {
          r.prevLabelEl.style.display = 'none';
        }
      }
    }
  };

  // ---------------------------------------------------------------------------
  // UI: Co-op Button (Main Menu & In-Game) + Name Picker + 4-Digit PIN Modal
  // ---------------------------------------------------------------------------
  function notify(text) {
    const b = bridge();
    if (b && b.game && b.game.hud && b.game.hud.toast) {
      b.game.hud.toast('info', text, 'Co-op');
    }
  }

  function updateButtonPlacement() {
    if (!C.uiReady || !C.els.btn) return;
    const playing = isInGame();
    // On Main Menu, the native .mbtn "Join Co-op" button handles opening the modal
    C.els.btn.style.display = (playing && !window.__Q4_STREET_ACTIVE) ? 'flex' : 'none';
    if (!playing) return;
    const mini = document.getElementById('mini');
    let baseBottom = 20;
    if (mini && mini.offsetParent !== null) {
      const r = mini.getBoundingClientRect();
      if (r.height > 10) baseBottom = Math.ceil(window.innerHeight - r.top) + 12;
    }
    // Stack cleanly above Pegman ("Drag to walk") which sits right above the minimap
    C.els.btn.style.bottom = (baseBottom + 78) + 'px';
  }

  window.__Q4_OPEN_COOP = function () {
    if (!C.uiReady) initUI();
    C.panelOpen = true;
    renderModal();
  };

  function initUI() {
    if (C.uiReady) return;
    C.uiReady = true;

    const style = document.createElement('style');
    style.textContent = `
      #q4-coop-btn{position:fixed;right:18px;bottom:22px;z-index:55;display:none;align-items:center;gap:7px;height:42px;padding:0 15px;border-radius:14px;border:1.5px solid rgba(56,189,248,.75);background:linear-gradient(180deg,rgba(24,38,60,.94),rgba(13,19,32,.96));color:#e0f2fe;font:600 13.5px/1 Outfit,system-ui,sans-serif;cursor:pointer;box-shadow:0 8px 22px rgba(0,0,0,.45);user-select:none}
      #q4-coop-btn.live{border-color:#4ade80;color:#bbf7d0}
      #q4-coop-dot{width:8px;height:8px;border-radius:50%;background:#38bdf8}
      #q4-coop-btn.live #q4-coop-dot{background:#4ade80;box-shadow:0 0 8px #4ade80}
      #q4-coop-modal{position:fixed;inset:0;z-index:70;display:none;align-items:center;justify-content:center;background:rgba(7,12,22,.68);backdrop-filter:blur(6px);font-family:Outfit,system-ui,sans-serif}
      .q4-coop-card{width:min(380px,92vw);background:linear-gradient(180deg,#162238,#0d1524);border:1px solid rgba(148,163,184,.25);border-radius:20px;padding:20px;color:#eef3fb;box-shadow:0 20px 50px rgba(0,0,0,.6)}
      .q4-coop-hdr{display:flex;align-items:center;justify-content:space-between;margin-bottom:12px}
      .q4-coop-hdr h3{margin:0;font-size:18px;font-weight:700}
      .q4-coop-x{background:none;border:none;color:#94a3b8;font-size:22px;cursor:pointer;padding:2px 8px}
      .q4-coop-pin{font:800 34px/1 Outfit,monospace;letter-spacing:.26em;text-indent:.26em;text-align:center;color:#facc15;background:rgba(15,23,42,.85);border:1.5px solid rgba(250,204,21,.45);border-radius:14px;padding:14px 10px;margin:10px 0}
      .q4-coop-row{display:flex;gap:8px;margin-top:10px}
      .q4-coop-act{flex:1;padding:11px 14px;border-radius:12px;border:1px solid rgba(255,255,255,.15);background:#1e293b;color:#f8fafc;font:600 14px/1 Outfit,system-ui,sans-serif;cursor:pointer}
      .q4-coop-act.pri{background:linear-gradient(135deg,#38bdf8,#0284c7);color:#06121f;border-color:#7dd3fc}
      .q4-coop-act.red{background:rgba(220,38,38,.88);border-color:rgba(252,165,165,.4)}
      .q4-coop-name{width:100%;box-sizing:border-box;font:600 15px/1 Outfit,sans-serif;padding:10px 12px;border-radius:11px;border:1.5px solid rgba(148,163,184,.35);background:#0b1220;color:#f8fafc;outline:none;margin:6px 0 10px}
      .q4-coop-name:focus{border-color:#38bdf8}
      .q4-coop-inp{width:100%;box-sizing:border-box;text-align:center;font:700 24px/1 Outfit,monospace;letter-spacing:.35em;padding:11px;border-radius:12px;border:1.5px solid rgba(56,189,248,.45);background:#0b1220;color:#f8fafc;outline:none}
      .q4-coop-pad{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-top:9px}
      .q4-coop-pad button{padding:9px 0;border-radius:10px;border:1px solid rgba(255,255,255,.12);background:rgba(30,41,59,.85);color:#f1f5f9;font:600 16px/1 Outfit,sans-serif;cursor:pointer}
      .q4-coop-err{color:#fca5a5;font-size:12px;margin-top:8px;line-height:1.4}
      .q4-coop-sub{color:#94a3b8;font-size:12.5px;line-height:1.45;margin:5px 0 0}
      .q4-coop-lbl{display:block;font-size:11.5px;font-weight:600;color:#94a3b8;text-transform:uppercase;letter-spacing:.06em;margin-top:6px}
      .q4-coop-tag{position:fixed;top:0;left:0;z-index:41;pointer-events:none;display:none;background:rgba(13,19,32,.88);border:1.5px solid #38bdf8;border-radius:9px;padding:2px 8px;font:700 11px/1.3 Outfit,system-ui,sans-serif;white-space:nowrap;box-shadow:0 3px 10px rgba(0,0,0,.45)}
    `;
    document.head.appendChild(style);

    const btn = document.createElement('button');
    btn.id = 'q4-coop-btn';
    btn.innerHTML = `<span id="q4-coop-dot"></span><span id="q4-coop-lbl">Join Co-op</span>`;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      C.panelOpen = !C.panelOpen;
      renderModal();
    });
    document.body.appendChild(btn);

    const modal = document.createElement('div');
    modal.id = 'q4-coop-modal';
    modal.addEventListener('click', (e) => {
      if (e.target === modal) { C.panelOpen = false; renderModal(); }
    });
    // Block all game hotkeys while typing inside the Co-op modal
    ['keydown', 'keyup', 'keypress'].forEach((ev) => {
      modal.addEventListener(ev, (e) => { e.stopPropagation(); });
    });
    document.body.appendChild(modal);

    C.els = { btn, lbl: btn.querySelector('#q4-coop-lbl'), modal };
    setInterval(updateButtonPlacement, 400);
    updateButtonPlacement();
  }

  function escHtml(s) {
    return String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function renderModal() {
    if (!C.uiReady) return;
    const playing = isInGame();
    const isLive = C.role !== 'none' && (C.status === 'hosting' || C.status === 'connected');
    C.els.btn.classList.toggle('live', isLive);
    C.els.lbl.textContent = C.status === 'connected'
      ? `Co-op (${C.peerCount + 1})`
      : C.status === 'hosting'
        ? `PIN ${C.pin}`
        : C.status === 'connecting'
          ? 'Connecting…'
          : playing ? 'Co-op' : 'Join Co-op';

    C.els.modal.style.display = C.panelOpen ? 'flex' : 'none';
    if (!C.panelOpen) return;

    let body = '';
    if (C.role === 'host') {
      const peersList = [...C.guests.values()].map((g) => `<span style="color:${hexCss(g.color)};font-weight:700">${escHtml(g.callsign)}</span>`).join(', ');
      body = `
        <p class="q4-coop-sub">Hosting as <b style="color:${hexCss(C.myColor)}">${escHtml(C.myCallsign)}</b>. Friends can click <b>Join Co-op</b> on the Main Menu and enter:</p>
        <div class="q4-coop-pin">${C.pin}</div>
        <p class="q4-coop-sub">Status: <b style="color:#4ade80">${C.status === 'connected' ? `Connected (${C.peerCount + 1} players)` : C.status === 'hosting' ? 'Waiting for players…' : 'Registering room…'}</b></p>
        ${peersList ? `<p class="q4-coop-sub">Joined: ${peersList}</p>` : ''}
        ${C.error ? `<div class="q4-coop-err">${escHtml(C.error)}</div>` : ''}
        <div class="q4-coop-row">
          ${C.guests.size > 0 ? '<button class="q4-coop-act" data-c="resync">Sync City</button>' : ''}
          <button class="q4-coop-act red" data-c="disc">Stop Hosting</button>
          <button class="q4-coop-act pri" data-c="close">Back to City</button>
        </div>
      `;
    } else if (C.role === 'guest') {
      body = `
        <p class="q4-coop-sub">${C.status === 'connected' ? `Connected to room <b style="color:#facc15">${C.pin}</b> as <b style="color:${hexCss(C.myColor)}">${escHtml(C.myCallsign)}</b>! Receiving host city…` : `Connecting to PIN <b style="color:#facc15">${C.pin}</b> as <b>${escHtml(C.myCallsign)}</b> (attempt ${C.joinAttempt}/${JOIN_ATTEMPTS})…`}</p>
        ${C.error ? `<div class="q4-coop-err">${escHtml(C.error)}</div>` : ''}
        <div class="q4-coop-row">
          ${C.status === 'connected' && playing ? '<button class="q4-coop-act" data-c="resync">Sync City</button>' : ''}
          <button class="q4-coop-act red" data-c="disc">Leave Co-op</button>
          ${C.status === 'connected' && playing ? '<button class="q4-coop-act pri" data-c="close">Back to City</button>' : ''}
        </div>
      `;
    } else {
      body = `
        <label class="q4-coop-lbl" for="q4-coop-name-inp">Your Display Name</label>
        <input class="q4-coop-name" id="q4-coop-name-inp" maxlength="18" placeholder="${playing ? 'Player 1' : 'Player 2'}" value="${escHtml(C.nameInput)}" />
        ${playing ? '<div class="q4-coop-row" style="margin:0 0 12px"><button class="q4-coop-act pri" data-c="host">Host This City</button></div>' : ''}
        <div style="${playing ? 'border-top:1px solid rgba(148,163,184,.2);padding-top:10px' : ''}">
          <label class="q4-coop-lbl" for="q4-coop-pin-inp">Join Friend’s 4-Digit PIN</label>
          <input class="q4-coop-inp" id="q4-coop-pin-inp" maxlength="4" inputmode="numeric" placeholder="0000" value="${C.joinInput}" />
          <div class="q4-coop-pad">
            ${[1,2,3,4,5,6,7,8,9,'C',0,'⌫'].map((d) => `<button data-d="${d}">${d}</button>`).join('')}
          </div>
          ${C.error ? `<div class="q4-coop-err">${escHtml(C.error)}</div>` : ''}
          <div class="q4-coop-row">
            <button class="q4-coop-act pri" data-c="join">Join PIN</button>
          </div>
        </div>
      `;
    }

    C.els.modal.innerHTML = `<div class="q4-coop-card"><div class="q4-coop-hdr"><h3>Q4 City Co-op</h3><button class="q4-coop-x" data-c="close">×</button></div>${body}</div>`;

    const card = C.els.modal.querySelector('.q4-coop-card');
    const nameInp = card.querySelector('#q4-coop-name-inp');
    if (nameInp) {
      nameInp.addEventListener('input', () => {
        C.nameInput = nameInp.value.slice(0, 18);
      });
    }
    const inp = card.querySelector('#q4-coop-pin-inp');
    if (inp) {
      inp.addEventListener('input', () => {
        C.joinInput = inp.value.replace(/\D/g, '').slice(0, 4);
        inp.value = C.joinInput;
        C.error = '';
      });
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') startJoin(C.joinInput);
      });
    }
    card.addEventListener('click', (e) => {
      const act = e.target.closest('[data-c]')?.dataset.c;
      if (act === 'close') { C.panelOpen = false; renderModal(); return; }
      if (act === 'host') { startHost(''); return; }
      if (act === 'join') { startJoin(C.joinInput); return; }
      if (act === 'disc') { disconnect(false); return; }
      if (act === 'resync') {
        const b = bridge();
        if (C.role === 'host' && b && b.game && b.game.city) {
          exportPackedCity(b.game).then((packed) => {
            if (!packed) return;
            for (const g of C.guests.values()) {
              g.snapVer = b.game.version;
              if (g.conn && g.conn.open) sendChunked(g.conn, 'man-' + Date.now(), packed.fmt, packed.data);
            }
            notify('Pushed city sync to all players');
          });
        } else if (C.role === 'guest' && C.hostConn && C.hostConn.open) {
          try { C.hostConn.send({ t: 'reqSync' }); notify('Requesting city sync from Host…'); } catch (_) {}
        }
        return;
      }
      const d = e.target.closest('[data-d]')?.dataset.d;
      if (d !== undefined) {
        if (d === 'C') C.joinInput = '';
        else if (d === '⌫') C.joinInput = C.joinInput.slice(0, -1);
        else if (C.joinInput.length < 4) C.joinInput += d;
        C.error = '';
        renderModal();
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initUI);
  } else {
    initUI();
  }
})();
