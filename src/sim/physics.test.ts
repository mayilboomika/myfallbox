import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

interface SandEngine {
  GRID_W: number;
  GRID_H: number;
  EL: {
    EMPTY: number;
    SAND: number;
    WATER: number;
    STONE: number;
    WOOD: number;
    FIRE: number;
    STEAM: number;
    ACID: number;
  };
  typeGrid: Uint8Array;
  lifeGrid: Uint16Array;
  updatedGrid: Uint32Array;
  setCell: (x: number, y: number, el: number, customLife?: number) => void;
  clearGrid: () => void;
  stepSimulation: () => void;
  drawLine: (x0: number, y0: number, x1: number, y1: number, radius: number, el: number, overwrite: boolean) => void;
  drawCircle: (cx: number, cy: number, radius: number, el: number, overwrite: boolean) => void;
  seedInitialScene: () => void;
  getParticleCount: () => number;
  getFrameId: () => number;
  idxOf: (x: number, y: number) => number;
}

function loadEngineFromHtml(): SandEngine {
  const htmlPath = path.resolve(process.cwd(), 'index.html');
  const html = fs.readFileSync(htmlPath, 'utf8');
  const match = html.match(/<script id="physics-engine">([\s\S]*?)<\/script>/);
  assert.ok(match, 'Expected <script id="physics-engine"> in index.html');

  const sandbox: Record<string, unknown> = {
    Math,
    Uint8Array,
    Uint16Array,
    Uint32Array,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(match[1], sandbox);

  const engine = sandbox.__SAND_ENGINE__ as SandEngine | undefined;
  assert.ok(engine, 'Expected __SAND_ENGINE__ to be exported in non-DOM mode');
  return engine;
}

test('grid dimensions, particleCount accounting, and clearGrid work accurately', () => {
  const eng = loadEngineFromHtml();
  assert.equal(eng.GRID_W, 200);
  assert.equal(eng.GRID_H, 150);
  assert.equal(eng.getParticleCount(), 0);

  eng.setCell(10, 10, eng.EL.SAND);
  eng.setCell(10, 10, eng.EL.WATER); // overwrite should not double-count
  eng.setCell(11, 10, eng.EL.STONE);
  assert.equal(eng.getParticleCount(), 2);

  eng.setCell(10, 10, eng.EL.EMPTY);
  assert.equal(eng.getParticleCount(), 1);

  eng.clearGrid();
  assert.equal(eng.getParticleCount(), 0);
  assert.equal(eng.typeGrid[eng.idxOf(11, 10)], eng.EL.EMPTY);
});

test('sand falls downward once per tick and never double-moves', () => {
  const eng = loadEngineFromHtml();
  eng.setCell(100, 10, eng.EL.SAND);
  eng.stepSimulation();
  assert.equal(eng.typeGrid[eng.idxOf(100, 10)], eng.EL.EMPTY);
  assert.equal(eng.typeGrid[eng.idxOf(100, 11)], eng.EL.SAND);
  assert.equal(eng.typeGrid[eng.idxOf(100, 12)], eng.EL.EMPTY);
  assert.equal(eng.updatedGrid[eng.idxOf(100, 11)], eng.getFrameId());
});

test('sand slides diagonally when blocked by stone and sinks through water', () => {
  const eng = loadEngineFromHtml();
  // Diagonal slide around stone block
  eng.setCell(50, 21, eng.EL.STONE);
  eng.setCell(50, 20, eng.EL.SAND);
  eng.stepSimulation();
  const leftEl = eng.typeGrid[eng.idxOf(49, 21)];
  const rightEl = eng.typeGrid[eng.idxOf(51, 21)];
  assert.equal(eng.typeGrid[eng.idxOf(50, 20)], eng.EL.EMPTY);
  assert.ok(leftEl === eng.EL.SAND || rightEl === eng.EL.SAND);

  // Sand sinks through water inside a narrow stone tube
  eng.clearGrid();
  for (let y = 50; y <= 56; y++) {
    eng.setCell(79, y, eng.EL.STONE);
    eng.setCell(81, y, eng.EL.STONE);
  }
  eng.setCell(80, 56, eng.EL.STONE);
  eng.setCell(80, 50, eng.EL.SAND);
  for (let y = 51; y <= 55; y++) {
    eng.setCell(80, y, eng.EL.WATER);
  }
  for (let i = 0; i < 30; i++) {
    eng.stepSimulation();
  }
  let sandY = -1;
  for (let y = 50; y <= 55; y++) {
    if (eng.typeGrid[eng.idxOf(80, y)] === eng.EL.SAND) sandY = y;
  }
  assert.ok(sandY >= 54, `Expected sand to sink through water, ended at y=${sandY}`);
});

test('water disperses horizontally when blocked underneath', () => {
  const eng = loadEngineFromHtml();
  for (let x = 40; x <= 60; x++) {
    eng.setCell(x, 80, eng.EL.STONE);
  }
  eng.setCell(50, 79, eng.EL.WATER);
  eng.stepSimulation();
  assert.equal(eng.typeGrid[eng.idxOf(50, 79)], eng.EL.EMPTY);
  let foundWaterX = -1;
  for (let x = 40; x <= 60; x++) {
    if (eng.typeGrid[eng.idxOf(x, 79)] === eng.EL.WATER) foundWaterX = x;
  }
  assert.ok(foundWaterX !== -1 && foundWaterX !== 50, 'Water should disperse horizontally on stone');
});

test('stone and wood remain immovable barriers', () => {
  const eng = loadEngineFromHtml();
  eng.setCell(30, 30, eng.EL.STONE);
  eng.setCell(35, 30, eng.EL.WOOD);
  for (let i = 0; i < 10; i++) {
    eng.stepSimulation();
  }
  assert.equal(eng.typeGrid[eng.idxOf(30, 30)], eng.EL.STONE);
  assert.equal(eng.typeGrid[eng.idxOf(35, 30)], eng.EL.WOOD);
});

test('fire vaporizes adjacent water into steam, ignites adjacent wood, and extinguishes', () => {
  const eng = loadEngineFromHtml();
  // Fire + Water -> Steam (seat water in a tiny stone pocket so it stays beside fire)
  eng.setCell(60, 61, eng.EL.STONE);
  eng.setCell(61, 61, eng.EL.STONE);
  eng.setCell(62, 61, eng.EL.STONE);
  eng.setCell(62, 60, eng.EL.STONE);
  eng.setCell(60, 60, eng.EL.FIRE, 40);
  eng.setCell(61, 60, eng.EL.WATER);
  eng.stepSimulation();
  assert.equal(eng.typeGrid[eng.idxOf(61, 60)], eng.EL.STEAM);

  // Fire ignites adjacent wood over several ticks (place fire below wood so rising flames kiss it)
  eng.clearGrid();
  for (let x = 100; x <= 104; x++) {
    eng.setCell(x, 60, eng.EL.WOOD);
    eng.setCell(x, 61, eng.EL.FIRE, 120);
  }
  let ignited = false;
  for (let step = 0; step < 60; step++) {
    eng.stepSimulation();
    for (let x = 100; x <= 104; x++) {
      if (eng.typeGrid[eng.idxOf(x, 60)] === eng.EL.FIRE) {
        ignited = true;
      }
    }
    if (ignited) break;
  }
  assert.equal(ignited, true, 'Fire should ignite adjacent wood');

  // Fire extinguishes cleanly after short lifespan
  eng.clearGrid();
  eng.setCell(20, 20, eng.EL.FIRE, 1);
  eng.stepSimulation();
  assert.equal(eng.getParticleCount(), 0);
});

test('steam rises upward and eventually condenses or dissipates', () => {
  const eng = loadEngineFromHtml();
  eng.setCell(90, 90, eng.EL.STEAM, 30);
  for (let i = 0; i < 15; i++) {
    eng.stepSimulation();
  }
  let steamY = -1;
  for (let y = 0; y < eng.GRID_H; y++) {
    for (let x = 0; x < eng.GRID_W; x++) {
      if (eng.typeGrid[eng.idxOf(x, y)] === eng.EL.STEAM) steamY = y;
    }
  }
  assert.ok(steamY !== -1 && steamY < 90, `Expected steam to rise above y=90, got y=${steamY}`);

  // When lifetime expires, steam leaves no steam cell behind
  for (let i = 0; i < 25; i++) {
    eng.stepSimulation();
  }
  let remainingSteam = 0;
  for (let i = 0; i < eng.typeGrid.length; i++) {
    if (eng.typeGrid[i] === eng.EL.STEAM) remainingSteam++;
  }
  assert.equal(remainingSteam, 0);
});

test('acid dissolves adjacent stone, wood, and sand consuming both particles', () => {
  const eng = loadEngineFromHtml();
  for (const target of [eng.EL.STONE, eng.EL.WOOD, eng.EL.SAND]) {
    eng.clearGrid();
    eng.setCell(50, 50, eng.EL.ACID);
    eng.setCell(51, 50, target);
    assert.equal(eng.getParticleCount(), 2);
    eng.stepSimulation();
    assert.equal(eng.typeGrid[eng.idxOf(50, 50)], eng.EL.EMPTY);
    assert.equal(eng.typeGrid[eng.idxOf(51, 50)], eng.EL.EMPTY);
    assert.equal(eng.getParticleCount(), 0);
  }
});

test('line interpolation produces continuous connected strokes with no gaps', () => {
  const eng = loadEngineFromHtml();
  eng.drawLine(10, 10, 60, 10, 1, eng.EL.STONE, true);
  for (let x = 10; x <= 60; x++) {
    assert.equal(eng.typeGrid[eng.idxOf(x, 10)], eng.EL.STONE, `Missing cell at x=${x}`);
  }
  assert.equal(eng.getParticleCount(), 51);
});

test('initial showcase scene populates a rich multi-element sandbox and survives without errors', () => {
  const eng = loadEngineFromHtml();
  eng.seedInitialScene();
  const initialCount = eng.getParticleCount();
  assert.ok(initialCount > 2000, `Expected rich initial scene, got ${initialCount} particles`);
  for (let i = 0; i < 120; i++) {
    eng.stepSimulation();
  }
  assert.ok(eng.getParticleCount() > 1500, 'Scene should remain alive and populated after 2s');
});
