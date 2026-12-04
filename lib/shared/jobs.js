export function asJobRegistry(v) {
    return v && typeof v.start === 'function' ? v : null;
}
