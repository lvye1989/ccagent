"""Slice city series from CC BY 4.0 CHM_PRE V2.1.1 NetCDF using h5py."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import csv
from datetime import date
import io
import json
from pathlib import Path
import re
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

import h5py
import numpy as np


SOURCE = "https://doi.org/10.5281/zenodo.20378336"
LICENSE = "https://creativecommons.org/licenses/by/4.0/"
LABEL = "CHM_PRE V2.1.1 逐日格点降水（北京时间 20 时日界）"
ATTRIBUTION = "Hu, J., Miao, C., Su, J., Zhang, Q., Gou, J., & Sun, Q. (2025), ESSD 17, 3987–4004, https://doi.org/10.5194/essd-17-3987-2025. CHM_PRE V2.1.1 nearest-grid point slices, rounded to 0.001 mm; CC BY 4.0."
EPOCH = date(1960, 1, 1)
RANGE = re.compile(rb"Content-Range: bytes (\d+)-(\d+)/\d+\r?\n", re.IGNORECASE)


class ArchivePrefix(io.BytesIO):
    def __init__(self, data):
        super().__init__(data)
        if data[:8] != b"\x89HDF\r\n\x1a\n" or data[8] not in (2, 3) or data[9] != 8:
            raise ValueError("Remote archive format changed. Use a local NetCDF archive.")
        self.archive_size = int.from_bytes(data[28:36], "little")

    def seek(self, offset, whence=0):
        if whence == io.SEEK_END:
            return super().seek(self.archive_size + offset)
        return super().seek(offset, whence)


def fetch_ranges(url, intervals):
    requested = dict(intervals)
    header = "bytes=" + ",".join(f"{start}-{end}" for start, end in intervals)
    request = Request(url, headers={"Range": header, "Accept-Encoding": "identity"})
    for attempt in range(4):
        try:
            with urlopen(request, timeout=25) as response:
                if response.status != 206:
                    raise RuntimeError("Archive server did not honor the byte range. Use a local NetCDF archive.")
                body = response.read()
                content_range = response.headers.get("Content-Range")
            break
        except (TimeoutError, URLError) as error:
            if attempt == 3 or isinstance(error, HTTPError) and error.code not in (429, 500, 502, 503, 504):
                raise
            retry_after = error.headers.get("Retry-After", "") if isinstance(error, HTTPError) else ""
            time.sleep(min(int(retry_after), 60) if retry_after.isdecimal() else 2 ** attempt)

    if len(intervals) == 1:
        start, end = intervals[0]
        if not content_range or not content_range.startswith(f"bytes {start}-{end}/") or len(body) != end - start + 1:
            raise ValueError("Unexpected archive range response.")
        return {start: body}

    results = {}
    index = 0
    while len(results) < len(requested):
        match = RANGE.search(body, index)
        if not match:
            raise ValueError("Archive response omitted requested byte ranges.")
        start, end = map(int, match.groups())
        if requested.get(start) != end or start in results:
            raise ValueError("Archive response did not match requested byte ranges.")
        index = match.end()
        if body[index:index + 2] == b"\r\n":
            index += 2
        elif body[index:index + 1] == b"\n":
            index += 1
        else:
            raise ValueError("Archive range has no header separator.")
        length = end - start + 1
        results[start] = body[index:index + length]
        if len(results[start]) != length:
            raise ValueError("Archive response ended inside a byte range.")
        index += length
    return results


def grid_metadata(dataset, year, points):
    rain = dataset["prec"]
    lat = dataset["lat"][:]
    lon = dataset["lon"][:]
    first_day = date(year, 1, 1)
    count = (date(year + 1, 1, 1) - first_day).days
    times = dataset["time"][:]
    if rain.shape != (count, len(lat), len(lon)) or not np.array_equal(times, np.arange((first_day - EPOCH).days, (first_day - EPOCH).days + count)):
        raise ValueError(f"CHM_PRE {year} does not have the expected daily calendar and grid.")
    cells = []
    for point in points:
        latitude = float(point["latitude"])
        longitude = float(point["longitude"])
        if not 18 <= latitude <= 54 or not 72 <= longitude <= 136:
            raise ValueError(f"{point['city']} lies outside the CHM_PRE grid.")
        y = int(np.argmin(abs(lat - latitude)))
        x = int(np.argmin(abs(lon - longitude)))
        cells.append((y, x, float(lat[y]), float(lon[x])))
    return rain, cells


def read_local(archive, year, points):
    with h5py.File(archive / f"CHM_PRE_V2_daily_{year}.nc", "r") as dataset:
        rain, cells = grid_metadata(dataset, year, points)
        return cells, [rain[:, y, x].tolist() for y, x, _, _ in cells]


def read_remote(year, points):
    url = f"https://zenodo.org/records/20378336/files/CHM_PRE_V2_daily_{year}.nc?download=1"
    # CHM_PRE V2.1.1 uses contiguous NetCDF4 arrays. HDF5 metadata and coordinates are at the front.
    prefix = fetch_ranges(url, [(0, 65_535)])[0]
    with h5py.File(ArchivePrefix(prefix), "r") as dataset:
        rain, cells = grid_metadata(dataset, year, points)
        byte_offset = rain.id.get_offset()
        item_size = rain.dtype.itemsize
        dtype = rain.dtype
        count, height, width = rain.shape
        if byte_offset is None or rain.chunks is not None or item_size != 8 or dtype.kind != "f":
            raise ValueError("Remote dataset layout changed. Use a local NetCDF archive.")

    positions = [
        [int(byte_offset + (((day * height) + y) * width + x) * item_size) for day in range(count)]
        for y, x, _, _ in cells
    ]
    offsets = sorted(set(position for point in positions for position in point))
    reads = [(offset, offset + item_size - 1) for offset in offsets]
    values = {}
    for start in range(0, len(reads), 240):
        values.update(fetch_ranges(url, reads[start:start + 240]))
    return cells, [[np.frombuffer(values[offset], dtype=dtype, count=1)[0] for offset in point] for point in positions]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    archive_mode = parser.add_mutually_exclusive_group(required=True)
    archive_mode.add_argument("--archive", type=Path, help="Directory with CHM_PRE_V2_daily_YEAR.nc files")
    archive_mode.add_argument("--fetch-zenodo", action="store_true", help="Read selected cells from the published archive using HTTP byte ranges")
    parser.add_argument("--points", type=Path, required=True, help="UTF-8 CSV with city,latitude,longitude,aliases (aliases pipe-separated)")
    parser.add_argument("--start", type=int, default=2016)
    parser.add_argument("--end", type=int, default=2025)
    parser.add_argument("--output", type=Path, required=True)
    options = parser.parse_args()
    if not 1960 <= options.start <= options.end <= 2025:
        parser.error("Select calendar years within the published 1960–2025 archive.")
    with options.points.open(encoding="utf-8-sig", newline="") as handle:
        points = list(csv.DictReader(handle))
    if not points:
        parser.error("Select at least one location.")

    def read_year(year):
        result = read_remote(year, points) if options.fetch_zenodo else read_local(options.archive, year, points)
        print(f"Read CHM_PRE {year} for {len(points)} locations.", flush=True)
        return result

    locations = [{"city": point["city"], "aliases": point.get("aliases", "").split("|") if point.get("aliases") else [], "mm": []} for point in points]
    with ThreadPoolExecutor(max_workers=4 if options.fetch_zenodo else 1) as pool:
        for cells, values in pool.map(read_year, range(options.start, options.end + 1)):
            for index, ((_, _, lat, lon), series) in enumerate(zip(cells, values)):
                location = locations[index]
                if not np.all(np.isfinite(series)) or np.any(np.asarray(series) < 0):
                    raise ValueError(f"{location['city']} has missing or invalid cells. Select a verified in-coverage coordinate.")
                position = f"{location['city']}代表格点（北纬 {lat:.2f}°，东经 {lon:.2f}°）"
                if location.setdefault("location", position) != position:
                    raise ValueError(f"Grid coordinates changed for {location['city']}.")
                location["mm"].extend(round(float(volume), 3) for volume in series)

    pack = {
        "version": 1,
        "label": LABEL,
        "sourceUrl": SOURCE,
        "licenseUrl": LICENSE,
        "attribution": ATTRIBUTION,
        "startYear": options.start,
        "endYear": options.end,
        "locations": locations,
    }
    options.output.parent.mkdir(parents=True, exist_ok=True)
    options.output.write_text(json.dumps(pack, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
