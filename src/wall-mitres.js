const midpoint = ([a, b]) => (a[0] + b[0]) / 2;
const distance = ([ax, ay], [bx, by]) => Math.hypot(ax - bx, ay - by);

function worldPoint(frame, [x, y]) {
  const [ox, oy] = frame.origin;
  const [tx, ty] = frame.heading;
  return [ox + x * tx - y * ty, oy + x * ty + y * tx];
}

const bounds = (points) =>
  points.reduce(
    ([left, bottom, right, top], [x, y]) => [
      Math.min(left, x),
      Math.min(bottom, y),
      Math.max(right, x),
      Math.max(top, y),
    ],
    [Infinity, Infinity, -Infinity, -Infinity]
  );

function mitredEnd({ wall, frame, footprint }, near) {
  if (footprint.length !== 1 || footprint[0].length !== 1) return null;
  const ring = footprint[0][0].slice(0, -1);
  if (ring.length !== 4) return null;

  const half = wall.thickness / 2;
  const sides = [-half, half].map((y) =>
    ring.filter((point) => near(point[1], y)).sort((a, b) => a[0] - b[0])
  );
  if (sides.some((side) => side.length !== 2)) return null;
  const ends = [0, 1].map((index) => sides.map((side) => side[index]));
  const oblique = ends.map(([a, b]) => !near(a[0], b[0]));
  if (oblique[0] === oblique[1]) return null;

  const span = ends.map(midpoint);
  const end = oblique.indexOf(true);
  if (!near(span[end], end === 0 ? 0 : frame.length)) return null;
  // Retain the exact saved endpoint at the joint. The square end follows the wall body.
  span[end] = end === 0 ? 0 : frame.length;
  return {
    wall,
    joint: end === 0 ? wall.axis.start : wall.axis.end,
    type: end === 0 ? 'ATSTART' : 'ATEND',
    edge: ends[end].map((point) => worldPoint(frame, point)),
    otherEnd: worldPoint(frame, [span[1 - end], 0]),
    span,
  };
}

function sharesEdge(a, b, near) {
  const [start, end] = a.edge;
  const [first, second] = b.edge;
  const same = (p, q) => near(distance(p, q), 0);
  if (!(same(start, first) && same(end, second)) && !(same(start, second) && same(end, first)))
    return false;

  const side = ([x, y]) =>
    (end[0] - start[0]) * (y - start[1]) - (end[1] - start[1]) * (x - start[0]);
  return side(a.otherEnd) * side(b.otherEnd) < 0;
}

/** Recognize an isolated pair of matching mitred end faces on equal wall profiles. */
export function findWallMitres(geometries, tolerance) {
  const near = (a, b) => Math.abs(a - b) <= tolerance;
  const usable = geometries
    .filter(({ problem }) => !problem)
    .map((entry) => ({
      ...entry,
      bounds: bounds(entry.footprint.flat(2).map((point) => worldPoint(entry.frame, point))),
    }));
  const ends = usable.map((entry) => mitredEnd(entry, near)).filter(Boolean);
  const connections = [];
  const spans = new Map();

  for (const [index, a] of ends.entries()) {
    for (const b of ends.slice(index + 1)) {
      if (
        !near(a.joint.x, b.joint.x) ||
        !near(a.joint.y, b.joint.y) ||
        !near(a.wall.thickness, b.wall.thickness) ||
        !near(a.wall.height, b.wall.height) ||
        !sharesEdge(a, b, near)
      )
        continue;

      const [left, bottom, right, top] = bounds(a.edge);
      const junctionHasAnotherWall = usable.some(({ wall, bounds: [x0, y0, x1, y1] }) => {
        if (wall === a.wall || wall === b.wall) return false;
        // An uncertain third contact keeps the original solids on the general-wall path.
        return (
          x1 >= left - tolerance &&
          x0 <= right + tolerance &&
          y1 >= bottom - tolerance &&
          y0 <= top + tolerance
        );
      });
      if (junctionHasAnotherWall) continue;

      spans.set(a.wall.id, a.span);
      spans.set(b.wall.id, b.span);
      connections.push([a, b]);
    }
  }
  return { spans, connections };
}
