// Q4 City — Underground Power Cable X-Ray View & Underground Bulldozer Layer Toggle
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
        // Top ribbon + both side walls so it reads as a solid 3D cable from any camera angle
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

    // Build smooth terrain-hugging underground conduits + junction hubs for every S.pline[i] === 2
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

        // Junction hub node
        sn.cyl(wx, wy, wz, 0.095, 0.075, { c: col, seg: 10 });

        // Connect East/South to neighboring underground or overhead power lines
        if (x + 1 < N && S.pline[idx + 1] > 0) addConduit(gx, gz, gx + 1, gz, col);
        if (z + 1 < N && S.pline[idx + N] > 0) addConduit(gx, gz, gx, gz + 1, col);
        // Also connect West/North if adjacent tile is an overhead line (1)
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

  function setUndergroundDoze(on) {
    const val = !!on;
    if (window.__Q4_UNDERGROUND_DOZE === val) return;
    window.__Q4_UNDERGROUND_DOZE = val;
    const b = bridge();
    if (b && b.game) {
      b.game.lastPreviewKey = '';
      if (b.game.refreshPreview) b.game.refreshPreview();
    }
    updateToggleUI();
  }

  function initUI() {
    if (U.uiReady) return;
    U.uiReady = true;

    const style = document.createElement('style');
    style.textContent = `
      #q4-ug-bar{position:fixed;left:50%;bottom:96px;transform:translateX(-50%);z-index:46;display:none;align-items:center;gap:6px;padding:5px;border-radius:14px;background:rgba(13,19,32,.9);backdrop-filter:blur(10px);border:1.5px solid rgba(45,212,191,.5);box-shadow:0 8px 24px rgba(0,0,0,.45);font-family:Outfit,system-ui,sans-serif;user-select:none}
      .q4-ug-btn{border:none;border-radius:10px;padding:7px 13px;font:600 12.5px/1 Outfit,system-ui,sans-serif;color:#cbd5e1;background:transparent;cursor:pointer;transition:background .15s,color .15s}
      .q4-ug-btn.on{background:linear-gradient(135deg,#2dd4bf,#0ea5e9);color:#06121f}
      .q4-ug-btn.surf.on{background:linear-gradient(135deg,#fb923c,#f97316);color:#06121f}
    `;
    document.head.appendChild(style);

    const bar = document.createElement('div');
    bar.id = 'q4-ug-bar';
    bar.innerHTML = `
      <button class="q4-ug-btn surf on" data-ug="0">Above Ground</button>
      <button class="q4-ug-btn" data-ug="1">Underground Cables (U)</button>
    `;
    bar.addEventListener('click', (e) => {
      e.stopPropagation();
      const btn = e.target.closest('[data-ug]');
      if (!btn) return;
      setUndergroundDoze(btn.dataset.ug === '1');
    });
    document.body.appendChild(bar);

    U.els = {
      bar,
      surfBtn: bar.querySelector('[data-ug="0"]'),
      ugBtn: bar.querySelector('[data-ug="1"]')
    };

    window.addEventListener('keydown', (e) => {
      const b = bridge();
      if (!b || !b.game || b.game.tool !== 'bulldoze' || window.__Q4_STREET_ACTIVE) return;
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
      if (e.key.toLowerCase() === 'u') {
        e.preventDefault();
        setUndergroundDoze(!window.__Q4_UNDERGROUND_DOZE);
      }
    });
  }

  function updateToggleUI() {
    if (!U.uiReady) return;
    const b = bridge();
    const show = !!(b && b.game && b.game.tool === 'bulldoze' && !window.__Q4_STREET_ACTIVE);
    U.els.bar.style.display = show ? 'flex' : 'none';
    if (show) {
      U.els.surfBtn.classList.toggle('on', !window.__Q4_UNDERGROUND_DOZE);
      U.els.ugBtn.classList.toggle('on', !!window.__Q4_UNDERGROUND_DOZE);
    }
  }

  window.__Q4_UNDERGROUND_TICK = function () {
    const b = bridge();
    if (!b || !b.game || !b.game.city || !b.game.world) return;
    if (!U.uiReady) initUI();

    const tool = b.game.tool || 'inspect';
    if (tool !== U.lastTool) {
      U.lastTool = tool;
      if (tool !== 'bulldoze' && window.__Q4_UNDERGROUND_DOZE) {
        window.__Q4_UNDERGROUND_DOZE = false;
      }
      updateToggleUI();
    }

    const showCables = !window.__Q4_STREET_ACTIVE && (
      tool === 'ucable' ||
      (tool === 'bulldoze' && window.__Q4_UNDERGROUND_DOZE) ||
      b.game.world.overlay === 'power'
    );

    if (!showCables) {
      if (U.mesh) U.mesh.visible = false;
      return;
    }

    // Fast signature to detect any underground cable change (placement, bulldoze, undo, co-op diff)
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
