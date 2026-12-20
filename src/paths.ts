// Repository-relative paths inferred from untrusted content need stricter
// treatment than paths explicitly selected in the approved plan.
export function relativePath(path:string) {
  return !/[\\:\0]/.test(path) && path.replace(/\/$/, '').split('/').every(p => p && p!=='.' && p!=='..');
}

export function ordinaryPath(path:string,allowSensitive=false) {
  return relativePath(path) && !/[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufffd]/.test(path) &&
    path.split('/').every(p=>p && !p.startsWith('.') && !/[. ]$/.test(p) &&
      (allowSensitive || !/^(?:credentials?|secrets?|passwords?|private[-_]?keys?|service[-_]?accounts?)(?:\.|$)/i.test(p)));
}
