import polygonClipping from 'polygon-clipping';
import { readPlan } from './plan-input.js';
import { createStepFile, enumeration, list, literal, real } from './step-file.js';
import { findWallMitres } from './wall-mitres.js';

const EPSILON = 1e-7;
const nominalFillDepth = 0.04;
const metric = (value) => Math.round(value * 1e8) / 1e8;
const positive = (...values) => values.every((value) => Number.isFinite(value) && value > EPSILON);
const validPoint = (point) => Number.isFinite(point?.x) && Number.isFinite(point?.y);
const worldXY = ({ x, y }) => [x, -y];
const openingBottom = (opening) => (opening.type === 'door' ? 0 : opening.sillHeight);
const ringArea = (ring) =>
  ring.slice(1).reduce((sum, [x, y], i) => sum + ring[i][0] * y - ring[i][1] * x, 0) / 2;
const area = (polygons) =>
  polygons.reduce(
    (total, polygon) => total + polygon.reduce((n, ring) => n + ringArea(ring), 0),
    0
  );
const rectangle = (x1, y1, x2, y2) => [
  [
    [x1, y1],
    [x2, y1],
    [x2, y2],
    [x1, y2],
    [x1, y1],
  ],
];

function lineFrame(start, end) {
  if (!validPoint(start) || !validPoint(end)) return null;
  const [x, y] = worldXY(start);
  const [endX, endY] = worldXY(end);
  const length = Math.hypot(endX - x, endY - y);
  if (!positive(length)) return null;
  const tx = (endX - x) / length;
  const ty = (endY - y) / length;
  return {
    length,
    origin: [x, y],
    heading: [tx, ty, 0],
    local(point) {
      const [px, py] = worldXY(point);
      return [metric((px - x) * tx + (py - y) * ty), metric(-(px - x) * ty + (py - y) * tx)];
    },
  };
}

function unionFootprints(polygons, project) {
  if (
    polygons.length === 0 ||
    !polygons.every((ring) => ring.length >= 3 && ring.every(validPoint))
  ) {
    return [];
  }
  return polygonClipping.union(...polygons.map((ring) => [ring.map(project)]));
}

function standardWallSpan(footprint, thickness) {
  if (footprint.length !== 1 || footprint[0].length !== 1) return null;
  const x = footprint[0][0].map(([value]) => value);
  const start = Math.min(...x);
  const end = Math.max(...x);
  const box = rectangle(start, -thickness / 2, end, thickness / 2);
  return area(polygonClipping.xor(footprint, box)) < 1e-8 ? [start, end] : null;
}

function prepareWall(wall) {
  const frame = lineFrame(wall.axis?.start, wall.axis?.end);
  if (!frame || !positive(wall.height, wall.thickness)) {
    return {
      wall,
      problem: [
        'missing_wall_geometry',
        'Skipped wall without a usable axis, height, or thickness.',
      ],
    };
  }
  const footprint = unionFootprints(wall.footprints ?? [], frame.local);
  if (!positive(area(footprint))) {
    return {
      wall,
      problem: ['missing_wall_footprint', 'Skipped wall without a usable solid footprint.'],
    };
  }
  return { wall, frame, footprint };
}

function wallBeamGeometry(beam, polygons, openings) {
  const halfWidth = Math.max(...polygons.flat(2).map(([, y]) => Math.abs(y))) + 0.01;
  const cutouts = [];
  for (const opening of openings) {
    const bottom = openingBottom(opening) - beam.underside;
    const base = Math.max(0, bottom);
    const top = Math.min(beam.depth, bottom + opening.height);
    if (!positive(top - base)) continue;
    const mask = rectangle(opening.offset, -halfWidth, opening.offset + opening.width, halfWidth);
    if (positive(area(polygonClipping.intersection(polygons, mask)))) {
      cutouts.push({ mask, base, top });
    }
  }
  const stations = [
    ...new Set([0, beam.depth, ...cutouts.flatMap(({ base, top }) => [base, top])]),
  ].sort((a, b) => a - b);
  const layers = [];
  for (const [index, top] of stations.slice(1).entries()) {
    const base = stations[index];
    if (!positive(top - base)) continue;
    const masks = cutouts
      .filter((cut) => cut.base <= base && cut.top >= top)
      .map(({ mask }) => mask);
    const pieces = masks.length ? polygonClipping.difference(polygons, ...masks) : polygons;
    if (positive(area(pieces))) layers.push({ polygons: pieces, base, height: top - base });
  }
  return { layers, cut: cutouts.length > 0 };
}

/**
 * Convert either BuildingPlan JSON export to IFC4 or IFC2x3 STEP text.
 * Returns diagnostics for omissions, approximations, and derived axis lengths.
 */
export function convertBuildingPlanToIfc(input, { schema = 'IFC4' } = {}) {
  schema = String(schema).toUpperCase();
  if (!['IFC4', 'IFC2X3'].includes(schema)) throw new TypeError('Use IFC4 or IFC2X3.');
  const { floors, source } = readPlan(input);
  if (!floors.length) throw new TypeError('The plan has no floors.');

  const identity = [source?.recordId, source?.sectionKey, source?.ownerId];
  if (!identity[0]) identity.push(floors.map(({ id }) => id));
  const ifc = createStepFile(schema, identity);
  const legacy = schema === 'IFC2X3';
  const diagnostics = [];
  const report = (code, path, message) => diagnostics.push({ code, path, message });
  let roomNumber = 0;
  let material;

  const root = (type, key, name, ...args) => ifc.root(type, key, name, null, ...args);
  const element = (type, key, name, placement, shape, ...args) =>
    root(type, key, name, '$', placement, shape, literal(key.at(-1)), ...args);
  const relationship = (type, key, ...args) => root(type, [...key, type], null, ...args);
  const aggregate = (key, parent, children) =>
    children.length && relationship('IfcRelAggregates', key, parent, list(children));

  const project = root(
    'IfcProject',
    ['project'],
    'form0 BuildingPlan',
    '$',
    '$',
    '$',
    list([ifc.context]),
    ifc.units
  );
  const sitePlacement = ifc.place();
  const site = root(
    'IfcSite',
    ['site'],
    'Survey site',
    '$',
    sitePlacement,
    '$',
    '$',
    '.ELEMENT.',
    '$',
    '$',
    '$',
    '$',
    '$'
  );
  const buildingPlacement = ifc.place(sitePlacement);
  const building = root(
    'IfcBuilding',
    ['building'],
    'Survey building',
    '$',
    buildingPlacement,
    '$',
    '$',
    '.ELEMENT.',
    '$',
    '$',
    '$'
  );
  aggregate(['project'], project, [site]);
  aggregate(['site'], site, [building]);
  const storeys = [];

  for (const floor of floors) {
    const floorKey = ['floor', floor.id];
    if (!Number.isFinite(floor.elevation)) {
      report('missing_floor_elevation', floorKey, 'Skipped floor without a recorded elevation.');
      continue;
    }
    const placement = ifc.place(buildingPlacement, [0, 0, floor.elevation]);
    const storey = root(
      'IfcBuildingStorey',
      floorKey,
      floor.name,
      '$',
      placement,
      '$',
      '$',
      '.ELEMENT.',
      real(floor.elevation)
    );
    storeys.push(storey);
    const products = [];
    const spaces = [];
    const walls = new Map();

    const wallGeometry = floor.walls.map(prepareWall);
    const mitres = legacy ? findWallMitres(wallGeometry, EPSILON) : null;
    for (const { wall, frame, footprint, problem } of wallGeometry) {
      const wallKey = [...floorKey, 'wall', wall.id];
      if (problem) {
        const [code, message] = problem;
        report(code, wallKey, message);
        continue;
      }

      const span = legacy
        ? (mitres.spans.get(wall.id) ?? standardWallSpan(footprint, wall.thickness))
        : null;
      const wallPlacement = ifc.place(placement, [...frame.origin, 0], frame.heading);
      const representation = ifc.shape(
        ifc.body(footprint, wall.height),
        ifc.axisRepresentation(...(span ?? [0, frame.length]))
      );
      const wallEntity = element(
        span ? 'IfcWallStandardCase' : 'IfcWall',
        wallKey,
        wall.name,
        wallPlacement,
        representation,
        ...(legacy ? [] : ['.NOTDEFINED.'])
      );
      walls.set(wall.id, { ref: wallEntity, exposure: wall.exposure });
      products.push(wallEntity);

      if (span) {
        addWallLayers(wall, wallKey, wallEntity, span, frame);
      } else if (legacy) {
        report(
          'wall_shape_fallback',
          wallKey,
          'Exported the exact footprint as IfcWall. The body cannot be rebuilt as one rectangular wall.'
        );
      }
      const openings = [];
      for (const opening of wall.openings ?? []) {
        const item = addOpening(opening, wall, wallKey, wallEntity, wallPlacement, frame.length);
        if (item) {
          products.push(item);
          openings.push(opening);
        }
      }
      for (const beam of wall.beams ?? []) {
        const beamKey = [...wallKey, 'beam', beam.id];
        const item = addWallBeam(
          beam,
          beamKey,
          wall,
          wallPlacement,
          frame.length,
          footprint,
          openings
        );
        if (item) {
          products.push(item);
          if (beam.kind) {
            addProperty(
              beamKey,
              item,
              'Form0_WallBeam',
              'BandKind',
              `IFCLABEL(${literal(beam.kind)})`
            );
          }
        }
      }
    }

    for (const [a, b] of mitres?.connections ?? []) {
      relationship(
        'IfcRelConnectsPathElements',
        [...floorKey, 'mitre', ...[a.wall.id, b.wall.id].sort()],
        '$',
        walls.get(a.wall.id).ref,
        walls.get(b.wall.id).ref,
        '(0)',
        '(0)',
        enumeration(b.type),
        enumeration(a.type)
      );
    }

    for (const room of floor.rooms) {
      const roomKey = [...floorKey, 'room', room.id];
      const roomElevation = room.elevation ?? floor.elevation;
      const outline = unionFootprints(room.outline ? [room.outline] : [], worldXY);
      if (positive(room.clearHeight, area(outline)) && Number.isFinite(roomElevation)) {
        const roomPlacement = ifc.place(placement, [0, 0, roomElevation - floor.elevation]);
        const number = String(++roomNumber);
        const space = root(
          'IfcSpace',
          roomKey,
          number,
          '$',
          roomPlacement,
          ifc.shape(ifc.body(outline, room.clearHeight)),
          literal(room.name),
          '.ELEMENT.',
          '.NOTDEFINED.',
          '$'
        );
        spaces.push(space);
        for (const face of room.faces ?? []) {
          const wall = walls.get(face.wallId);
          if (!wall) continue;
          const exposure =
            { interior: 'INTERNAL', exterior: 'EXTERNAL' }[wall.exposure] ?? 'NOTDEFINED';
          relationship(
            'IfcRelSpaceBoundary',
            [...roomKey, 'face', face.id],
            space,
            wall.ref,
            '$',
            '.PHYSICAL.',
            enumeration(exposure)
          );
        }
      } else {
        report(
          'missing_space_geometry',
          roomKey,
          'Skipped space without a usable outline and clear height.'
        );
      }
      for (const beam of room.beams ?? []) {
        const beamKey = [...roomKey, 'beam', beam.id];
        const frame = lineFrame(beam.start, beam.end);
        if (!frame) {
          report('missing_beam_geometry', beamKey, 'Skipped beam without a usable axis.');
          continue;
        }
        const item = addBeam(
          beam,
          beamKey,
          placement,
          frame.origin,
          frame.length,
          frame.heading,
          roomElevation - floor.elevation
        );
        if (item) products.push(item);
      }
      for (const column of room.columns ?? []) {
        const columnKey = [...roomKey, 'column', column.id];
        const angle = (-(column.rotation ?? 0) * Math.PI) / 180;
        if (
          !validPoint(column.center) ||
          !positive(column.width, column.depth, column.height) ||
          !Number.isFinite(angle) ||
          !Number.isFinite(roomElevation)
        ) {
          report(
            'missing_column_geometry',
            columnKey,
            'Skipped column without a usable placement and dimensions.'
          );
          continue;
        }
        const productPlacement = ifc.place(
          placement,
          [...worldXY(column.center), roomElevation - floor.elevation],
          [Math.cos(angle), Math.sin(angle), 0]
        );
        const section = rectangle(
          -column.width / 2,
          -column.depth / 2,
          column.width / 2,
          column.depth / 2
        );
        products.push(
          element(
            'IfcColumn',
            columnKey,
            column.name,
            productPlacement,
            ifc.shape(ifc.body([section], column.height)),
            ...(legacy ? [] : ['.NOTDEFINED.'])
          )
        );
      }
      if (room.objects?.length) {
        report('unmapped_room_objects', roomKey, 'Room objects have no IFC geometry mapping.');
      }
    }

    aggregate(floorKey, storey, spaces);
    if (products.length)
      relationship('IfcRelContainedInSpatialStructure', floorKey, list(products), storey);
  }

  if (!storeys.length) throw new TypeError('No floors with a recorded elevation can be exported.');
  aggregate(['building'], building, storeys);
  return { ifc: ifc.serialize(), schema, diagnostics };

  function addWallLayers(wall, key, wallEntity, span, frame) {
    material ??= ifc.add('IfcMaterial', literal('Unspecified survey material'));
    const layer = ifc.add('IfcMaterialLayer', material, real(wall.thickness), '$');
    const layers = ifc.add('IfcMaterialLayerSet', list([layer]), literal('Survey wall thickness'));
    const usage = ifc.add(
      'IfcMaterialLayerSetUsage',
      layers,
      '.AXIS2.',
      '.POSITIVE.',
      real(-wall.thickness / 2)
    );
    relationship('IfcRelAssociatesMaterial', key, list([wallEntity]), usage);

    if (Math.abs(span[0]) > EPSILON || Math.abs(span[1] - frame.length) > EPSILON) {
      addProperty(
        key,
        wallEntity,
        'Form0_WallSurvey',
        'SurveyAxisLength',
        `IFCLENGTHMEASURE(${real(frame.length)})`
      );
      report('derived_wall_axis', key, 'Adjusted the IFC wall axis to match its solid footprint.');
    }
  }

  function addProperty(key, product, setName, name, value) {
    const property = ifc.add('IfcPropertySingleValue', literal(name), '$', value, '$');
    const set = root('IfcPropertySet', [...key, setName], setName, list([property]));
    relationship('IfcRelDefinesByProperties', [...key, setName], list([product]), set);
  }

  function addOpening(opening, wall, wallKey, wallEntity, wallPlacement, length) {
    const key = [...wallKey, 'opening', opening.id];
    const isDoor = opening.type === 'door';
    const sill = openingBottom(opening);
    const { offset, width, height } = opening;
    if (
      (!isDoor && opening.type !== 'window') ||
      opening.segmentId !== wall.axis.id ||
      !positive(width, height) ||
      !Number.isFinite(offset) ||
      offset < -EPSILON ||
      offset + width > length + EPSILON ||
      !Number.isFinite(sill) ||
      sill < -EPSILON ||
      sill + height > wall.height + EPSILON
    ) {
      report(
        'missing_opening_geometry',
        key,
        'Skipped opening without valid dimensions and a position on its host wall.'
      );
      return null;
    }

    const placement = ifc.place(wallPlacement, [offset, 0, sill]);
    const halfVoid = wall.thickness / 2 + 0.01;
    const voidBox = rectangle(0, -halfVoid, width, halfVoid);
    const openingEntity = element(
      'IfcOpeningElement',
      key,
      opening.name,
      placement,
      ifc.shape(ifc.body([voidBox], height)),
      ...(legacy ? [] : ['.OPENING.'])
    );
    const halfFill = Math.min(nominalFillDepth, wall.thickness) / 2;
    const fillBox = rectangle(0, -halfFill, width, halfFill);
    const product = element(
      isDoor ? 'IfcDoor' : 'IfcWindow',
      [...wallKey, opening.type, opening.id],
      opening.name,
      ifc.place(placement),
      ifc.shape(ifc.body([fillBox], height)),
      real(height),
      real(width),
      ...(legacy ? [] : ['.NOTDEFINED.', '.NOTDEFINED.', '$'])
    );
    relationship('IfcRelVoidsElement', key, wallEntity, openingEntity);
    relationship('IfcRelFillsElement', key, openingEntity, product);
    report(
      'nominal_opening_fill',
      key,
      'Door or window fill uses a nominal panel depth for display.'
    );
    return product;
  }

  function addWallBeam(beam, key, wall, parent, axisLength, footprint, openings) {
    if (
      beam.segmentId !== wall.axis.id ||
      !Number.isFinite(beam.offset) ||
      !Number.isFinite(beam.underside) ||
      !positive(beam.length, beam.width, beam.depth)
    ) {
      report(
        'missing_beam_geometry',
        key,
        'Skipped beam without usable dimensions and position on its host wall.'
      );
      return null;
    }
    const section = [
      rectangle(beam.offset, -beam.width / 2, beam.offset + beam.length, beam.width / 2),
    ];
    // Full axis and full width are measurable even when a saved row has no typed band kind.
    const coversWall =
      Math.abs(beam.offset) < EPSILON &&
      Math.abs(beam.length - axisLength) < EPSILON &&
      Math.abs(beam.width - wall.thickness) < EPSILON;
    const polygons = coversWall ? footprint : section;
    if (coversWall && positive(area(polygonClipping.xor(footprint, section)))) {
      report(
        'derived_wall_beam_ends',
        key,
        'Full-span, full-width beam follows the wall footprint at its ends.'
      );
    }
    const { layers, cut } = wallBeamGeometry(beam, polygons, openings);
    if (cut) {
      report(
        'wall_beam_opening_cut',
        key,
        'Subtracted the host wall opening from the beam geometry.'
      );
    }
    if (!layers.length) return null;
    return element(
      'IfcBeam',
      key,
      beam.name,
      ifc.place(parent, [0, 0, beam.underside]),
      ifc.shape(ifc.layeredBody(layers)),
      ...(legacy ? [] : ['.NOTDEFINED.'])
    );
  }

  function addBeam(beam, key, parent, origin, length, heading, elevationOffset = 0) {
    if (
      !positive(length, beam.width, beam.depth) ||
      !Number.isFinite(beam.underside) ||
      !Number.isFinite(elevationOffset)
    ) {
      report(
        'missing_beam_geometry',
        key,
        'Skipped beam without a usable elevation and dimensions.'
      );
      return null;
    }
    const placement = ifc.place(parent, [...origin, elevationOffset + beam.underside], heading);
    const section = rectangle(0, -beam.width / 2, length, beam.width / 2);
    return element(
      'IfcBeam',
      key,
      beam.name,
      placement,
      ifc.shape(ifc.body([section], beam.depth)),
      ...(legacy ? [] : ['.NOTDEFINED.'])
    );
  }
}
