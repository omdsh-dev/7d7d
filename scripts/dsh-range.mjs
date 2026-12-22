// Declared DSH range helpers. DSH checks engines.dsh with semver and includePrerelease,
// so plain SemVer 2.0 ordering decides bounded ranges. Kept dependency-free on purpose.

export function exact(value) {
  if (typeof value !== 'string' || !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(value)) {
    throw new Error('missing or invalid exact version')
  }
  return value
}

function split(version) {
  const [core, pre = ''] = exact(version).split(/-(.*)/s)
  return [core.split('.').map(Number), pre ? pre.split('.') : []]
}

export function compare(a, b) {
  const [coreA, preA] = split(a)
  const [coreB, preB] = split(b)
  for (let i = 0; i < 3; i++) if (coreA[i] !== coreB[i]) return coreA[i] < coreB[i] ? -1 : 1
  if (!preA.length || !preB.length) return preA.length === preB.length ? 0 : preA.length ? -1 : 1
  for (let i = 0; i < Math.max(preA.length, preB.length); i++) {
    if (preA[i] === undefined) return -1
    if (preB[i] === undefined) return 1
    if (preA[i] === preB[i]) continue
    const numA = /^\d+$/.test(preA[i])
    const numB = /^\d+$/.test(preB[i])
    if (numA && numB) return Number(preA[i]) < Number(preB[i]) ? -1 : 1
    if (numA !== numB) return numA ? -1 : 1
    return preA[i] < preB[i] ? -1 : 1
  }
  return 0
}

/** An exact version, or a bounded ">=A <B" / ">=A <=B". Open-ended ranges are rejected. */
export function declared(value) {
  if (typeof value !== 'string') throw new Error('missing or invalid DSH range')
  const parts = value.trim().split(/\s+/)
  if (parts.length === 1) return { text: value, min: exact(parts[0]), max: parts[0], maxInclusive: true }
  const lower = parts[0].match(/^>=(.+)$/)
  const upper = parts[1]?.match(/^(<=?)(.+)$/)
  if (parts.length !== 2 || !lower || !upper) throw new Error('missing or invalid DSH range')
  const range = { text: value, min: exact(lower[1]), max: exact(upper[2]), maxInclusive: upper[1] === '<=' }
  if (compare(range.min, range.max) > 0) throw new Error('missing or invalid DSH range')
  return range
}

export function admits(range, version) {
  const r = typeof range === 'string' ? declared(range) : range
  const top = compare(version, r.max)
  return compare(version, r.min) >= 0 && (r.maxInclusive ? top <= 0 : top < 0)
}
