# CCAGENT GIS 平台

从左侧进入 CAD 工作台，再点击工具栏「空间句法」右侧的「GIS」。可以在 OpenStreetMap 或高德底图上叠加 CAD 和空间句法结果。再次点击「GIS」回到 CAD 画布。矢量显示与绘制由 OpenLayers 提供。 [OpenLayers](https://openlayers.org/) · [OpenStreetMap 版权](https://www.openstreetmap.org/copyright)

## 加载高德地图

在「地图图层 → 底图」选择「高德地图」。首次使用时，在「配置高德地图」填写高德开放平台的 Web 端（JS API）Key 和对应的安全密钥，再点击「保存并加载」。配置属于当前 CCAGENT 账户，安全密钥由本机服务保存。如果 Key 设置了域名白名单，请加入当前 CCAGENT 的访问主机名，例如 `127.0.0.1`。 [高德 JS API 准备工作](https://lbs.amap.com/api/javascript-api-v2/prerequisites) · [安全密钥配置](https://lbs.amap.com/api/javascript-api-v2/guide/abc/jscode)

切换底图时，CAD、空间句法、草图和兴趣点会自动切换显示坐标。配准控制点、POI 查询范围和 GeoJSON 导出继续使用 WGS 84。高德显示采用 GCJ-02 坐标转换，POI 查询来源仍由查询结果标明。 [高德坐标转换说明](https://lbs.amap.com/api/javascript-api-v2/guide/transform/convertfrom)

## 先用什刹海示例

点击「加载什刹海示例」。示例使用北京什刹海烟袋斜街附近的 34 段 OpenStreetMap 中心线路径，加载时在浏览器内用当前空间句法引擎计算 400 米和 800 米网络半径的结果。CAD 轮廓和句法着色共用同一组控制点，可切换半径和指标。 [试点区域](https://www.openstreetmap.org/?mlat=39.9381&mlon=116.3888#map=17/39.9381/116.3888)

选中「框选 POI」后在地图上拖出矩形。在线查询走 OpenStreetMap Overpass，一次最多查询 6 平方公里并返回最多 250 条。公共服务限流或暂不可用时，完全处在示例范围内的框选可读取 2026-12-08 的本地 OSM 节点快照。查询结果会标明来源。试点数据按 ODbL 1.0 提供。 [Overpass API](https://wiki.openstreetmap.org/wiki/Overpass_API) · [开放数据库许可证](https://opendatacommons.org/licenses/odbl/1-0/)

## 配准自己的 CAD

1. 在 CAD 模型空间打开图纸，完成所需的空间句法分析。
2. 进入 GIS 平台，点击「读取当前 CAD」。为同两个地物点填写 CAD 的 X/Y 和地图的 WGS84 经度/纬度。地图位置可直接选点。
3. 图纸单位已知时可锁定每图纸单位对应的米数，查看第二控制点的残差。也可按两组控制点拟合统一比例。配准适用于距第一个地理控制点 20 公里以内的局部范围。需要工程精度时，用独立的检查点核查成果。
4. 点击「叠加空间句法」读取同一图纸版本的结果。图纸修改后，重新读取并重新分析。

配准采用 WGS84 局部东向和北向的米制坐标，Web Mercator 用于地图渲染。绘线和绘面的结果可以下载为 WGS84 GeoJSON。完成配准后也可以反算回 CAD 坐标，下载为包含 `GIS_SKETCH` 图层的 DXF。
