/**
 * Surge version comparison for capability hints (Wave-2 B5).
 *
 * Surge reports a dotted release version ("6.11.0") AND a pure numeric build
 * number ("12660") via surge_build_info. Descriptor minimums are dotted today,
 * but numeric build minimums stay supported: numeric vs numeric compares as
 * builds, dotted vs dotted compares per segment, and any mixed or unknown
 * format is INCOMPARABLE (null) — the UI must never show a hint it cannot
 * back up ("no false claims").
 */

function parseNumeric(value: string): number | null {
  return /^\d+$/.test(value) ? Number(value) : null;
}

function parseDotted(value: string): number[] | null {
  return /^\d+(?:\.\d+)*$/.test(value) ? value.split(".").map(Number) : null;
}

/**
 * Compare two Surge versions. Returns -1 / 0 / 1, or null when the formats
 * are unknown or mixed (e.g. a build number against a dotted release).
 */
export function compareSurgeVersions(a: string, b: string): number | null {
  const left = a.trim();
  const right = b.trim();
  if (!left || !right) return null;
  const leftBuild = parseNumeric(left);
  const rightBuild = parseNumeric(right);
  if (leftBuild !== null || rightBuild !== null) {
    // A pure build number is only comparable against another build number —
    // never against a dotted release.
    if (leftBuild === null || rightBuild === null) return null;
    return Math.sign(leftBuild - rightBuild);
  }
  const leftParts = parseDotted(left);
  const rightParts = parseDotted(right);
  if (!leftParts || !rightParts) return null;
  const length = Math.max(leftParts.length, rightParts.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (leftParts[i] ?? 0) - (rightParts[i] ?? 0);
    if (diff !== 0) return Math.sign(diff);
  }
  return 0;
}

/**
 * Whether the device satisfies `minimum`. Numeric minimums compare against the
 * device build number, dotted minimums against the release version. Null when
 * the required side of the comparison is missing or the formats don't line up.
 */
export function surgeVersionAtLeast(
  device: { version?: string | null; build?: string | null },
  minimum: string,
): boolean | null {
  const min = minimum.trim();
  if (!min) return null;
  const againstBuild = parseNumeric(min) !== null ? device.build : device.version;
  if (!againstBuild) return null;
  const result = compareSurgeVersions(againstBuild, min);
  return result === null ? null : result >= 0;
}

/**
 * Human hint for a device BELOW the declared minimum, e.g.
 * "需要 Surge ≥ 6.9.0（当前 5.20.0）". Equal or newer devices and any
 * unknowable comparison return null — silence instead of a wrong claim.
 */
export function surgeVersionHint(
  device: { version?: string | null; build?: string | null } | undefined,
  minimum: string | undefined | null,
): string | null {
  if (!device || !minimum || !device.version) return null;
  if (surgeVersionAtLeast(device, minimum) !== false) return null;
  return `需要 Surge ≥ ${minimum}（当前 ${device.version}）`;
}
