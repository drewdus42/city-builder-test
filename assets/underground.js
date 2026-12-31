// Q4 City — Underground Power Cable X-Ray View & Bulldozer Filter Modes
(function () {
  'use strict';

  const U = {
    mesh: null,
    sceneRef: null,
    lastSig: '',
    uiReady: false,
    els: {},
    lastTool: ''
  };

  const DOZE_MODES = [
    { id: 'all',         label: 'All',             cls: 'm-all' },
    { id: 'nature',      label: 'Nature',          cls: 'm-nat' },
    { id: 'roads',       label: 'Roads',           cls: 'm-rd'  },
    { id: 'zones',       label: 'Zones',           cls: 'm-zn'  },
    { id: 'buildings',   label: 'Buildings',       cls: 'm-bld' },
    { id: 'power',       label: 'Power',           cls: 'm-pwr' },
    { id: 'rail',        label: 'Rail',            cls: 'm-rl'  },
    { id: 'underground', label: 'Underground (U)', cls: 'm-ug'  }
  ];

  window.__Q4_DOZE_MODE = 'all';
  window.__Q4_UNDERGROUND_DOZE = false;

  function bridge() {
    return window.__Q4_BRIDGE && window.__Q4_BRIDGE.game ? window.__Q4_BRIDGE : null;
  }

  function rebuildUndergroundMesh(b) {
    const game = b.game;
    const city = game.city;
    const scene = game.world.scene;
    const T = b.THREE;
    const S = city.S;
    const N = city.N;
    const half = N / 2;

    if (U.mesh && U.sceneRef) {
      U.sceneRef.remove(U.mesh);
      if (U.mesh.geometry) U.mesh.geometry.dispose();
      U.mesh = null;
    }
    U.sceneRef = scene;

    const sn = new T.SN();
    let count = 0;
    const uv = [[0, 0], [1, 0], [1, 1], [0, 1]];

    // Draw a terrain-hugging sloped conduit ribbon between (x0,z0) and (x1,z1)
    function addConduit(x0, z0, x1, z1, col) {
      const steps = 4;
      const dx = x1 - x0, dz = z1 - z0;
      const len = Math.hypot(dx, dz) || 1;
      const px = (-dz / len) * 0.065;
      const pz = (dx / len) * 0.065;
      const opt = { c: col };
      for (let i = 0; i < steps; i++) {
        const t0 = i / steps, t1 = (i + 1) / steps;
        const ax = x0 + dx * t0, az = z0 + dz * t0;
        const bx = x0 + dx * t1, bz = z0 + dz * t1;
        const ay = city.heightAt(ax, az) - 0.14;
        const by = city.heightAt(bx, bz) - 0.14;
        const awx = ax - half, awz = az - half;
        const bwx = bx - half, bwz = bz - half;
        const aL = [awx - px, ay + 0.035, awz - pz];
        const aR = [awx + px, ay + 0.035, awz + pz];
        const bR = [bwx + px, by + 0.035, bwz + pz];
        const bL = [bwx - px, by + 0.035, bwz - pz];
        const aLb = [awx - px, ay - 0.035, awz - pz];
        const aRb = [awx + px, ay - 0.035, awz + pz];
        const bRb = [bwx + px, by - 0.035, bwz + pz];
        const bLb = [bwx - px, by - 0.035, bwz - pz];
        sn.quad(aL, aR, bR, bL, uv, opt);
        sn.quad(aR, aRb, bRb, bR, uv, opt);
        sn.quad(aLb, aL, bL, bLb, uv, opt);
      }
    }

    for (let z = 0; z < N; z++) {
      for (let x = 0; x < N; x++) {
        const idx = z * N + x;
        if (S.pline[idx] !== 2) continue;
        count++;
        const live = city.live && city.live[idx];
        const col = live ? '#2dd4bf' : '#f87171';
        const gx = x + 0.5, gz = z + 0.5;
        const wx = gx - half, wz = gz - half;
        const wy = city.heightAt(gx, gz) - 0.14;

        sn.cyl(wx, wy, wz, 0.095, 0.075, { c: col, seg: 10 });

        if (x + 1 < N && S.pline[idx + 1] > 0) addConduit(gx, gz, gx + 1, gz, col);
        if (z + 1 < N && S.pline[idx + N] > 0) addConduit(gx, gz, gx, gz + 1, col);
        if (x > 0 && S.pline[idx - 1] === 1) addConduit(gx - 1, gz, gx, gz, col);
        if (z > 0 && S.pline[idx - N] === 1) addConduit(gx, gz - 1, gx, gz, col);
      }
    }

    if (!count) return;
    const geo = T.iP(sn.finish());
    const mat = new T.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.88,
      depthTest: false,
      depthWrite: false,
      toneMapped: false
    });
    const m = new T.Mesh(geo, mat);
    m.renderOrder = 7;
    m.frustumCulled = false;
    m.userData.noReflect = true;
    scene.add(m);
    U.mesh = m;
  }

  function setDozeMode(mode) {
    const valid = DOZE_MODES.some(m => m.id === mode) ? mode : 'all';
    if (window.__Q4_DOZE_MODE === valid) return;
    window.__Q4_DOZE_MODE = valid;
    window.__Q4_UNDERGROUND_DOZE = (valid === 'underground');
    const b = bridge();
    if (b && b.game) {
      b.game.lastPreviewKey = '';
      if (b.game.refreshPreview) b.game.refreshPreview();
    }
    updateToggleUI();
  }

  window.__Q4_SET_DOZE_MODE = setDozeMode;

  function initUI() {
    if (U.uiReady) return;
    U.uiReady = true;

    const style = document.createElement('style');
    style.textContent = `
      #q4-ug-bar{position:fixed;left:50%;bottom:96px;transform:translateX(-50%);z-index:46;display:none;align-items:center;gap:4px;padding:5px 6px;max-width:calc(100vw - 28px);overflow-x:auto;scrollbar-width:none;border-radius:14px;background:rgba(13,19,32,.92);backdrop-filter:blur(10px);border:1.5px solid rgba(148,163,184,.35);box-shadow:0 8px 24px rgba(0,0,0,.45);font-family:Outfit,system-ui,sans-serif;user-select:none}
      #q4-ug-bar::-webkit-scrollbar{display:none}
      .q4-ug-btn{flex:0 0 auto;border:none;border-radius:10px;padding:7px 12px;font:600 12.5px/1 Outfit,system-ui,sans-serif;color:#cbd5e1;background:transparent;cursor:pointer;white-space:nowrap;transition:background .15s,color .15s}
      .q4-ug-btn:hover{background:rgba(255,255,255,.08);color:#fff}
      .q4-ug-btn.m-all.on{background:linear-gradient(135deg,#fb923c,#f97316);color:#06121f}
      .q4-ug-btn.m-nat.on{background:linear-gradient(135deg,#4ade80,#22c55e);color:#06121f}
      .q4-ug-btn.m-rd.on{background:linear-gradient(135deg,#94a3b8,#cbd5e1);color:#06121f}
      .q4-ug-btn.m-zn.on{background:linear-gradient(135deg,#facc15,#eab308);color:#06121f}
      .q4-ug-btn.m-bld.on{background:linear-gradient(135deg,#fb7185,#f43f5e);color:#fff}
      .q4-ug-btn.m-pwr.on{background:linear-gradient(135deg,#fde047,#f59e0b);color:#06121f}
      .q4-ug-btn.m-rl.on{background:linear-gradient(135deg,#c084fc,#a855f7);color:#fff}
      .q4-ug-btn.m-ug.on{background:linear-gradient(135deg,#2dd4bf,#0ea5e9);color:#06121f}
    `;
    document.head.appendChild(style);

    const bar = document.createElement('div');
    bar.id = 'q4-ug-bar';
    bar.innerHTML = DOZE_MODES.map(m =>
      `<button class="q4-ug-btn ${m.cls}${m.id === 'all' ? ' on' : ''}" data-dm="${m.id}">${m.label}</button>`
    ).join('');
    bar.addEventListener('click', (e) => {
      e.stopPropagation();
      const btn = e.target.closest('[data-dm]');
      if (!btn) return;
      setDozeMode(btn.dataset.dm);
    });
    document.body.appendChild(bar);

    U.els = {
      bar,
      btns: Array.from(bar.querySelectorAll('[data-dm]'))
    };

    window.addEventListener('keydown', (e) => {
      const b = bridge();
      if (!b || !b.game || b.game.tool !== 'bulldoze' || window.__Q4_STREET_ACTIVE) return;
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
      if (e.key.toLowerCase() === 'u') {
        e.preventDefault();
        setDozeMode(window.__Q4_DOZE_MODE === 'underground' ? 'all' : 'underground');
      }
    });
  }

  function updateToggleUI() {
    if (!U.uiReady) return;
    const b = bridge();
    const show = !!(b && b.game && b.game.tool === 'bulldoze' && !window.__Q4_STREET_ACTIVE);
    U.els.bar.style.display = show ? 'flex' : 'none';
    if (show) {
      const cur = window.__Q4_DOZE_MODE || 'all';
      for (const btn of U.els.btns) {
        btn.classList.toggle('on', btn.dataset.dm === cur);
      }
    }
  }

  window.__Q4_UNDERGROUND_TICK = function () {
    const b = bridge();
    if (!b || !b.game || !b.game.city || !b.game.world) return;
    if (!U.uiReady) initUI();

    const tool = b.game.tool || 'inspect';
    if (tool !== U.lastTool) {
      U.lastTool = tool;
      if (tool !== 'bulldoze' && window.__Q4_DOZE_MODE !== 'all') {
        window.__Q4_DOZE_MODE = 'all';
        window.__Q4_UNDERGROUND_DOZE = false;
      }
      updateToggleUI();
    }

    const showCables = !window.__Q4_STREET_ACTIVE && (
      tool === 'ucable' ||
      (tool === 'bulldoze' && window.__Q4_DOZE_MODE === 'underground') ||
      b.game.world.overlay === 'power'
    );

    if (!showCables) {
      if (U.mesh) U.mesh.visible = false;
      return;
    }

    const S = b.game.city.S;
    let cnt = 0, hash = 0;
    for (let i = 0; i < S.pline.length; i++) {
      if (S.pline[i] === 2) {
        cnt++;
        hash = (hash * 31 + i + (b.game.city.live && b.game.city.live[i] ? 7 : 0)) | 0;
      }
    }
    const sig = `${b.game.world.scene.uuid}|${cnt}|${hash}`;
    if (sig !== U.lastSig || U.sceneRef !== b.game.world.scene) {
      U.lastSig = sig;
      rebuildUndergroundMesh(b);
    }
    if (U.mesh) U.mesh.visible = true;
  };
})();
