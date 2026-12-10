/**
 * 极简 QR 编码器（字节模式，纠错等级 M，版本 1–10）。
 *
 * 只为一件事服务：把形如 http://192.168.x.x:3880/__pair?t=… 的一次性配对链接
 * 编成可扫描的二维码。矩阵与 python-qrcode（error_correction=M、border=0、
 * 固定 mask_pattern）逐位一致，见 docs/DETAIL.md 的校验说明。
 */

const EC_LEVEL_M = 0b00

/** 每个版本的分块结构：ecPerBlock 与 [块数, 每块数据码字] 分组。 */
const BLOCKS = {
  1: { ec: 10, groups: [[1, 16]] },
  2: { ec: 16, groups: [[1, 28]] },
  3: { ec: 26, groups: [[1, 44]] },
  4: { ec: 18, groups: [[2, 32]] },
  5: { ec: 24, groups: [[2, 43]] },
  6: { ec: 16, groups: [[4, 27]] },
  7: { ec: 18, groups: [[4, 31]] },
  8: { ec: 22, groups: [[2, 38], [2, 39]] },
  9: { ec: 22, groups: [[3, 36], [2, 37]] },
  10: { ec: 26, groups: [[4, 43], [1, 44]] },
}

const ALIGNMENT = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50],
}

const MAX_VERSION = 10

const EXP = new Uint8Array(512)
const LOG = new Uint8Array(256)
;(() => {
  let value = 1
  for (let index = 0; index < 255; index += 1) {
    EXP[index] = value
    LOG[value] = index
    value <<= 1
    if ((value & 0x100) !== 0) value ^= 0x11d
  }
  for (let index = 255; index < 512; index += 1) EXP[index] = EXP[index - 255]
})()

function gfMultiply(a, b) {
  if (a === 0 || b === 0) return 0
  return EXP[LOG[a] + LOG[b]]
}

function rsGeneratorPoly(degree) {
  let poly = [1]
  for (let index = 0; index < degree; index += 1) {
    const next = new Array(poly.length + 1).fill(0)
    for (let term = 0; term < poly.length; term += 1) {
      next[term] ^= poly[term]
      next[term + 1] ^= gfMultiply(poly[term], EXP[index])
    }
    poly = next
  }
  return poly
}

function rsRemainder(data, degree) {
  const generator = rsGeneratorPoly(degree)
  const result = new Array(degree).fill(0)
  for (const byte of data) {
    const factor = byte ^ result[0]
    result.shift()
    result.push(0)
    for (let index = 0; index < degree; index += 1) {
      result[index] ^= gfMultiply(generator[index + 1], factor)
    }
  }
  return result
}

function bitLength(version) {
  return version <= 9 ? 8 : 16
}

function dataCodewords(version) {
  return BLOCKS[version].groups.reduce((total, [count, size]) => total + count * size, 0)
}

function pickVersion(byteLength) {
  for (let version = 1; version <= MAX_VERSION; version += 1) {
    const capacity = dataCodewords(version) * 8
    if (4 + bitLength(version) + byteLength * 8 <= capacity) return version
  }
  return 0
}

function buildBitStream(version, bytes) {
  const capacity = dataCodewords(version) * 8
  const bits = []
  const push = (value, count) => {
    for (let index = count - 1; index >= 0; index -= 1) bits.push((value >>> index) & 1)
  }
  push(0b0100, 4)
  push(bytes.length, bitLength(version))
  for (const byte of bytes) push(byte, 8)
  push(0, Math.min(4, capacity - bits.length))
  while (bits.length % 8 !== 0) bits.push(0)
  const words = []
  for (let index = 0; index < bits.length; index += 8) {
    let byte = 0
    for (let offset = 0; offset < 8; offset += 1) byte = (byte << 1) | bits[index + offset]
    words.push(byte)
  }
  let pad = 0
  while (words.length < dataCodewords(version)) {
    words.push(pad % 2 === 0 ? 0xec : 0x11)
    pad += 1
  }
  return words
}

function interleave(version, words) {
  const { ec, groups } = BLOCKS[version]
  const dataBlocks = []
  const ecBlocks = []
  let offset = 0
  for (const [count, size] of groups) {
    for (let block = 0; block < count; block += 1) {
      const slice = words.slice(offset, offset + size)
      offset += size
      dataBlocks.push(slice)
      ecBlocks.push(rsRemainder(slice, ec))
    }
  }
  const out = []
  const longest = Math.max(...dataBlocks.map((block) => block.length))
  for (let index = 0; index < longest; index += 1) {
    for (const block of dataBlocks) if (index < block.length) out.push(block[index])
  }
  for (let index = 0; index < ec; index += 1) {
    for (const block of ecBlocks) out.push(block[index])
  }
  return out
}

function bchRemainder(value, generator, generatorDegree) {
  let remainder = value << generatorDegree
  for (let bit = 31; bit >= generatorDegree; bit -= 1) {
    if ((remainder >>> bit) & 1) remainder ^= generator << (bit - generatorDegree)
  }
  return remainder
}

function formatBits(mask) {
  const data = (EC_LEVEL_M << 3) | mask
  const remainder = bchRemainder(data, 0x537, 10)
  return ((data << 10) | remainder) ^ 0x5412
}

function versionBits(version) {
  const remainder = bchRemainder(version, 0x1f25, 12)
  return (version << 12) | remainder
}

function maskBit(mask, row, column) {
  switch (mask) {
    case 0: return (row + column) % 2 === 0
    case 1: return row % 2 === 0
    case 2: return column % 3 === 0
    case 3: return (row + column) % 3 === 0
    case 4: return (Math.floor(row / 2) + Math.floor(column / 3)) % 2 === 0
    case 5: return ((row * column) % 2) + ((row * column) % 3) === 0
    case 6: return (((row * column) % 2) + ((row * column) % 3)) % 2 === 0
    case 7: return (((row + column) % 2) + ((row * column) % 3)) % 2 === 0
    default: return false
  }
}

function createGrid(version) {
  const size = version * 4 + 17
  const modules = Array.from({ length: size }, () => new Array(size).fill(0))
  const reserved = Array.from({ length: size }, () => new Array(size).fill(false))
  const mark = (row, column, value) => {
    if (row < 0 || column < 0 || row >= size || column >= size) return
    modules[row][column] = value
    reserved[row][column] = true
  }

  const finder = (top, left) => {
    for (let row = -1; row <= 7; row += 1) {
      for (let column = -1; column <= 7; column += 1) {
        const r = top + row
        const c = left + column
        if (r < 0 || c < 0 || r >= size || c >= size) continue
        const inside = row >= 0 && row <= 6 && column >= 0 && column <= 6
        const dark = inside
          && ((row === 0 || row === 6 || column === 0 || column === 6) || (row >= 2 && row <= 4 && column >= 2 && column <= 4))
        mark(r, c, dark ? 1 : 0)
      }
    }
  }
  finder(0, 0)
  finder(0, size - 7)
  finder(size - 7, 0)

  for (let index = 8; index < size - 8; index += 1) {
    const dark = index % 2 === 0 ? 1 : 0
    mark(6, index, dark)
    mark(index, 6, dark)
  }

  for (const rowCenter of ALIGNMENT[version]) {
    for (const columnCenter of ALIGNMENT[version]) {
      const nearFinder = (rowCenter <= 8 && columnCenter <= 8)
        || (rowCenter <= 8 && columnCenter >= size - 9)
        || (rowCenter >= size - 9 && columnCenter <= 8)
      if (nearFinder) continue
      for (let row = -2; row <= 2; row += 1) {
        for (let column = -2; column <= 2; column += 1) {
          const distance = Math.max(Math.abs(row), Math.abs(column))
          mark(rowCenter + row, columnCenter + column, distance === 1 ? 0 : 1)
        }
      }
    }
  }

  // 预留格式信息与暗模块区域，数据放置时跳过
  mark(size - 8, 8, 1)
  for (let index = 0; index < 9; index += 1) {
    if (!reserved[8][index]) mark(8, index, 0)
    if (!reserved[index][8]) mark(index, 8, 0)
  }
  for (let index = 0; index < 8; index += 1) {
    if (!reserved[size - 1 - index][8]) mark(size - 1 - index, 8, 0)
    if (!reserved[8][size - 1 - index]) mark(8, size - 1 - index, 0)
  }
  if (version >= 7) {
    for (let index = 0; index < 18; index += 1) {
      mark(Math.floor(index / 3), size - 11 + (index % 3), 0)
      mark(size - 11 + (index % 3), Math.floor(index / 3), 0)
    }
  }

  return { size, modules, reserved }
}

function placeData(grid, version, codewords) {
  const { size, modules, reserved } = grid
  const bits = []
  for (const word of codewords) {
    for (let bit = 7; bit >= 0; bit -= 1) bits.push((word >>> bit) & 1)
  }
  // 标准余项位：版本 2–6 需要 7 个 0
  const remainderBits = version >= 2 && version <= 6 ? 7 : 0
  for (let index = 0; index < remainderBits; index += 1) bits.push(0)

  let cursor = 0
  let upward = true
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step
      for (let offset = 0; offset < 2; offset += 1) {
        const column = right - offset
        if (reserved[row][column]) continue
        modules[row][column] = cursor < bits.length ? bits[cursor] : 0
        cursor += 1
      }
    }
    upward = !upward
  }
}

function applyMask(grid, mask) {
  const { size, modules, reserved } = grid
  for (let row = 0; row < size; row += 1) {
    for (let column = 0; column < size; column += 1) {
      if (reserved[row][column]) continue
      if (maskBit(mask, row, column)) modules[row][column] ^= 1
    }
  }
}

function writeFormat(grid, version, mask) {
  const { size, modules } = grid
  const bits = formatBits(mask)
  // 规范要求最高位先落：位置 i 承载 bit(14 - i)
  const bit = (index) => ((bits >>> (14 - index)) & 1)
  for (let index = 0; index <= 5; index += 1) modules[8][index] = bit(index)
  modules[8][7] = bit(6)
  modules[8][8] = bit(7)
  modules[7][8] = bit(8)
  for (let index = 9; index <= 14; index += 1) modules[14 - index][8] = bit(index)
  for (let index = 0; index <= 6; index += 1) modules[size - 1 - index][8] = bit(index)
  for (let index = 7; index <= 14; index += 1) modules[8][size - 8 + (index - 7)] = bit(index)
  modules[size - 8][8] = 1
  if (version >= 7) {
    const info = versionBits(version)
    for (let index = 0; index < 18; index += 1) {
      const value = (info >>> index) & 1
      modules[Math.floor(index / 3)][size - 11 + (index % 3)] = value
      modules[size - 11 + (index % 3)][Math.floor(index / 3)] = value
    }
  }
}

function penalty(grid) {
  const { size, modules } = grid
  let score = 0
  const line = (getter) => {
    for (let outer = 0; outer < size; outer += 1) {
      let run = 1
      for (let inner = 1; inner < size; inner += 1) {
        if (getter(outer, inner) === getter(outer, inner - 1)) {
          run += 1
        } else {
          if (run >= 5) score += 3 + (run - 5)
          run = 1
        }
      }
      if (run >= 5) score += 3 + (run - 5)
    }
  }
  line((row, column) => modules[row][column])
  line((column, row) => modules[row][column])

  for (let row = 0; row < size - 1; row += 1) {
    for (let column = 0; column < size - 1; column += 1) {
      const value = modules[row][column]
      if (value === modules[row][column + 1] && value === modules[row + 1][column] && value === modules[row + 1][column + 1]) {
        score += 3
      }
    }
  }

  const patternA = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0]
  const patternB = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1]
  const scan = (getter) => {
    for (let outer = 0; outer < size; outer += 1) {
      for (let start = 0; start + 11 <= size; start += 1) {
        let matchA = true
        let matchB = true
        for (let offset = 0; offset < 11; offset += 1) {
          const value = getter(outer, start + offset)
          if (value !== patternA[offset]) matchA = false
          if (value !== patternB[offset]) matchB = false
        }
        if (matchA) score += 40
        if (matchB) score += 40
      }
    }
  }
  scan((row, column) => modules[row][column])
  scan((column, row) => modules[row][column])

  let dark = 0
  for (let row = 0; row < size; row += 1) {
    for (let column = 0; column < size; column += 1) dark += modules[row][column]
  }
  const percent = (dark * 100) / (size * size)
  score += 10 * Math.floor(Math.abs(percent - 50) / 5)
  return score
}

/**
 * 把文本编成二维码矩阵。
 * @param {string} text
 * @param {{ mask?: number, version?: number }} [options] 仅供校验时固定掩码/版本
 * @returns {{ version: number, size: number, modules: number[][], mask: number } | null}
 */
export function encodeQr(text, options = {}) {
  const bytes = new TextEncoder().encode(text)
  const version = Number.isInteger(options.version) ? options.version : pickVersion(bytes.length)
  if (version === 0 || version > MAX_VERSION) return null
  const words = interleave(version, buildBitStream(version, bytes))
  const masks = Number.isInteger(options.mask) ? [options.mask] : [0, 1, 2, 3, 4, 5, 6, 7]
  let best = null
  for (const mask of masks) {
    const grid = createGrid(version)
    placeData(grid, version, words)
    applyMask(grid, mask)
    writeFormat(grid, version, mask)
    const score = penalty(grid)
    if (best === null || score < best.score) best = { score, mask, grid }
  }
  return { version, size: best.grid.size, modules: best.grid.modules, mask: best.mask }
}
