import { MODULE_KEY } from '../settings.js';
import { p } from '../domain/params/index.js';

/** Replace a single extension-owned in-chat message. A fresh call before generation refreshes host ordering. */
export function publishTurnInjection({ context, xml, depth = p('P-INP-02') }) {
    const position = context?.extensionPromptTypes?.IN_CHAT ?? context?.extension_prompt_types?.IN_CHAT;
    const role = context?.extensionPromptRoles?.SYSTEM ?? context?.extension_prompt_roles?.SYSTEM;
    if (typeof context?.setExtensionPrompt !== 'function' || !Number.isInteger(position) || !Number.isInteger(role)) {
        throw new TypeError('酒馆未提供完整的注入接口');
    }
    if (typeof xml !== 'string' || !Number.isSafeInteger(depth) || depth < 0) throw new TypeError('注入正文或深度无效');
    return context.setExtensionPrompt(MODULE_KEY, xml, position, depth, false, role);
}
