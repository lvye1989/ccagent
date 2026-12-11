import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { readRainfall } from './rainwater-data.js'

function dailyCsv(year = 2024): string {
  const lines = ['date,mm']
  for (let day = Date.UTC(year, 0, 1); day < Date.UTC(year + 1, 0, 1); day += 86_400_000) {
    const date = new Date(day).toISOString().slice(0, 10)
    lines.push(`${date},${date.endsWith('-02-29') ? '8.5' : '0'}`)
  }
  return lines.join('\n')
}

test('project CSV preserves a leap-day measurement and valid zero rainfall', async () => {
  const profile = await readRainfall({ city: '试点市', dailyRainCsv: `\uFEFF${dailyCsv()}` }, '.')
  assert.equal(profile.location, '试点市')
  assert.equal(profile.days.length, 366)
  assert.deepEqual(profile.years, [2024])
  assert.deepEqual(profile.days[0], { date: '2024-01-01', mm: 0 })
  assert.deepEqual(profile.days[59], { date: '2024-02-29', mm: 8.5 })
})

test('project CSV explicitly reports missing, duplicated, or invalid values', async () => {
  const city = '试点市'
  await assert.rejects(readRainfall({ city, dailyRainCsv: dailyCsv().replace('2024-02-29,8.5\n', '') }, '.'), /缺少 2024-02-29/)
  await assert.rejects(readRainfall({ city, dailyRainCsv: `${dailyCsv()}\n2024-02-29,2` }, '.'), /重复日期/)
  await assert.rejects(readRainfall({ city, dailyRainCsv: dailyCsv().replace('2024-02-29,8.5', '2024-02-30,8.5') }, '.'), /日期无效/)
  await assert.rejects(readRainfall({ city, dailyRainCsv: dailyCsv().replace('2024-02-29,8.5', '2024-02-29,') }, '.'), /降雨量无效/)
  await assert.rejects(readRainfall({ city, dailyRainCsv: 'date,mm\n2024-01-01,0' }, '.'), /完整日序列/)
})

test('offline pack resolves its exact alias and never falls back to a different city', async (context) => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'ccagent-rainfall-'))
  context.after(() => rm(workspace, { recursive: true, force: true }))
  const directory = path.join(workspace, '.ccagent', 'energy', 'rainfall')
  await mkdir(directory, { recursive: true })
  await writeFile(path.join(directory, 'manifest.json'), JSON.stringify({
    version: 1,
    label: '试点降雨文件',
    sourceUrl: 'https://example.com/dataset',
    startYear: 2025,
    endYear: 2025,
    locations: [
      { city: '试点市', aliases: ['甲省试点市'], location: '试点代表站', file: 'city.csv' },
      { city: '试点县', aliases: ['甲省试点市试点县'], location: '试点县代表格点', mm: Array(365).fill(1.2) },
    ],
  }))
  await writeFile(path.join(directory, 'city.csv'), dailyCsv(2025))
  const profile = await readRainfall({ city: ' 甲省 试点市 ' }, workspace)
  assert.equal(profile.label, '试点降雨文件')
  assert.equal(profile.location, '试点代表站')
  assert.equal(profile.sourceUrl, 'https://example.com/dataset')
  assert.equal((await readRainfall({ city: '甲省试点市测试大街1号' }, workspace)).location, '试点代表站')
  const county = await readRainfall({ city: '甲省试点市试点县新路10号' }, workspace)
  assert.equal(county.location, '试点县代表格点')
  assert.equal(county.days.at(-1)?.mm, 1.2)
  assert.deepEqual(profile.years, [2025])
  await assert.rejects(readRainfall({ city: '乙省试点市' }, workspace), /未覆盖 乙省试点市/)

  const override = await readRainfall({ city: '甲省试点市', dailyRainCsv: dailyCsv() }, workspace)
  assert.deepEqual(override.years, [2024])
})

test('bundled CHM_PRE profiles cover ten complete years at distinct verified grid cells', async () => {
  const [huiCounty, beijing] = await Promise.all([
    readRainfall({ city: '河南省新乡市辉县市东大街1号' }, '.'),
    readRainfall({ city: '北京' }, '.'),
  ])
  assert.equal(huiCounty.sourceUrl, 'https://doi.org/10.5281/zenodo.20378336')
  assert.match(huiCounty.location, /35\.45.*113\.75/)
  assert.match(beijing.location, /39\.95.*116\.45/)
  assert.deepEqual(huiCounty.years, Array.from({ length: 10 }, (_, index) => 2016 + index))
  assert.equal(huiCounty.days.length, 3653)
  assert.equal(beijing.days.length, 3653)
  assert.equal(huiCounty.days[0]?.date, '2016-01-01')
  assert.equal(huiCounty.days.at(-1)?.date, '2025-12-31')
  assert.notDeepEqual(huiCounty.days.map(day => day.mm), beijing.days.map(day => day.mm))
})

test('all mainland provincial centers have complete 2016–2025 bundled profiles', async (context) => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'ccagent-capital-rainfall-'))
  context.after(() => rm(workspace, { recursive: true, force: true }))
  const capitals = [
    '北京', '天津', '石家庄', '太原', '呼和浩特', '沈阳', '长春', '哈尔滨',
    '上海', '南京', '杭州', '合肥', '福州', '南昌', '济南', '郑州',
    '武汉', '长沙', '广州', '南宁', '海口', '重庆', '成都', '贵阳',
    '昆明', '拉萨', '西安', '兰州', '西宁', '银川', '乌鲁木齐',
  ]
  const years = Array.from({ length: 10 }, (_, index) => 2016 + index)
  for (const city of capitals) {
    const profile = await readRainfall({ city }, workspace)
    assert.ok(profile.location.startsWith(`${city}市代表格点`), city)
    assert.deepEqual(profile.years, years, city)
    assert.equal(profile.days.length, 3653, city)
    assert.equal(profile.days[0]?.date, '2016-01-01', city)
    assert.equal(profile.days.at(-1)?.date, '2025-12-31', city)
    assert.ok(profile.days.some(day => day.mm > 0), city)
    assert.equal(profile.sourceUrl, 'https://doi.org/10.5281/zenodo.20378336')
  }
  assert.match((await readRainfall({ city: '湖南省长沙' }, workspace)).location, /^长沙市代表格点/)
  assert.match((await readRainfall({ city: '广东广州市天河区' }, workspace)).location, /^广州市代表格点/)
})
