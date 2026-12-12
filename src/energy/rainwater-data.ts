import { readFile, realpath } from 'node:fs/promises'
import path from 'node:path'

export interface RainfallDay {
  date: string
  mm: number
}

export interface RainfallProfile {
  days: RainfallDay[]
  label: string
  location: string
  years: number[]
  sourceUrl?: string
  datasetId?: string
}

export interface RainfallDataSource {
  city: string
  aliases: string[]
  location: string
  label: string
  sourceUrl: string
  kind: 'installed' | 'bundled'
  read: (signal?: AbortSignal) => Promise<RainfallProfile>
}

type PackLocation = {
  city: string
  aliases: string[]
  location: string
} & ({ file: string; mm?: never } | { file?: never; mm: unknown[] })

interface Pack {
  label: string
  sourceUrl: string
  locations: PackLocation[]
  startYear?: number
  endYear?: number
}

const MS_PER_DAY = 86_400_000
const DATE_HEADERS = new Set(['date', 'day', '日期'])
const RAIN_HEADERS = new Set([
  'mm', 'rainfall_mm', 'precipitation_mm', 'precipitation_sum',
  '降雨量(mm)', '日降雨量(mm)', '降水量(mm)', '日降水量(mm)',
])

export function rainfallCityKey(city: string): string {
  return city.normalize('NFKC').replace(/\s+/g, '').toLowerCase()
}

function csvField(field: string): string {
  const trimmed = field.trim()
  return trimmed.startsWith('"') && trimmed.endsWith('"') ? trimmed.slice(1, -1).trim() : trimmed
}

export function parseRainfallRows(csv: string): RainfallDay[] {
  const lines = csv.trim().split(/\r\n|\r|\n/)
  const columns = (lines.shift() ?? '').split(',').map(field => csvField(field).normalize('NFKC').toLowerCase())
  const dateColumn = columns.findIndex(column => DATE_HEADERS.has(column))
  const rainColumn = columns.findIndex(column => RAIN_HEADERS.has(column))
  if (dateColumn < 0 || rainColumn < 0) throw new Error('逐日降雨 CSV 缺少日期和毫米列，请使用 date,mm 表头。')

  const days = new Map<string, number>()
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue
    const values = line.split(',').map(csvField)
    const date = values[dateColumn] ?? ''
    const amount = values[rainColumn] ?? ''
    const timestamp = Date.parse(date)
    if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(timestamp)
      || new Date(timestamp).toISOString().slice(0, 10) !== date) {
      throw new Error(`逐日降雨 CSV 第 ${index + 2} 行日期无效，请使用 YYYY-MM-DD。`)
    }
    const mm = Number(amount)
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(amount) || !Number.isFinite(mm)) {
      throw new Error(`逐日降雨 CSV 第 ${index + 2} 行降雨量无效，应为非负毫米数。`)
    }
    if (days.has(date)) throw new Error(`逐日降雨 CSV 重复日期 ${date}。`)
    days.set(date, mm)
  }

  const sortedDays = [...days.keys()].sort()
  if (sortedDays.length === 0) throw new Error('逐日降雨 CSV 没有数据行。')
  return sortedDays.map(date => ({ date, mm: days.get(date)! }))
}

function parseDailyRainfall(csv: string, label: string, location: string): RainfallProfile {
  const days = parseRainfallRows(csv)
  const first = days[0]!.date
  const last = days.at(-1)!.date
  if (!first.endsWith('-01-01') || !last.endsWith('-12-31')) {
    throw new Error('年度回用量测算需要完整日序列，降雨数据应从 1 月 1 日至最后一年的 12 月 31 日。')
  }
  const firstTimestamp = Date.parse(first)
  const expectedDays = Math.round((Date.parse(last) - firstTimestamp) / MS_PER_DAY) + 1
  if (days.length !== expectedDays) {
    const missingIndex = days.findIndex(({ date }, index) => Date.parse(date) !== firstTimestamp + index * MS_PER_DAY)
    const missing = new Date(firstTimestamp + missingIndex * MS_PER_DAY).toISOString().slice(0, 10)
    throw new Error(`逐日降雨 CSV 缺少 ${missing}，请补齐实际记录，明确无雨的日期可填写 0。`)
  }
  return {
    label,
    location,
    days,
    years: days.filter(({ date }) => date.endsWith('-01-01')).map(({ date }) => Number(date.slice(0, 4))),
  }
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function readManifest(raw: unknown): Pack {
  const manifest = object(raw)
  if (manifest?.version !== 1 || typeof manifest.label !== 'string' || !manifest.label.trim()
    || typeof manifest.sourceUrl !== 'string' || !manifest.sourceUrl.trim() || !Array.isArray(manifest.locations)) {
    throw new Error('降雨数据包清单需要 version: 1、label、sourceUrl 和 locations。')
  }
  const sourceUrl = URL.canParse(manifest.sourceUrl) ? new URL(manifest.sourceUrl) : undefined
  if (!sourceUrl || !['https:', 'http:', 'file:'].includes(sourceUrl.protocol)) {
    throw new Error('降雨数据包的 sourceUrl 应为网页或本地文件的 URL。')
  }

  const seen = new Set<string>()
  const locations = manifest.locations.map((entry: unknown, index: number): PackLocation => {
    const row = object(entry)
    if (typeof row?.city !== 'string' || !row.city.trim() || typeof row.location !== 'string' || !row.location.trim()) {
      throw new Error(`降雨数据包第 ${index + 1} 个地点需要 city 和 location。`)
    }
    const aliases: unknown = row.aliases ?? []
    if (!Array.isArray(aliases) || !aliases.every((alias: unknown): alias is string => typeof alias === 'string' && !!alias.trim())) {
      throw new Error(`降雨数据包地点 ${row.city} 的 aliases 应为非空地名数组。`)
    }
    for (const name of new Set([row.city, ...aliases].map(rainfallCityKey))) {
      if (seen.has(name)) throw new Error(`降雨数据包中地名 ${name} 对应多个地点，请使用明确的地区全名。`)
      seen.add(name)
    }
    const location = { city: row.city, aliases, location: row.location }
    if (typeof row.file === 'string' && /^[\p{L}\p{N}_.-]+\.csv$/iu.test(row.file) && row.mm === undefined) {
      return { ...location, file: row.file }
    }
    if (row.file === undefined && Array.isArray(row.mm)) return { ...location, mm: row.mm }
    throw new Error(`降雨数据包地点 ${row.city} 需要 CSV 文件名或逐日毫米数组 mm。`)
  })
  const { startYear, endYear } = manifest
  return {
    label: manifest.label.trim(),
    sourceUrl: sourceUrl.href,
    locations,
    startYear: typeof startYear === 'number' ? startYear : undefined,
    endYear: typeof endYear === 'number' ? endYear : undefined,
  }
}

export function rainfallLocationMatch(site: { city: string; aliases: string[] }, city: string): number {
  const key = rainfallCityKey(city)
  let matchLength = 0
  for (const name of [site.city, ...site.aliases].map(rainfallCityKey)) {
    if (name === key) return key.length
    if (name.length > matchLength && /[市县区旗州盟]$/u.test(name) && key.startsWith(name)) matchLength = name.length
  }
  return matchLength
}

function fromPackedValues(pack: Pack, location: PackLocation & { mm: unknown[] }): RainfallProfile {
  const { startYear, endYear } = pack
  if (startYear === undefined || endYear === undefined || !Number.isInteger(startYear) || !Number.isInteger(endYear)
    || startYear < 1000 || endYear > 9999 || startYear > endYear) {
    throw new Error('逐日降雨数据包的 startYear 或 endYear 无效。')
  }
  const firstDay = Date.UTC(startYear, 0, 1)
  const expectedDays = (Date.UTC(endYear + 1, 0, 1) - firstDay) / MS_PER_DAY
  if (location.mm.length !== expectedDays) throw new Error(`${location.city} 的降雨序列缺少完整年份的逐日数据。`)
  const days = location.mm.map((mm, index) => {
    const date = new Date(firstDay + index * MS_PER_DAY).toISOString().slice(0, 10)
    if (typeof mm !== 'number' || !Number.isFinite(mm) || mm < 0) {
      throw new Error(`${location.city} ${date} 的降雨量无效，应为非负毫米数。`)
    }
    return { date, mm }
  })
  return {
    label: pack.label,
    location: location.location,
    days,
    years: Array.from({ length: endYear - startYear + 1 }, (_, index) => startYear + index),
    sourceUrl: pack.sourceUrl,
  }
}

async function readInstalledPack(workspace: string, signal?: AbortSignal): Promise<{ pack: Pack; directory: string } | undefined> {
  const configuredDirectory = process.env.CCAGENT_RAINFALL_PACK?.trim()
  const directory = configuredDirectory ? path.resolve(workspace, configuredDirectory) : path.join(workspace, '.ccagent', 'energy', 'rainfall')
  const options = { encoding: 'utf8', signal } as const
  const manifestPath = path.join(directory, 'manifest.json')
  let manifest: string
  try {
    manifest = await readFile(manifestPath, options)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    if (!configuredDirectory) return undefined
    throw new Error(`未找到配置的降雨数据包清单 ${manifestPath}。`)
  }
  let raw: unknown
  try {
    raw = JSON.parse(manifest.replace(/^\uFEFF/, '')) as unknown
  } catch {
    throw new Error('降雨数据包的 manifest.json 不是有效的 JSON。')
  }
  return { pack: readManifest(raw), directory }
}

async function fromPackFile(pack: Pack, location: PackLocation & { file: string }, directory: string, signal?: AbortSignal): Promise<RainfallProfile> {
  const root = await realpath(directory)
  const csvPath = await realpath(path.join(root, location.file)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') throw new Error(`降雨数据包缺少 ${location.city} 的 ${location.file}。`)
    throw error
  })
  if (path.dirname(csvPath) !== root) throw new Error(`降雨数据包的 ${location.file} 应位于数据包目录内。`)
  return {
    ...parseDailyRainfall(await readFile(csvPath, { encoding: 'utf8', signal }), pack.label, location.location),
    sourceUrl: pack.sourceUrl,
  }
}

let bundledPack: Pack | undefined
async function getBundledPack() {
  if (!bundledPack) {
    const data = await import('./chm-pre-rainfall.json', { with: { type: 'json' } })
    bundledPack = readManifest(data.default)
  }
  return bundledPack
}

export async function rainfallDataSources(workspace: string, signal?: AbortSignal): Promise<RainfallDataSource[]> {
  signal?.throwIfAborted()
  const [installed, bundled] = await Promise.all([readInstalledPack(workspace, signal), getBundledPack()])
  signal?.throwIfAborted()
  const sources = (pack: Pack, kind: RainfallDataSource['kind'], directory?: string) =>
    pack.locations.map((site): RainfallDataSource => ({
      city: site.city,
      aliases: site.aliases,
      location: site.location,
      kind,
      label: pack.label,
      sourceUrl: pack.sourceUrl,
      async read(readSignal) {
        readSignal?.throwIfAborted()
        if (site.mm !== undefined) return fromPackedValues(pack, { ...site, mm: site.mm })
        if (directory) return fromPackFile(pack, { ...site, file: site.file }, directory, readSignal)
        throw new Error(`内置降雨数据包缺少 ${site.city} 的逐日降雨序列。`)
      },
    }))
  return [
    ...(installed ? sources(installed.pack, 'installed', installed.directory) : []),
    ...sources(bundled, 'bundled'),
  ]
}

export async function readRainfall(input: { city: string; dailyRainCsv?: string }, workspace: string, signal?: AbortSignal): Promise<RainfallProfile> {
  signal?.throwIfAborted()
  const city = input.city.trim()
  if (!city) throw new Error('请填写项目城市或区县。')
  if (input.dailyRainCsv?.trim()) return parseDailyRainfall(input.dailyRainCsv, '项目导入逐日降雨 CSV', city)

  const sources = await rainfallDataSources(workspace, signal)
  const best = sources.map(site => ({ site, match: rainfallLocationMatch(site, city) }))
    .filter(({ match }) => match > 0).sort((left, right) => right.match - left.match)[0]
  if (best) return best.site.read(signal)
  throw new Error(`离线降雨数据包未覆盖 ${city}，请填写已覆盖的地区名称，或导入该项目的逐日降雨 CSV。`)
}
