/*
 * 方案档案：两套互相独立的存档位。
 *
 * 为什么要分开：
 *   换模型试效果是高频动作，注入设定是低频且需要稳定；
 *   反之调整注入时也不该被"顺手切了个模型"污染。
 *   合成一套的话，每改一个数就得重存一次全部。
 *
 * 所以字段表就是这条口径的唯一实现——MODEL_FIELDS 与 SETTING_FIELDS 必须互不重叠。
 * 按角色的模块覆盖（characterModuleOverrides）故意不进任何方案：
 * 它跟着角色卡走（key 是 avatar 文件名），跟"用哪个模型、开不开注入"无关。
 */

import { INJECTION_LIMIT_DEFAULTS } from './domain/injection/limits.js';

/** 模型方案包含连接、采样参数及返回方式。 */
export const MODEL_FIELDS = Object.freeze([
    'apiMode', 'apiUrl', 'apiKey', 'model', 'temperature', 'maxTokens', 'stream',
]);

/** 设定方案：判定调度 + 注入开关 + 作者玩法 */
export const SETTING_FIELDS = Object.freeze([
    'judgeEnabled', 'maxCharactersPerCall', 'contextWindow', 'triggerOnRegenerate',
    'injectEnabled', 'injectionDepth',
    'injectEmotion', 'injectDesire', 'injectRelationship', 'injectPersonality', 'injectBodyState',
    'emotionTopN', ...Object.keys(INJECTION_LIMIT_DEFAULTS), 'injectionRoleLimit', 'readingGuide',
    'authorGameInject', 'authorLedgerEnabled',
]);

/** 只挑出列出的键，返回副本。缺失的键不写进结果，免得把 undefined 存进档案 */
export function pickFields(cfg, fields) {
    const out = {};
    if (!cfg || typeof cfg !== 'object') return out;
    for (const key of fields) {
        if (!(key in cfg)) continue;
        const value = cfg[key];
        if (value === undefined) continue;
        out[key] = value;
    }
    return out;
}

function normalizeList(list) {
    if (!Array.isArray(list)) return [];
    return list.filter((p) => p && typeof p === 'object' && typeof p.name === 'string');
}

/**
 * 新增或覆盖。同名就地覆盖（顺序不变），新名字追加到末尾。
 * 返回新数组，不修改入参。
 */
export function upsertProfile(list, name, values) {
    const clean = String(name ?? '').trim();
    if (!clean) throw new Error('方案名字不能为空');
    const base = normalizeList(list);
    const payload = values && typeof values === 'object' ? { ...values } : {};
    // name 放最后：即使 values 里混进了 name 也以参数为准
    const entry = { ...payload, name: clean };
    const index = base.findIndex((p) => p.name === clean);
    if (index < 0) return [...base, entry];
    const next = base.slice();
    next[index] = entry;
    return next;
}

/** 删掉同名方案；名字不存在时原样返回，不报错 */
export function removeProfile(list, name) {
    const clean = String(name ?? '').trim();
    return normalizeList(list).filter((p) => p.name !== clean);
}

/** 找方案，找不到返回 null */
export function findProfile(list, name) {
    const clean = String(name ?? '').trim();
    return normalizeList(list).find((p) => p.name === clean) ?? null;
}
