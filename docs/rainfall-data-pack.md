# 雨水回用降雨数据

雨水逐日模拟可以使用项目 CSV、工作区离线数据包或工具内置的数据。上传 CSV 后优先使用上传的数据。使用离线数据包时，工具先查找完整地名，再用最长的行政区名称匹配项目地址。结果显示所用数据和代表格点。

## 内置数据

内置中国大陆 31 个省级行政区的省会、自治区首府和直辖市，并保留辉县，共 32 个地点。各地点包含 2016 年 1 月 1 日至 2025 年 12 月 31 日的 3,653 个日值。数据来自北京师范大学团队发布的 CHM_PRE V2.1.1。日值采用北京时间前一日 20 时至当日 20 时的累计降水量，单位为毫米。工具按各城代表坐标选取最近的 0.1° 格点，数值保留到 0.001 毫米。项目有更合适的测站实测数据时，可以导入该项目的数据。 [代表坐标和地名别称](../scripts/rainfall-capital-points.csv) · [原始数据 DOI](https://doi.org/10.5281/zenodo.20378336) · [Hu 等，2025](https://doi.org/10.5194/essd-17-3987-2025) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)

源数据可从国家青藏高原科学数据中心取得。应用运行时直接使用已经生成的数据包。 [国家青藏高原科学数据中心](https://data.tpdc.ac.cn/en/data/e5c335d9-cbb9-48a6-ba35-d67dd614bb8c)

## 导入项目 CSV

将逐日数据导出为 UTF-8 CSV，表头为 `date,mm`，日期用 `YYYY-MM-DD`。至少提供从 1 月 1 日至 12 月 31 日的一整年，连续多年也可。实际无雨填 `0`，缺测日应从原始记录补齐。

```csv
date,mm
2025-01-01,0
2025-01-02,1.8
```

## 添加离线城市

将 `manifest.json` 和各地区的 CSV 放在所选工作区的 `.ccagent/energy/rainfall`，或将 `CCAGENT_RAINFALL_PACK` 指向数据包目录。每个来源或地区使用可追溯的名称和站点位置，给出实际使用的地名别称。

```json
{
  "version": 1,
  "label": "项目确认的逐日雨量记录",
  "sourceUrl": "file:///project/precipitation-report.pdf",
  "locations": [
    { "city": "示例市", "aliases": ["示例省示例市"], "location": "示例市项目雨量站", "file": "station.csv" }
  ]
}
```

也可以从 CHM_PRE 逐年 NetCDF 制作离线包。准备 `points.csv`，列为 `city,latitude,longitude,aliases`。经纬度采用 WGS84，多个别称用 `|` 分隔。先在负责数据制作的 Python 环境安装 `h5py`，再执行以下命令。运行应用的机器只需要生成的 `manifest.json`。

```powershell
python scripts/build-rainfall-pack.py --archive C:/data/CHM_PRE --points points.csv --output .ccagent/energy/rainfall/manifest.json
```

已有本地文件时使用 `--archive`。支持访问 Zenodo 的制作环境也可以改用 `--fetch-zenodo`，该方式只读取代表格点所需的字节范围。重现内置文件时，用 `--points scripts/rainfall-capital-points.csv` 并将输出设为 `src/energy/chm-pre-rainfall.json`。生成器默认取 2016–2025 年，可按同一数据版本调整起止年份。
