const text = value => typeof value === 'string' && Boolean(value.trim());
const boundary = /[。！？.!?；;\r\n]/u;
// Contradictory cues veto the claimed occurrence. A positive match does not
// require any particular location, language, verb or predefined scene name.
const hypothetical = /(?:提(?:到|起|及)|谈(?:起|到|论)|聊(?:到|起)|回想|回忆|想象|设想|假如|假设|如果|并未|并非|只是听说|计划|要是|或许|可能会|\b(?:mention(?:s|ed|ing)?|discuss(?:es|ed|ing)?|recall(?:s|ed|ing)?|remember(?:s|ed|ing)?|imagin(?:e|es|ed|ing)|pretend(?:s|ed|ing)?|hypothetical|if|unless|would|might|will|not|never)\b)/iu;

export function sceneActuallyOccurs(quote, excerpt) {
    if (!text(quote) || !text(excerpt)) return false;
    const at = quote.indexOf(excerpt);
    if (at < 0 || at !== quote.lastIndexOf(excerpt)) return false;
    const lead = quote.slice(0, at).split(boundary).at(-1);
    const tail = quote.slice(at + excerpt.length).split(boundary)[0].split(/[,，]/u)[0];
    return !hypothetical.test(lead + excerpt + tail);
}

export function readPersonalityScene(proof, quote) {
    if (!proof || ![proof.contextId, proof.settingQuote, proof.actionQuote, proof.reason, quote].every(text)) return null;
    const { contextId, settingQuote, actionQuote, reason } = proof;
    if (contextId !== contextId.trim() || !sceneActuallyOccurs(quote, settingQuote)) return null;
    const setting = quote.indexOf(settingQuote), action = quote.indexOf(actionQuote);
    if (action < 0 || action !== quote.lastIndexOf(actionQuote)
        || (setting < action + actionQuote.length && action < setting + settingQuote.length)) return null;
    // Repeating a bare stored selector supplies no evidence of its occurrence.
    if (settingQuote.trim() === contextId || [settingQuote, actionQuote].includes(reason.trim())) return null;
    const between = setting < action ? quote.slice(setting + settingQuote.length, action)
        : quote.slice(action + actionQuote.length, setting);
    if (boundary.test(between)) return null;
    return { contextId, settingQuote, actionQuote, reason: reason.trim() };
}
