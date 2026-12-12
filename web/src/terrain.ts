// The improved 3D terrain ("?terrain=new"):
//  - inside the built areas: pre-built LiDAR HD tiles with lighting normals (web/public/terrain,
//    made by `python -m aravis terrain-tiles`), so the browser only has to display them;
//  - elsewhere: tiles made in the background workers from Mapterhorn, same datum and normals.
// Heights are WGS84 ellipsoid heights (IGN69 altitude + RAF20), as Cesium expects.
import * as Cesium from "cesium";
import { CREDITS, TERRAIN_TILES_URL } from "./config.ts";
import { FALLBACK_GRID, geoRect } from "./geoterrain.ts";
import { runTile, tileBusy } from "./tiles.ts";

/** Deepest level made in the browser outside the built areas (about 53 m x 76 m tiles here). */
export const FALLBACK_MAX_LEVEL = 18;

export interface TerrainStats {
  prebuilt: number; // tiles shown from the pre-built set
  fallback: number; // tiles made in the browser
  fallbackMs: number; // total time spent making them (worker + this thread)
  failed: number;
  builtLayer: boolean; // whether web/public/terrain/layer.json was found
}

const ellipsoid = Cesium.Ellipsoid.WGS84;

interface Range {
  startX: number;
  endX: number;
  startY: number;
  endY: number;
}

/** Which pre-built tiles exist, from built.json (TMS rows turned into Cesium's rows, counted from the north). */
class BuiltTiles {
  private readonly levels: Range[][];
  readonly count: number;
  constructor(available: Range[][]) {
    this.levels = available.map((ranges, level) => {
      const rows = 2 ** level; // geographic scheme: 2^level rows
      return ranges.map((r) => ({ startX: r.startX, endX: r.endX, startY: rows - 1 - r.endY, endY: rows - 1 - r.startY }));
    });
    this.count = available.reduce((n, ranges) => n + ranges.reduce((m, r) => m + (r.endX - r.startX + 1) * (r.endY - r.startY + 1), 0), 0);
  }
  has(x: number, y: number, level: number): boolean {
    const ranges = this.levels[level];
    if (!ranges) return false;
    for (const r of ranges) if (x >= r.startX && x <= r.endX && y >= r.startY && y <= r.endY) return true;
    return false;
  }
}
const occluder = new Cesium.EllipsoidalOccluder(ellipsoid);

/** Indices and edge lists of the regular grid used by the browser-made tiles (rows north to south). */
function gridTopology(n: number) {
  const indices = Cesium.TerrainProvider.getRegularGridIndices(n, n) as Uint16Array;
  const west = new Uint16Array(n), south = new Uint16Array(n), east = new Uint16Array(n), north = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    west[i] = i * n;
    east[i] = i * n + n - 1;
    north[i] = i;
    south[i] = (n - 1) * n + i;
  }
  // Cesium reads these as typed arrays too (its own quantized-mesh loader passes Uint16Array); its typings say number[].
  const list = (a: Uint16Array) => a as unknown as number[];
  return { indices, west: list(west), south: list(south), east: list(east), north: list(north) };
}

/** u, v of a regular grid with every height at the minimum (used when a coarse tile cannot be made). */
function flatGrid(n: number): Uint16Array {
  const q = new Uint16Array(3 * n * n);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      q[r * n + c] = Math.round((c / (n - 1)) * 32767);
      q[n * n + r * n + c] = Math.round(((n - 1 - r) / (n - 1)) * 32767);
    }
  }
  return q;
}

export class AravisTerrainProvider {
  readonly tilingScheme = new Cesium.GeographicTilingScheme({ ellipsoid });
  readonly hasWaterMask = false;
  // Cesium uses normals for all tiles of a terrain source or for none: both kinds of tile carry them.
  readonly hasVertexNormals = true;
  readonly errorEvent = new Cesium.Event();
  readonly credit: Cesium.Credit;
  readonly availability = undefined;
  readonly stats: TerrainStats;
  private readonly inner: Cesium.CesiumTerrainProvider | null;
  private readonly built: BuiltTiles | null;
  private readonly levelZeroError: number;
  private readonly grid = gridTopology(FALLBACK_GRID);

  private constructor(inner: Cesium.CesiumTerrainProvider | null, built: BuiltTiles | null) {
    this.inner = inner;
    this.built = inner ? built : null;
    this.credit = new Cesium.Credit(`${CREDITS.terrain}. Heights: IGN RAF20`);
    this.levelZeroError = Cesium.TerrainProvider.getEstimatedLevelZeroGeometricErrorForAHeightmap(
      ellipsoid, 65, this.tilingScheme.getNumberOfXTilesAtLevel(0),
    );
    this.stats = { prebuilt: 0, fallback: 0, fallbackMs: 0, failed: 0, builtLayer: !!this.built };
  }

  /** Opens the pre-built tiles if they exist; without them every tile is made in the browser. */
  static async create(): Promise<AravisTerrainProvider> {
    let inner: Cesium.CesiumTerrainProvider | null = null;
    let built: BuiltTiles | null = null;
    try {
      // layer.json also lists the ancestors of the built tiles (Cesium's index needs them); built.json lists what exists.
      const res = await fetch(`${TERRAIN_TILES_URL}built.json`, { cache: "no-cache" });
      if (!res.ok) throw new Error(`built.json: HTTP ${res.status}`);
      built = new BuiltTiles((await res.json()).available);
      inner = await Cesium.CesiumTerrainProvider.fromUrl(TERRAIN_TILES_URL, { requestVertexNormals: true, ellipsoid });
    } catch (e) {
      console.warn(`No pre-built terrain at ${TERRAIN_TILES_URL} (run python -m aravis terrain-tiles). Using Mapterhorn everywhere.`, e);
    }
    return new AravisTerrainProvider(inner, built);
  }

  getLevelMaximumGeometricError(level: number): number {
    return this.levelZeroError / 2 ** level;
  }

  private prebuilt(x: number, y: number, level: number): boolean {
    return !!this.built && this.built.has(x, y, level);
  }

  getTileDataAvailable(x: number, y: number, level: number): boolean {
    if (this.prebuilt(x, y, level)) return true;
    // Below the deepest pre-built level, Cesium refines the pre-built tile itself (upsampling) rather
    // than switching to a coarser browser-made tile.
    for (let l = level - 1, xx = x >> 1, yy = y >> 1; l >= 0; l--, xx >>= 1, yy >>= 1) {
      if (this.prebuilt(xx, yy, l)) return false;
    }
    return level <= FALLBACK_MAX_LEVEL;
  }

  loadTileDataAvailability(): undefined {
    return undefined;
  }

  requestTileGeometry(x: number, y: number, level: number, request?: Cesium.Request): Promise<Cesium.TerrainData> | undefined {
    if (this.prebuilt(x, y, level)) {
      const p = this.inner!.requestTileGeometry(x, y, level, request);
      return p?.then((d) => {
        this.stats.prebuilt++;
        return d;
      });
    }
    if (tileBusy("geo")) return undefined; // "busy": Cesium asks again on a later frame
    const t0 = performance.now();
    return runTile({ kind: "geo", z: level, x, y, n: FALLBACK_GRID }).then((r) => {
      if (!r.geo) {
        this.stats.failed++;
        // Cesium needs the coarsest tiles to draw anything: give it a flat one; deeper tiles fall back to their parent.
        if (level === 0) return this.fromGrid(x, y, level, flatGrid(FALLBACK_GRID), new Uint8Array(2 * FALLBACK_GRID ** 2).fill(128), 0, 0);
        throw new Error(r.error ?? "no terrain");
      }
      const data = this.fromGrid(x, y, level, r.geo.quantized, r.geo.normals, r.geo.min, r.geo.max);
      this.stats.fallback++;
      this.stats.fallbackMs += performance.now() - t0;
      return data;
    });
  }

  private fromGrid(x: number, y: number, level: number, quantized: Uint16Array, normals: Uint8Array, min: number, max: number) {
    const rect = geoRect(level, x, y);
    const rectangle = Cesium.Rectangle.fromDegrees(rect.west, rect.south, rect.east, rect.north);
    const obb = Cesium.OrientedBoundingBox.fromRectangle(rectangle, min, max, ellipsoid);
    const sphere = Cesium.BoundingSphere.fromOrientedBoundingBox(obb);
    const corners = Cesium.OrientedBoundingBox.computeCorners(obb);
    // For the few tiles too big to have a horizon point (a quarter of the Earth), use one that is never hidden.
    const horizon =
      occluder.computeHorizonCullingPointPossiblyUnderEllipsoid(obb.center, corners, min) ??
      Cesium.Cartesian3.multiplyByScalar(Cesium.Cartesian3.normalize(obb.center, new Cesium.Cartesian3()), 10, new Cesium.Cartesian3());
    const skirt = this.getLevelMaximumGeometricError(level) * 5;
    const g = this.grid;
    return new Cesium.QuantizedMeshTerrainData({
      quantizedVertices: quantized,
      encodedNormals: normals,
      indices: g.indices,
      minimumHeight: min,
      maximumHeight: max,
      boundingSphere: sphere,
      orientedBoundingBox: obb,
      horizonOcclusionPoint: horizon,
      westIndices: g.west,
      southIndices: g.south,
      eastIndices: g.east,
      northIndices: g.north,
      westSkirtHeight: skirt,
      southSkirtHeight: skirt,
      eastSkirtHeight: skirt,
      northSkirtHeight: skirt,
      childTileMask: 15,
    });
  }
}
