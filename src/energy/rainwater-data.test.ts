import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { readRainfall } from './rainwater-data.js'
import { RainfallDatabase } from './rainfall-database.js'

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

test('rainfall database exposes the national seed, year summaries and verified daily rows', async (context) => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'ccagent-rainfall-database-'))
  context.after(() => rm(workspace, { recursive: true, force: true }))
  const database = new RainfallDatabase(path.join(workspace, 'account-rainfall.json'), workspace)
  const listing = await database.query({ year: 2024 })
  assert.equal(listing.items?.filter(item => item.kind === 'bundled').length, 32)
  const result = await database.query({ query: '广东广州市天河区' })
  const guangzhou = result.items?.find(item => item.city === '广州市')
  assert(guangzhou)
  assert.equal(guangzhou.startDate, '2016-01-01')
  assert.equal(guangzhou.endDate, '2025-12-31')
  assert.deepEqual(guangzhou.completeYears, guangzhou.years)
  const detail = await database.query({ id: guangzhou.id, year: '2024', offset: '59', limit: '2' })
  const profile = await readRainfall({ city: '广州市' }, workspace)
  assert.equal(detail.totalDays, 366)
  assert.deepEqual(detail.days, profile.days.filter(day => day.date.startsWith('2024-')).slice(59, 61))
  assert.deepEqual(detail.annual?.find(row => row.year === 2024), {
    year: 2024, days: 366, mm: profile.days.filter(day => day.date.startsWith('2024-')).reduce((sum, day) => sum + day.mm, 0),
    complete: true,
  })
  assert.equal((await database.read({ city: '广东省广州市天河区' })).datasetId, guangzhou.id)
})

test('rainfall uploads are durable and idempotent, and a manual project CSV still takes precedence', async (context) => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'ccagent-rainfall-upload-'))
  context.after(() => rm(workspace, { recursive: true, force: true }))
  const file = path.join(workspace, 'account-rainfall.json')
  const database = new RainfallDatabase(file, workspace)
  const ctx = { signal: new AbortController().signal, assertCurrent: async () => {} }
  const input = { city: '北京', label: '站点归档', location: '市区雨量站', sourceUrl: 'https://example.com/rain', csv: dailyCsv(2026) }
  const first = await database.upload(input, ctx)
  const repeated = await database.upload(input, ctx)
  assert.deepEqual(repeated, first)
  assert.deepEqual(first.item.completeYears, [2026])
  assert.equal(first.item.sourceUrl, input.sourceUrl)
  const reopened = new RainfallDatabase(file, workspace)
  assert.equal((await reopened.query({ query: '北京市', year: 2026 })).items?.length, 1)
  const fromDatabase = await reopened.read({ city: '北京市西城区' })
  assert.equal(fromDatabase.datasetId, first.item.id)
  assert.equal(fromDatabase.location, input.location)
  assert.deepEqual(fromDatabase.years, [2026])
  assert.equal((await reopened.read({ city: '北京', dailyRainCsv: dailyCsv(2024) })).years[0], 2024)

  const other = new RainfallDatabase(path.join(workspace, 'other-account-rainfall.json'), workspace)
  assert.equal((await other.query({ query: '北京', year: 2026 })).items?.length, 0)
  assert.equal((await other.read({ city: '北京市西城区' })).years.at(-1), 2025)
})

test('rainfall database keeps partial series searchable and rejects invalid or unauthorized updates', async (context) => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'ccagent-rainfall-partial-'))
  context.after(() => rm(workspace, { recursive: true, force: true }))
  const database = new RainfallDatabase(path.join(workspace, 'catalog.json'), workspace)
  const ctx = { signal: new AbortController().signal, assertCurrent: async () => {} }
  const input = { city: '试点市', label: '站点台账', location: '试点站', csv: 'date,mm\n2026-01-01,0\n2026-01-03,2.75' }
  await assert.rejects(database.upload(input, { ...ctx, assertCurrent: async () => { throw Error('account changed') } }), /account changed/)
  assert.deepEqual((await database.query({ query: '试点市' })).items, [])
  await assert.rejects(database.upload({ ...input, csv: `${input.csv}\n2026-01-03,1` }, ctx), /重复日期/)
  await assert.rejects(database.upload({ ...input, sourceUrl: 'javascript:alert(1)' }, ctx), /HTTP/)
  const { item } = await database.upload(input, ctx)
  assert.deepEqual(item.completeYears, [])
  const detail = await database.query({ id: item.id, year: 2026 })
  assert.deepEqual(detail.annual, [{ year: 2026, days: 2, mm: 2.75, complete: false }])
  assert.deepEqual(detail.days, [{ date: '2026-01-01', mm: 0 }, { date: '2026-01-03', mm: 2.75 }])
  await assert.rejects(database.read({ city: '试点市' }), /没有完整日序列/)

  const complete = await database.upload({ ...input, csv: dailyCsv(2024) }, ctx)
  assert.equal((await database.read({ city: '试点市' })).datasetId, complete.item.id)
  assert.equal((await database.query({ query: '试点市' })).items?.length, 2)
})

test('rainfall keeps the original upload bytes and removes only the account copy', async context => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'ccagent-rainfall-original-'))
  context.after(() => rm(workspace, { recursive: true, force: true }))
  const file = path.join(workspace, 'rainfall.json')
  const database = new RainfallDatabase(file, workspace)
  const ctx = { signal: new AbortController().signal, assertCurrent: async () => {} }
  const bytes = Buffer.from('\uFEFFdate,mm\r\n2026-01-01,0.50\r\n')
  const uploaded = await database.upload({
    city: '试点市', label: '雨量台账', location: '雨量计', fileName: '原始台账.csv', fileData: bytes.toString('base64'),
  }, ctx)
  assert.equal(uploaded.item.hasOriginal, true)
  const reopened = new RainfallDatabase(file, workspace)
  assert.deepEqual(await reopened.downloadable(uploaded.item.id, ctx.signal), { name: '原始台账.csv', bytes })
  const another = new RainfallDatabase(path.join(workspace, 'other-rainfall.json'), workspace)
  await assert.rejects(another.downloadable(uploaded.item.id, ctx.signal), { code: 'ENERGY_RAINFALL_NOT_FOUND' })
  const bundled = (await reopened.query({ query: '北京' })).items?.find(item => item.kind === 'bundled')
  assert(bundled)
  await assert.rejects(reopened.remove(bundled.id, ctx), { code: 'ENERGY_RAINFALL_READ_ONLY' })
  await assert.rejects(reopened.remove(uploaded.item.id, {
    ...ctx, assertCurrent: async () => { throw Error('account changed') },
  }), /account changed/)
  await reopened.remove(uploaded.item.id, ctx)
  assert.deepEqual((await reopened.query({ query: '试点市' })).items, [])
  await assert.rejects(reopened.downloadable(uploaded.item.id, ctx.signal), { code: 'ENERGY_RAINFALL_NOT_FOUND' })
})
