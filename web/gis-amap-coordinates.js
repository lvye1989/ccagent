import Projection from "ol/proj/Projection.js";
import { addCoordinateTransforms, addProjection, get } from "ol/proj.js";
import { EXTENT, WORLD_EXTENT, fromEPSG4326, toEPSG4326 } from "ol/proj/epsg3857.js";

export const AMAP_PROJECTION = "GCJ02:3857";

const RAD = Math.PI / 180;
const KRASOVSKY_SEMIMAJOR = 6378245;
const KRASOVSKY_ECCENTRICITY_SQUARED = 0.006693421622965943;
const INVERSE_TOLERANCE = 1e-10;

function inOffsetRegion(longitude, latitude) {
  return longitude >= 72.004 && longitude <= 137.8347 && latitude >= 0.8293 && latitude <= 55.8271;
}

// Empirical GCJ-02 displacement from the published approximation.
// https://iecscience.org/uploads/proceedings/2019021009HOST2019/A6pCuLaXrVWKG8tP4yCEdu1AtME0wx71EPvJjAqR.pdf
function displacement(longitude, latitude) {
  const x = longitude - 105;
  const y = latitude - 35;
  const sqrtX = Math.sqrt(Math.abs(x));
  const commonWave = (20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2 / 3;
  const north = -100 + 2 * x + 3 * y + 0.2 * y ** 2 + 0.1 * x * y + 0.2 * sqrtX + commonWave
    + (20 * Math.sin(y * Math.PI) + 40 * Math.sin(y * Math.PI / 3)) * 2 / 3
    + (160 * Math.sin(y * Math.PI / 12) + 320 * Math.sin(y * Math.PI / 30)) * 2 / 3;
  const east = 300 + x + 2 * y + 0.1 * x ** 2 + 0.1 * x * y + 0.1 * sqrtX + commonWave
    + (20 * Math.sin(x * Math.PI) + 40 * Math.sin(x * Math.PI / 3)) * 2 / 3
    + (150 * Math.sin(x * Math.PI / 12) + 300 * Math.sin(x * Math.PI / 30)) * 2 / 3;

  const latitudeRadians = latitude * RAD;
  const eccentricity = 1 - KRASOVSKY_ECCENTRICITY_SQUARED * Math.sin(latitudeRadians) ** 2;
  const primeVertical = KRASOVSKY_SEMIMAJOR / Math.sqrt(eccentricity);
  const meridional = primeVertical * (1 - KRASOVSKY_ECCENTRICITY_SQUARED) / eccentricity;
  return [east / (primeVertical * Math.cos(latitudeRadians) * RAD), north / (meridional * RAD)];
}

export function wgs84ToGcj02([longitude, latitude]) {
  if (!inOffsetRegion(longitude, latitude)) return [longitude, latitude];
  const [longitudeOffset, latitudeOffset] = displacement(longitude, latitude);
  return [longitude + longitudeOffset, latitude + latitudeOffset];
}

export function gcj02ToWgs84([longitude, latitude]) {
  if (!inOffsetRegion(longitude, latitude)) return [longitude, latitude];
  let wgsLongitude = longitude;
  let wgsLatitude = latitude;
  // Refine until the forward projection reproduces the requested GCJ-02 coordinate.
  for (let i = 0; i < 8; i++) {
    const [longitudeOffset, latitudeOffset] = displacement(wgsLongitude, wgsLatitude);
    const nextLongitude = longitude - longitudeOffset;
    const nextLatitude = latitude - latitudeOffset;
    if (Math.max(Math.abs(nextLongitude - wgsLongitude), Math.abs(nextLatitude - wgsLatitude)) < INVERSE_TOLERANCE) {
      return inOffsetRegion(nextLongitude, nextLatitude) ? [nextLongitude, nextLatitude] : [longitude, latitude];
    }
    wgsLongitude = nextLongitude;
    wgsLatitude = nextLatitude;
  }
  return inOffsetRegion(wgsLongitude, wgsLatitude) ? [wgsLongitude, wgsLatitude] : [longitude, latitude];
}

export function registerAmapProjection() {
  if (get(AMAP_PROJECTION)) return;
  const projection = new Projection({
    code: AMAP_PROJECTION,
    units: "m",
    extent: EXTENT,
    worldExtent: WORLD_EXTENT,
    global: true,
  });
  const project = point => fromEPSG4326(wgs84ToGcj02(point));
  const unproject = point => gcj02ToWgs84(toEPSG4326(point));
  addProjection(projection);
  addCoordinateTransforms("EPSG:4326", projection, project, unproject);
  addCoordinateTransforms("EPSG:3857", projection,
    point => project(toEPSG4326(point)),
    point => fromEPSG4326(unproject(point)),
  );
}
