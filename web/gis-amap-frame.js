const origin = window.location.origin;
const initialView = { center: [116.3924, 39.9431], zoom: 16 };
const zoomRange = [2, 20];
const loadFailed = "无法加载高德地图 JS API，请检查网络连接。";
const initializationFailed = "高德底图加载失败，请检查 Web 端（JS API）Key、安全密钥、域名白名单和网络连接。";
let view = initialView;
let map;
let startupTimer;
let failed = false;

function post(type, payload) {
  window.parent.postMessage({ type, ...payload }, origin);
}

function fail(message, reason) {
  if (failed) return;
  failed = true;
  clearTimeout(startupTimer);
  post("ccagent:amap:error", reason ? { message, reason } : { message });
  const previousMap = map;
  map = undefined;
  previousMap?.destroy();
}

function receiveView(event) {
  if (failed || event.origin !== origin || event.source !== window.parent) return;
  const data = event.data;
  if (data?.type !== "ccagent:amap:view" || !Array.isArray(data.center) || data.center.length !== 2) return;
  const [longitude, latitude] = data.center;
  if (!Number.isFinite(longitude) || Math.abs(longitude) > 180 ||
      !Number.isFinite(latitude) || Math.abs(latitude) > 90 || !Number.isFinite(data.zoom)) return;

  const zoom = Math.max(zoomRange[0], Math.min(zoomRange[1], data.zoom));
  if (view.zoom === zoom && view.center[0] === longitude && view.center[1] === latitude) return;
  view = { center: [longitude, latitude], zoom };
  if (!map) return;
  try {
    map.setZoomAndCenter(view.zoom, view.center, true);
  } catch {
    fail(initializationFailed);
  }
}

function loadSdk(key) {
  window._AMapSecurityConfig = { serviceHost: `${origin}/_AMapService` };
  const url = new URL("https://webapi.amap.com/maps");
  url.searchParams.set("v", "2.0");
  url.searchParams.set("key", key);
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = url.href;
    script.onload = resolve;
    script.onerror = reject;
    document.head.append(script);
  });
}

async function start() {
  startupTimer = setTimeout(() => fail(initializationFailed), 20_000);
  let config;
  try {
    const response = await fetch("/api/gis/amap/config", {
      headers: { "x-ccagent-web": "1" },
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) throw new Error();
    config = await response.json();
  } catch {
    return fail("无法读取高德地图配置，请确认 CCAGENT GIS 服务正在运行。");
  }
  if (failed) return;
  if (config?.configured === false) {
    return fail("请为 CCAGENT 配置高德 Web 端（JS API）Key 和安全密钥。", "unconfigured");
  }
  if (config?.configured !== true || typeof config.key !== "string" || !config.key) {
    return fail("无法读取高德地图配置，请检查 CCAGENT GIS 服务的配置。");
  }

  try {
    await loadSdk(config.key);
  } catch {
    return fail(loadFailed);
  }
  if (failed) return;

  try {
    map = new window.AMap.Map("amap-container", {
      center: view.center,
      zoom: view.zoom,
      zooms: zoomRange,
      viewMode: "2D",
      resizeEnable: true,
      animateEnable: false,
      dragEnable: false,
      keyboardEnable: false,
      doubleClickZoom: false,
      scrollWheel: false,
      touchZoom: false,
      jogEnable: false,
      rotateEnable: false,
      pitchEnable: false,
    });
    const ready = () => {
      if (failed) return;
      clearTimeout(startupTimer);
      map.off("complete", ready);
      post("ccagent:amap:ready");
    };
    map.on("complete", ready);
  } catch {
    fail(initializationFailed);
  }
}

if (window.parent !== window) {
  window.addEventListener("message", receiveView);
  void start();
}
