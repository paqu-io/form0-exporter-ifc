<p align="center">
  <img src=".github/assets/form0-icon.svg" alt="form0 icon" width="100" />
</p>

<h1 align="center">form0-exporter-ifc</h1>

<p align="center">
  Export a form0 BuildingPlan to IFC4 or IFC2x3.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/form0-exporter-ifc"><img alt="npm version" src="https://img.shields.io/npm/v/form0-exporter-ifc"></a>
  <a href="https://www.npmjs.com/package/form0-exporter-ifc"><img alt="npm downloads" src="https://img.shields.io/npm/dm/form0-exporter-ifc"></a>
  <a href="https://github.com/paqu-io/form0-exporter-ifc/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/paqu-io/form0-exporter-ifc/actions/workflows/ci.yml/badge.svg"></a>
  <a href="./LICENSE"><img alt="MIT License" src="https://img.shields.io/npm/l/form0-exporter-ifc"></a>
  <a href="https://docs.form0.dev"><img alt="Documentation" src="https://img.shields.io/badge/docs-docs.form0.dev-2563eb"></a>
  <a href="https://form0.dev"><img alt="Website" src="https://img.shields.io/badge/site-form0.dev-0f172a"></a>
  <img alt="npm last update" src="https://img.shields.io/npm/last-update/form0-exporter-ifc">
  <a href="https://socket.dev/npm/package/form0-exporter-ifc"><img alt="Socket" src="https://socket.dev/api/badge/npm/package/form0-exporter-ifc"></a>
</p>

> [!NOTE]
> form0 is in active development. Releases before 1.0 may include breaking changes. Pin your
> versions and review the release notes when upgrading.

`form0-exporter-ifc` is a Node.js library for applications and tools that need to exchange
surveyed building geometry. It accepts the full or compact BuildingPlan JSON from `form0-core`
and returns IFC text and export diagnostics.

## 📦 Installation

```bash
npm install form0-exporter-ifc
```

Use Node.js 22 or newer. The package only needs the plan JSON. If your application starts from a
form0 record, use a version of `form0-core` that exports `exportBuildingPlanGeometry` or
`exportBuildingPlan` and pass the matching form schema along with the saved record.

## 🚀 Usage

```js
import { readFile, writeFile } from 'node:fs/promises';
import { convertBuildingPlanToIfc } from 'form0-exporter-ifc';

const plan = JSON.parse(await readFile('plan-compact.json', 'utf8'));
const { ifc, schema, diagnostics } = convertBuildingPlanToIfc(plan);

await writeFile('building.ifc', ifc, { flag: 'wx' });
console.log(`Exported ${schema}`);
for (const { code, path, message } of diagnostics) {
  console.warn(`[${code}] ${path.join('/')} — ${message}`);
}
```

Pass `{ schema: 'IFC2X3' }` as the second argument to request the compatibility format.
IFC4 is the default. Accepted inputs are the full BuildingPlan v2 export and compact
`building-plan-geometry` v1 export, in metres. The converter takes care of the plan-to-IFC
coordinate transform. The caller owns input files, downloads, and how diagnostics are shown.

### Use from form0-cli

The standalone CLI command is `form0 export ifc`. From an interactive `form0>` prompt, use
`export ifc` with the same arguments. The CLI is being migrated to this package after its first
npm release.

```bash
npm install -g form0-cli
form0 export ifc plan-compact.json -o building.ifc
form0 export ifc plan-full.json --schema IFC2X3 -o building-compatible.ifc
```

## IFC content and compatibility

The exporter writes storeys, spaces, wall bodies, room-to-wall relationships, hosted doors and
windows, beams, and columns with usable recorded geometry. It reports omitted geometry and
nominal door or window panel depths. Full-span, full-width wall beams follow their host
footprints around corners. Hosted apertures cut through overlapping wall beams at their
recorded position and height.

For IFC2x3, eligible rectangular walls use `IfcWallStandardCase` with the actual body span. An
isolated pair of equal-height, equal-thickness walls with matching mitred ends can also use
`IfcWallStandardCase` with an explicit path connection. The survey axis length is retained in
`Form0_WallSurvey.SurveyAxisLength` when that span differs. Other wall profiles retain their solids
as `IfcWall` and produce a diagnostic. Native wall editing in a receiving app depends on its
importer and the wall representation.

The shared-wall IFC2x3 fixture has been tested with native wall and hosted-door edits in
Revit 2023.1. The IFC4 fixture has been tested in BIMCraft. More detailed results depend on
the app version and import workflow. [Autodesk IFC workflow guidance](https://help.autodesk.com/cloudhelp/2023/ENU/Revit-DocumentPresent/files/GUID-6708CFD6-0AD7-461F-ADE8-6527423EC895.htm)

## Development and release checks

```bash
npm ci
npm run release:check
```

The publish workflow checks the release tag against `package.json`, runs the release checks,
and publishes the package using the repository's `NPM_TOKEN`. Prereleases use the npm
`next` tag.

## 📚 Documentation

- [form0 documentation](https://docs.form0.dev)
- [form0-core](https://github.com/paqu-io/form0-core)
- [form0-cli](https://github.com/paqu-io/form0-cli)

## 🤝 Support and contributing

See [Support](./SUPPORT.md), [Contributing](./CONTRIBUTING.md), and [Security](./SECURITY.md).

If you find form0 ecosystem useful, a ⭐ on GitHub or a mention
in your project would be greatly appreciated.
It helps others discover the project!

## 📄 License

[MIT](./LICENSE)
