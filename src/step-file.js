import { createHash } from 'node:crypto';

const guidAlphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$';
const guid = (input) => {
  const hash = createHash('sha256').update(input).digest('hex').slice(0, 32);
  let value = BigInt(`0x${hash}`);
  let result = '';
  for (let i = 0; i < 22; i++) {
    result = guidAlphabet[Number(value & 63n)] + result;
    value >>= 6n;
  }
  return result;
};

export function literal(value) {
  if (value == null) return '$';
  const encoded = String(value).replace(/'|[^ -~]|\\/gu, (character) => {
    if (character === "'") return "''";
    const code = character.codePointAt(0);
    const bytes = code <= 0xffff ? 2 : 4;
    const hex = code
      .toString(16)
      .padStart(bytes * 2, '0')
      .toUpperCase();
    return `\\X${bytes}\\${hex}\\X0\\`;
  });
  return `'${encoded}'`;
}

export const enumeration = (value) => `.${value}.`;
export const list = (items) => `(${items.join(',')})`;
export function real(value) {
  if (!Number.isFinite(value)) throw new TypeError('Invalid IFC numeric value.');
  const [mantissa, exponent] = String(Number(value.toFixed(10))).split('e');
  const decimal = mantissa.includes('.') ? mantissa : mantissa + '.';
  return exponent == null ? decimal : `${decimal}E${exponent}`;
}

export function createStepFile(schema, identity) {
  const entities = [];
  const keys = new Set();
  const add = (type, ...args) => {
    entities.push(`#${entities.length + 1}=${type.toUpperCase()}${list(args)};`);
    return `#${entities.length}`;
  };
  const point = (coordinates) => add('IfcCartesianPoint', list(coordinates.map(real)));
  const direction = (coordinates) => add('IfcDirection', list(coordinates.map(real)));
  const axis = (coordinates = [0, 0, 0], heading = [1, 0, 0]) =>
    add('IfcAxis2Placement3D', point(coordinates), direction([0, 0, 1]), direction(heading));
  const place = (parent = '$', coordinates, heading) =>
    add('IfcLocalPlacement', parent, axis(coordinates, heading));

  const isIfc4 = schema === 'IFC4';
  let owner = '$';
  if (!isIfc4) {
    const organization = add('IfcOrganization', '$', literal('form0'), '$', '$', '$');
    const person = add('IfcPerson', '$', literal('form0'), '$', '$', '$', '$', '$', '$');
    const user = add('IfcPersonAndOrganization', person, organization, '$');
    const application = add(
      'IfcApplication',
      organization,
      literal('1'),
      literal('form0'),
      literal('form0')
    );
    owner = add('IfcOwnerHistory', user, application, '$', '.NOCHANGE.', '$', '$', '$', '0');
  }
  const root = (type, key, name, description, ...attrs) => {
    const uniqueKey = JSON.stringify(key);
    if (keys.has(uniqueKey))
      throw new TypeError(`Duplicate plan identity for ${type}: ${uniqueKey}`);
    keys.add(uniqueKey);
    const id = guid(JSON.stringify([identity, key]));
    return add(type, literal(id), owner, literal(name), literal(description), ...attrs);
  };

  const context = add(
    'IfcGeometricRepresentationContext',
    '$',
    literal('Model'),
    '3',
    '1.E-8',
    axis(),
    '$'
  );
  const subcontext = (name, view) =>
    add(
      'IfcGeometricRepresentationSubContext',
      literal(name),
      literal('Model'),
      '*',
      '*',
      '*',
      '*',
      context,
      '$',
      enumeration(view),
      '$'
    );
  const bodyContext = subcontext('Body', 'MODEL_VIEW');
  const axisContext = subcontext('Axis', 'GRAPH_VIEW');
  const polyline = (coordinates) => add('IfcPolyline', list(coordinates.map(point)));
  const axisRepresentation = (start, end) =>
    add(
      'IfcShapeRepresentation',
      axisContext,
      literal('Axis'),
      literal('Curve2D'),
      list([
        polyline([
          [start, 0],
          [end, 0],
        ]),
      ])
    );
  const layeredBody = (layers) => {
    const solidRefs = layers.flatMap(({ polygons, base = 0, height }) =>
      polygons.map(([outer, ...holes]) => {
        const profile = holes.length
          ? add(
              'IfcArbitraryProfileDefWithVoids',
              '.AREA.',
              '$',
              polyline(outer),
              list(holes.map(polyline))
            )
          : add('IfcArbitraryClosedProfileDef', '.AREA.', '$', polyline(outer));
        return add(
          'IfcExtrudedAreaSolid',
          profile,
          axis([0, 0, base]),
          direction([0, 0, 1]),
          real(height)
        );
      })
    );
    return add(
      'IfcShapeRepresentation',
      bodyContext,
      literal('Body'),
      literal('SweptSolid'),
      list(solidRefs)
    );
  };
  const body = (polygons, height) => layeredBody([{ polygons, height }]);
  const shape = (...representations) =>
    add('IfcProductDefinitionShape', '$', '$', list(representations));
  const units = add(
    'IfcUnitAssignment',
    list(
      [
        ['LENGTHUNIT', 'METRE'],
        ['AREAUNIT', 'SQUARE_METRE'],
        ['VOLUMEUNIT', 'CUBIC_METRE'],
      ].map(([kind, unit]) => add('IfcSIUnit', '*', enumeration(kind), '$', enumeration(unit)))
    )
  );

  function serialize() {
    return [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_DESCRIPTION(('form0 BuildingPlan exchange'),'2;1');",
      "FILE_NAME('form0.ifc','1970-01-01T00:00:00',('form0'),('form0'),'form0','form0','');",
      `FILE_SCHEMA(('${schema}'));`,
      'ENDSEC;',
      'DATA;',
      ...entities,
      'ENDSEC;',
      'END-ISO-10303-21;',
      '',
    ].join('\n');
  }

  return {
    add,
    root,
    place,
    body,
    layeredBody,
    shape,
    context,
    units,
    axisRepresentation,
    serialize,
  };
}
