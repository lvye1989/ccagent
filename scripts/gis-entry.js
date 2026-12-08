import "ol/ol.css";
import { registerAmapProjection } from "../web/gis-amap-coordinates.js";

registerAmapProjection();

export { default as Map } from "ol/Map.js";
export { default as View } from "ol/View.js";
export { default as Feature } from "ol/Feature.js";
export { default as TileLayer } from "ol/layer/Tile.js";
export { default as VectorLayer } from "ol/layer/Vector.js";
export { default as VectorSource } from "ol/source/Vector.js";
export { default as OSM } from "ol/source/OSM.js";
export { default as GeoJSON } from "ol/format/GeoJSON.js";
export { default as Point } from "ol/geom/Point.js";
export { default as LineString } from "ol/geom/LineString.js";
export { default as Polygon } from "ol/geom/Polygon.js";
export { default as Draw, createBox } from "ol/interaction/Draw.js";
export { default as Modify } from "ol/interaction/Modify.js";
export { default as DragBox } from "ol/interaction/DragBox.js";
export { default as ScaleLine } from "ol/control/ScaleLine.js";
export { default as Style } from "ol/style/Style.js";
export { default as Fill } from "ol/style/Fill.js";
export { default as Stroke } from "ol/style/Stroke.js";
export { default as CircleStyle } from "ol/style/Circle.js";
export { fromLonLat, toLonLat, transform, transformExtent, getPointResolution } from "ol/proj.js";
export { AMAP_PROJECTION } from "../web/gis-amap-coordinates.js";
