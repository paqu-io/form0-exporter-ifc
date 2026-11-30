import assert from 'node:assert/strict';
import test from 'node:test';
import { convertBuildingPlanToIfc } from '../src/index.js';

const point = (x, y) => ({ x, y });
const box = (left, top, right, bottom) => [
  point(left, top),
  point(right, top),
  point(right, bottom),
  point(left, bottom),
];
const axis = (id, start, end) => ({ id: `${id}-axis`, start, end });
const wall = (id, start, end, footprints) => ({
  id,
  name: id,
  axis: axis(id, start, end),
  thickness: 0.2,
  height: 3,
  exposure: 'interior',
  footprints,
  openings: [],
  beams: [],
});
const room = (id, outline, wallId) => ({
  id,
  name: id,
  elevation: 0,
  clearHeight: 3,
  outline,
  faces: [{ id: `${id}-face`, wallId }],
  columns: [],
  beams: [],
  objects: [],
});
const compactPlan = (walls, rooms = []) => ({
  format: 'building-plan-geometry',
  version: 1,
  unit: 'm',
  axes: 'x-right-y-down',
  source: { recordId: 'example', sectionKey: 'plan', ownerId: 'example' },
  floors: [{ id: 'floor', name: 'Ground floor', elevation: 0, walls, rooms }],
});

function sharedWallFixture() {
  const boundary = wall('W1', point(0, -0.1), point(5, -0.1), [
    box(0, -0.2, 5, 0),
    box(5, -0.2, 5.2, 0),
  ]);
  const shared = wall('W3', point(5, 3.1), point(3, 3.1), [box(3, 3, 5, 3.2)]);
  shared.openings.push({
    id: 'D1',
    type: 'door',
    name: 'Shared door',
    segmentId: shared.axis.id,
    offset: 0.5,
    width: 0.9,
    height: 2,
    sillHeight: null,
  });
  boundary.openings.push({
    id: 'A1',
    type: 'window',
    name: 'Window',
    segmentId: boundary.axis.id,
    offset: 1,
    width: 1,
    height: 1,
    sillHeight: 0.8,
  });
  boundary.beams.push({
    id: 'B1',
    name: 'Wall beam',
    segmentId: boundary.axis.id,
    offset: 0,
    width: 0.2,
    depth: 0.25,
    length: 2,
    underside: 2.5,
    kind: 'lintel_band',
  });
  const front = room('Bedroom 1', box(0, 0, 5, 3), shared.id);
  front.columns.push({
    id: 'C1',
    name: 'Column',
    center: point(1, 1),
    rotation: 15,
    width: 0.3,
    depth: 0.4,
    height: 3,
  });
  const back = room('Bedroom 2', box(3, 3.2, 8, 6.2), shared.id);
  return compactPlan([boundary, shared], [front, back]);
}

function fullFixture({ source, axes, unit, floors }) {
  const choice = (label, value = label) => ({ choice: [{ label, value }], other: [] });
  return {
    source,
    axes,
    unit,
    version: 2,
    floors: floors.map((floor) => ({
      id: floor.id,
      values: { floor_elevation: floor.elevation, floor_name: choice(floor.name, 'ground_floor') },
      walls: floor.walls.map(({ axis, openings, beams, height, thickness, ...rest }) => ({
        ...rest,
        segments: [axis],
        properties: { wall_height: height, wall_thickness: thickness },
        values: { wall_label: rest.name },
        doors: openings
          .filter(({ type }) => type === 'door')
          .map((item) => ({
            ...item,
            values: { door_label: item.name },
          })),
        windows: openings
          .filter(({ type }) => type === 'window')
          .map((item) => ({
            ...item,
            values: { window_label: item.name },
          })),
        beams: beams.map((item) => ({
          ...item,
          values: {
            wall_beam_identifier: item.name,
            wall_beam_band: item.kind ? choice(item.kind) : null,
          },
        })),
      })),
      rooms: floor.rooms.map((row) => ({
        ...row,
        vertices: row.outline,
        values: {
          room_name: choice(row.name),
          room_elevation: row.elevation,
          room_structural_clear_height: row.clearHeight,
        },
        columns: row.columns.map((item) => ({
          ...item,
          position: item.center,
          height: item.depth,
          values: { column_identifier: item.name, column_height: item.height },
        })),
      })),
    })),
  };
}

test('both exported JSON formats produce the same IFC in either schema', () => {
  const compact = sharedWallFixture();
  const full = fullFixture(compact);
  for (const schema of ['IFC4', 'IFC2X3']) {
    const result = convertBuildingPlanToIfc(compact, { schema });
    assert.deepEqual(convertBuildingPlanToIfc(full, { schema }), result);
    const { ifc, diagnostics } = result;
    assert.ok(ifc.includes(`FILE_SCHEMA(('${schema}'));`));
    assert.equal(ifc.match(/=IFCRELSPACEBOUNDARY\(/g).length, 2);
    assert.equal(ifc.match(/=IFCRELVOIDSELEMENT\(/g).length, 2);
    assert.equal(ifc.match(/=IFCRELFILLSELEMENT\(/g).length, 2);
    for (const entity of ['IFCDOOR', 'IFCWINDOW', 'IFCBEAM', 'IFCCOLUMN']) {
      assert.ok(ifc.includes(`=${entity}(`));
    }
    assert.match(ifc, /'BandKind',\$,IFCLABEL\('lintel_band'\)/);
    assert.equal(diagnostics.filter(({ code }) => code === 'nominal_opening_fill').length, 2);
  }
});

test('IFC2x3 uses the solid span for native rectangular walls and retains the survey length', () => {
  const plan = sharedWallFixture();
  const current = convertBuildingPlanToIfc(plan);
  const compatible = convertBuildingPlanToIfc(plan, { schema: 'ifc2x3' });
  assert.equal(compatible.ifc.match(/=IFCWALLSTANDARDCASE\(/g).length, 2);
  assert.equal(compatible.ifc.match(/=IFCMATERIALLAYERSETUSAGE\(/g).length, 2);
  assert.match(compatible.ifc, /'SurveyAxisLength',\$,IFCLENGTHMEASURE\(5\.\)/);
  assert.match(compatible.ifc, /=IFCCARTESIANPOINT\(\(5\.2,0\.\)\);/);
  assert.deepEqual(
    compatible.diagnostics
      .filter(({ code }) => code === 'derived_wall_axis')
      .map(({ path }) => path.at(-1)),
    ['W1']
  );
  assert.doesNotMatch(current.ifc, /=IFCWALLSTANDARDCASE\(/);
  const guids = (step) =>
    [...step.matchAll(/=IFCWALL(?:STANDARDCASE)?\('([^']+)'/g)].map((match) => match[1]);
  assert.deepEqual(guids(compatible.ifc), guids(current.ifc));
});

function beamSolidSpans(step, tag) {
  const entities = new Map(
    [...step.matchAll(/^(#\d+)=([A-Z0-9]+)\((.*)\);$/gm)].map(([, id, type, args]) => [
      id,
      { type, args },
    ])
  );
  const refs = ({ args }) => (args.match(/#\d+/g) ?? []).map((ref) => entities.get(ref));
  const beam = [...entities.values()].find(
    ({ type, args }) => type === 'IFCBEAM' && args.includes(`,'${tag}'`)
  );
  const shape = refs(beam).find(({ type }) => type === 'IFCPRODUCTDEFINITIONSHAPE');
  const [body] = refs(shape);
  return refs(body)
    .filter(({ type }) => type === 'IFCEXTRUDEDAREASOLID')
    .map((solid) => {
      const [profile, position] = refs(solid);
      const [origin] = refs(position);
      const [ring] = refs(profile);
      const dimensions = (point) => point.args.slice(1, -1).split(',').map(Number);
      const x = refs(ring).map((point) => dimensions(point)[0]);
      const base = dimensions(origin)[2];
      const height = Number(solid.args.split(',').at(-1));
      return [Math.min(...x), Math.max(...x), base, base + height];
    });
}

test('full-width wall beams follow corner material and leave the hosted aperture clear', () => {
  const plan = sharedWallFixture();
  const [boundary, shared] = plan.floors[0].walls;
  const beam = (id, wall, length, underside, depth) => ({
    id,
    segmentId: wall.axis.id,
    offset: 0,
    length,
    width: 0.2,
    underside,
    depth,
  });
  boundary.beams.push(beam('WindowBand', boundary, 5, 0.75, 0.25));
  shared.beams.push(beam('DoorSill', shared, 2, 0.8, 0.2));
  shared.beams.push(beam('DoorLintel', shared, 2, 2, 0.25));
  for (const schema of ['IFC4', 'IFC2X3']) {
    const { ifc, diagnostics } = convertBuildingPlanToIfc(plan, { schema });
    assert.deepEqual(beamSolidSpans(ifc, 'WindowBand'), [
      [0, 5.2, 0, 0.05],
      [0, 1, 0.05, 0.25],
      [2, 5.2, 0.05, 0.25],
    ]);
    assert.deepEqual(beamSolidSpans(ifc, 'DoorSill'), [
      [0, 0.5, 0, 0.2],
      [1.4, 2, 0, 0.2],
    ]);
    assert.deepEqual(beamSolidSpans(ifc, 'DoorLintel'), [[0, 2, 0, 0.25]]);
    assert.deepEqual(
      diagnostics
        .filter(({ code }) => code === 'wall_beam_opening_cut')
        .map(({ path }) => path.at(-1)),
      ['WindowBand', 'DoorSill']
    );
  }
});

test('an end-to-face T-junction and a diagonal wall keep their exact solid geometry', () => {
  const stem = wall('Stem', point(2, 0.1), point(2, 1.1), [box(1.9, 0.1, 2.1, 1.1)]);
  const crossbar = wall('Crossbar', point(0, 0), point(4, 0), [box(0, -0.1, 4, 0.1)]);
  const delta = Math.SQRT1_2 * 0.1;
  const diagonal = wall('Diagonal', point(4, 0), point(5, -1), [
    [
      point(4 + delta, delta),
      point(5 + delta, -1 + delta),
      point(5 - delta, -1 - delta),
      point(4 - delta, -delta),
    ],
  ]);
  const plan = compactPlan([crossbar, stem, diagonal]);
  const options = { schema: 'IFC2X3' };
  const rectangular = convertBuildingPlanToIfc(plan, options);
  assert.equal(rectangular.ifc.match(/=IFCWALLSTANDARDCASE\(/g).length, 3);
  assert.deepEqual(rectangular.diagnostics, []);
  assert.doesNotMatch(rectangular.ifc, /=IFCRELCONNECTSPATHELEMENTS\(/);

  const mitre = 0.1 * (Math.SQRT2 - 1);
  const outer = point(4 + mitre, 0.1);
  const inner = point(4 - mitre, -0.1);
  crossbar.footprints[0][1] = inner;
  crossbar.footprints[0][2] = outer;
  diagonal.footprints[0][0] = outer;
  diagonal.footprints[0][3] = inner;
  const angledCut = convertBuildingPlanToIfc(plan, options);
  assert.equal(angledCut.ifc.match(/=IFCWALLSTANDARDCASE\(/g).length, 3);
  assert.match(angledCut.ifc, /=IFCRELCONNECTSPATHELEMENTS\([^\n]*\.ATSTART\.,\.ATEND\.\);/);
  assert.deepEqual(convertBuildingPlanToIfc(fullFixture(plan), options), angledCut);
  assert.doesNotMatch(convertBuildingPlanToIfc(plan).ifc, /=IFCRELCONNECTSPATHELEMENTS\(/);

  plan.floors[0].walls.push(
    wall('Third wall', point(4, 0.1), point(4, 1), [box(3.9, 0.1, 4.1, 1)])
  );
  const multiWall = convertBuildingPlanToIfc(plan, options);
  assert.doesNotMatch(multiWall.ifc, /=IFCRELCONNECTSPATHELEMENTS\(/);
  assert.equal(multiWall.ifc.match(/=IFCWALL\(/g).length, 2);
  assert.deepEqual(
    multiWall.diagnostics.map(({ code, path }) => [code, path.at(-1)]),
    [
      ['wall_shape_fallback', 'Crossbar'],
      ['wall_shape_fallback', 'Diagonal'],
    ]
  );
});

test('storeys carry recorded elevations and missing dimensions produce diagnostics', () => {
  const plan = sharedWallFixture();
  const incompleteWall = wall('unmeasured', point(0, 0), point(1, 0), [box(0, -0.1, 1, 0.1)]);
  incompleteWall.height = null;
  plan.floors.push({
    id: 'upper',
    name: 'Upper floor',
    elevation: 3.2,
    walls: [incompleteWall],
    rooms: [],
  });
  const { ifc, diagnostics } = convertBuildingPlanToIfc(plan);
  assert.match(ifc, /=IFCBUILDINGSTOREY\([^\n]*,'Upper floor',[^\n]*,3\.2\);/);
  assert.match(ifc, /=IFCCARTESIANPOINT\(\(0\.,0\.,3\.2\)\);/);
  assert.doesNotMatch(ifc, /'unmeasured'/);
  assert.ok(
    diagnostics.some(
      ({ code, path }) =>
        code === 'missing_wall_geometry' && path.join('/') === 'floor/upper/wall/unmeasured'
    )
  );
});
