const answer = (row, key) =>
  (Object.hasOwn(row.properties ?? {}, key) ? row.properties[key] : row.values?.[key]) ?? null;
const selectedChoice = (value) => value?.other?.[0] ?? value?.choice?.[0];
function choiceLabel(value) {
  const item = selectedChoice(value);
  return item?.label ?? item?.value;
}

function normalizeRoom(room) {
  return {
    ...room,
    name: choiceLabel(room.values.room_name),
    elevation: answer(room, 'room_elevation'),
    clearHeight: answer(room, 'room_structural_clear_height'),
    outline: room.vertices,
    beams: room.beams.map((beam) => ({
      ...beam,
      name: answer(beam, 'beam_identifier'),
      depth: beam.height,
      underside: answer(beam, 'beam_distance_from_floor'),
    })),
    columns: room.columns.map((column) => ({
      ...column,
      name: answer(column, 'column_identifier'),
      center: column.position,
      depth: column.height,
      height: answer(column, 'column_height'),
    })),
  };
}

function normalizeWall(wall) {
  return {
    id: wall.id,
    name: wall.values.wall_label || wall.autoLabel,
    axis: wall.segments[0],
    footprints: wall.footprints,
    height: answer(wall, 'wall_height'),
    thickness: answer(wall, 'wall_thickness'),
    exposure: wall.exposure,
    openings: [...wall.doors, ...wall.windows].map((opening) => ({
      ...opening,
      name: answer(opening, `${opening.type}_label`),
    })),
    beams: wall.beams.map((beam) => ({
      ...beam,
      name: answer(beam, 'wall_beam_identifier'),
      kind: selectedChoice(beam.values?.wall_beam_band)?.value,
    })),
  };
}

function normalizeFloor(floor) {
  const choice = floor.values.floor_name;
  const label = choiceLabel(choice);
  const numberField = { upper_floor: 'floor_upper_number', basement: 'floor_basement_number' }[
    choice?.choice?.[0]?.value
  ];
  const number = floor.values[numberField];
  return {
    id: floor.id,
    name: label && number != null && number !== '' ? `${label} ${number}` : label,
    elevation: floor.values.floor_elevation,
    walls: floor.walls.map(normalizeWall),
    rooms: floor.rooms.map(normalizeRoom),
  };
}

export function readPlan(plan) {
  const compact = plan?.format === 'building-plan-geometry' && plan.version === 1;
  const full = plan?.format === undefined && plan?.version === 2 && plan.source?.sectionKey;
  if (
    !(compact || full) ||
    plan.unit !== 'm' ||
    plan.axes !== 'x-right-y-down' ||
    !Array.isArray(plan.floors)
  ) {
    throw new TypeError(
      'Expected a metric form0 full plan (v2) or compact building-plan-geometry export (v1).'
    );
  }
  return { source: plan.source, floors: compact ? plan.floors : plan.floors.map(normalizeFloor) };
}
