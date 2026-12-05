const readMacro = /^\{\{\s*(getvar|getglobalvar)\s*::\s*([^{}]+?)\s*\}\}$/iu;

/** Read through the host variable API. The general macro engine also executes write macros. */
export function readHostVariableMacro(context, expression) {
    const match = String(expression).match(readMacro);
    const name = match?.[2].trim();
    if (!name) return undefined;
    const scope = match[1].toLowerCase() === 'getglobalvar' ? 'global' : 'local';
    const variables = context?.variables?.[scope];
    if (typeof variables?.has !== 'function' || typeof variables.get !== 'function' || !variables.has(name)) {
        return undefined;
    }
    const value = variables.get(name);
    if (typeof value === 'string') return value;
    if (typeof value === 'boolean' || Number.isFinite(value)) return String(value);
    return undefined;
}
